import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  ArrowRightLeft,
  Check,
  ChevronDown,
  ChevronRight,
  Clock,
  Copy,
  Database,
  Download,
  FileCode2,
  FolderTree,
  Layers,
  Loader2,
  Lock,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  X,
  Zap,
} from 'lucide-react';
import type { Workflow } from '../../workflow/model';
import type { ErdEntity } from '../../workflow/graph';
import { javaClassName, triggerOf } from '../../workflow/graph';
import { describeCron } from '../../workflow/nodeDefs';
import { generateWorkflowsSpring } from '../../workflow/codegen/springBoot';
import { downloadProject } from '../../workflow/codegen/download';
import { downloadBlob, projectFolder, workflowOnlyZip } from '../../workflow/codegen/package';
import { useDiagramStore } from '../../store/useDiagramStore';
import useWorkflowStore, { collectStateMachines } from '../../store/useWorkflowStore';
import { useToast } from '../../hooks/useToast';
import { CodeHighlight } from './CodeHighlight';

type FileSectionKey = 'active' | 'runtime' | 'other';

interface FileSection {
  key: FileSectionKey;
  label: string;
  files: string[];
}

const FRAMEWORK_LABELS: Record<string, string> = {
  SPRING_BOOT: 'Spring Boot',
  EXPRESS: 'Express',
  FASTAPI: 'FastAPI',
  NESTJS: 'NestJS',
  DJANGO_REST: 'Django REST',
  LARAVEL: 'Laravel',
  GIN: 'Gin (Go)',
  RAILS: 'Ruby on Rails',
};

function shortOptionLabel(path: string): string {
  return path.split('/workflow/')[1] ?? path;
}

interface EntityAccessSummary {
  name: string;
  read: boolean;
  write: boolean;
  exists: boolean;
}

function summarizeEntityAccess(
  wf: Workflow,
  entities: ErdEntity[],
  sharedStateMachines: { id: string; entity: string }[] = [],
): EntityAccessSummary[] {
  const existing = new Set(entities.map((e) => e.name));
  const map = new Map<string, { read: boolean; write: boolean }>();
  const touch = (name: string | undefined, mode: 'read' | 'write') => {
    if (!name) return;
    const entry = map.get(name) ?? { read: false, write: false };
    entry[mode] = true;
    map.set(name, entry);
  };

  for (const n of wf.nodes) {
    const c = n.data.config;
    switch (n.data.kind) {
      case 'trigger.entity':
      case 'data.find':
        touch(c.entity, 'read');
        break;
      case 'data.create':
      case 'data.update':
      case 'data.delete':
        touch(c.entity, 'write');
        break;
      case 'state.transition': {
        const sm =
          sharedStateMachines.find((m) => m.id === c.stateMachineId) ??
          (wf.stateMachines ?? []).find((m) => m.id === c.stateMachineId);
        if (sm) {
          touch(sm.entity, 'read');
          touch(sm.entity, 'write');
        }
        break;
      }
      default:
        break;
    }
  }

  return Array.from(map.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, flags]) => ({
      name,
      read: flags.read,
      write: flags.write,
      exists: existing.has(name),
    }));
}

export const CodePanel: React.FC<{
  workflows: Workflow[];
  active: Workflow;
  entities: ErdEntity[];
  selectedNodeId?: string | null;
  onInspectStep?: () => void;
  onClose: () => void;
}> = ({ workflows, active, entities, selectedNodeId = null, onInspectStep, onClose }) => {
  const basePackage = useDiagramStore((s) => s.basePackage);
  const projectName = useDiagramStore((s) => s.projectName);
  const framework = useDiagramStore((s) => s.targetFramework);
  const enabledFeatures = useDiagramStore((s) => s.enabledFeatures);
  const setTargetFramework = useDiagramStore((s) => s.setTargetFramework);
  const { showToast } = useToast();

  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [scopeFilter, setScopeFilter] = useState<'active' | 'all'>('active');
  const [fileMapOpen, setFileMapOpen] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [manualSelection, setManualSelection] = useState<{
    forNodeId: string | null;
    forWorkflowId: string;
    path: string;
  } | null>(null);

  const projectStateMachines = useWorkflowStore((s) => s.stateMachines);
  const sharedStateMachines = useMemo(
    () => collectStateMachines(workflows, projectStateMachines),
    [workflows, projectStateMachines],
  );

  const gen = useMemo(
    () =>
      generateWorkflowsSpring(workflows, entities, {
        basePackage,
        features: enabledFeatures,
        sharedStateMachines,
      }),
    [workflows, entities, basePackage, enabledFeatures, sharedStateMachines],
  );

  const targetFolder = `${projectFolder(projectName)}/src/main/java/${basePackage.replace(/\./g, '/')}/workflow/`;

  const sections: FileSection[] = useMemo(() => {
    const activeFiles: string[] = [];
    const runtimeFiles: string[] = [];
    const otherFiles: string[] = [];

    for (const path of Object.keys(gen.files).sort((a, b) => a.localeCompare(b))) {
      const meta = gen.fileMeta[path];
      if (meta?.scope === 'shared-runtime') {
        runtimeFiles.push(path);
      } else if (meta?.workflowId === active.id || (meta?.scope === 'config' && (!meta.workflowId || meta.workflowId === active.id))) {
        activeFiles.push(path);
      } else {
        otherFiles.push(path);
      }
    }

    const result: FileSection[] = [];
    if (activeFiles.length > 0) {
      result.push({ key: 'active', label: `This workflow (${active.name})`, files: activeFiles });
    }
    if (runtimeFiles.length > 0) {
      result.push({ key: 'runtime', label: 'Shared workflow runtime', files: runtimeFiles });
    }
    if (scopeFilter === 'all' && otherFiles.length > 0) {
      result.push({ key: 'other', label: 'Other workflows', files: otherFiles });
    }
    return result;
  }, [gen.files, gen.fileMeta, active.id, active.name, scopeFilter]);

  const otherWorkflowFileCount = useMemo(() => {
    let count = 0;
    for (const path of Object.keys(gen.files)) {
      const meta = gen.fileMeta[path];
      if (meta?.scope === 'workflow' && meta.workflowId && meta.workflowId !== active.id) {
        count++;
      }
    }
    return count;
  }, [gen.files, gen.fileMeta, active.id]);

  const visiblePaths = useMemo(() => sections.flatMap((s) => s.files), [sections]);
  const allPaths = useMemo(() => Object.keys(gen.files).sort((a, b) => a.localeCompare(b)), [gen.files]);
  const activeCls = javaClassName(active.name);
  const activeClass = allPaths.find((p) => p.endsWith(`/${activeCls}.java`));
  const selectedNodeLoc = selectedNodeId ? gen.nodeLocations[selectedNodeId] : undefined;
  const selectedNode = selectedNodeId ? active.nodes.find((n) => n.id === selectedNodeId) : undefined;

  const file = useMemo(() => {
    if (
      manualSelection &&
      manualSelection.forNodeId === selectedNodeId &&
      manualSelection.forWorkflowId === active.id &&
      gen.files[manualSelection.path] !== undefined
    ) {
      return manualSelection.path;
    }
    if (selectedNodeLoc && selectedNodeLoc.workflowId === active.id && gen.files[selectedNodeLoc.filePath] !== undefined) {
      return selectedNodeLoc.filePath;
    }
    if (activeClass && gen.files[activeClass] !== undefined) {
      return activeClass;
    }
    return visiblePaths[0] ?? allPaths[0] ?? '';
  }, [manualSelection, selectedNodeId, active.id, selectedNodeLoc, gen.files, activeClass, visiblePaths, allPaths]);

  const selectFile = (path: string) => {
    setManualSelection({ forNodeId: selectedNodeId, forWorkflowId: active.id, path });
  };

  const highlightRange =
    selectedNodeLoc && selectedNodeLoc.filePath === file
      ? { startLine: selectedNodeLoc.startLine, endLine: selectedNodeLoc.endLine }
      : null;

  const skippedActive = gen.skipped.find((s) => s.name === active.name);
  const frameworkLabel = FRAMEWORK_LABELS[framework] ?? framework;
  const authRolesEnabled = Boolean(enabledFeatures['authRoles']);

  // Accurate endpoint security analysis (no false positives for secret-protected webhooks or JWT-secured APIs)
  const securitySummary = useMemo(() => {
    const relevant = scopeFilter === 'active' ? gen.endpoints.filter((e) => e.workflowId === active.id) : gen.endpoints;
    const unprotectedWebhooks = relevant.filter((e) => e.kind === 'webhook' && !e.hasSecret);
    const protectedWebhooks = relevant.filter((e) => e.kind === 'webhook' && e.hasSecret);
    const unprotectedApis = !authRolesEnabled ? relevant.filter((e) => e.kind === 'manual') : [];
    const protectedApis = authRolesEnabled ? relevant.filter((e) => e.kind === 'manual') : [];
    return { unprotectedWebhooks, protectedWebhooks, unprotectedApis, protectedApis };
  }, [gen.endpoints, active.id, scopeFilter, authRolesEnabled]);

  const integration = useMemo(() => {
    const trig = triggerOf(active);
    const c = trig?.data.config ?? {};
    let triggerText = 'No trigger configured';
    let txText = '@Transactional · rolls back all DB changes on error';
    if (trig?.data.kind === 'trigger.manual') {
      triggerText = `POST /api/workflows/${c.path || '(unset)'}`;
    } else if (trig?.data.kind === 'trigger.webhook') {
      triggerText = `POST ${c.path || '/webhooks/(unset)'}${c.secret ? ' · X-Webhook-Secret' : ''}`;
    } else if (trig?.data.kind === 'trigger.schedule') {
      triggerText = `Cron ${c.cron || '(unset)'} (${describeCron(c.cron)})`;
    } else if (trig?.data.kind === 'trigger.entity') {
      triggerText = `Hibernate RecordChangedEvent · ${c.entity || 'Unbound'} ${c.event || 'created'}`;
      txText = '@Transactional(REQUIRES_NEW) · runs after commit, rolls back on error';
    }

    const bg = active.backgroundJob;
    const isHttp = trig?.data.kind === 'trigger.manual' || trig?.data.kind === 'trigger.webhook';
    const executionText = bg?.enabled
      ? `Queued via WorkflowJobService · max ${bg.maxRetries ?? 3} retries${isHttp ? ' (HTTP 202)' : ''}`
      : trig?.data.kind === 'trigger.schedule'
        ? 'Scheduled worker · synchronous execution'
        : 'Synchronous · executes inline in request transaction';

    return {
      triggerText,
      txText,
      executionText,
      isAsync: Boolean(bg?.enabled),
      entities: summarizeEntityAccess(active, entities, sharedStateMachines),
    };
  }, [active, entities, sharedStateMachines]);

  if (framework !== 'SPRING_BOOT') {
    return (
      <Shell
        onClose={onClose}
        subtitle={`Target: ${frameworkLabel} · workflow generation unavailable`}
      >
        <div className="space-y-4 p-4">
          <div className="rounded-md border border-border bg-surface-2 p-3.5 text-sm text-muted">
            <p className="font-medium text-content">Spring Boot only</p>
            <p className="mt-1.5 text-xs leading-relaxed">
              Your project is currently targeting <strong className="text-content">{frameworkLabel}</strong>. Visual
              workflow code generation currently outputs Java classes for{' '}
              <strong className="text-content">Spring Boot</strong> only. You can keep designing and simulating
              workflows here, or switch your project target to Spring Boot to generate and download workflow code.
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              setTargetFramework('SPRING_BOOT');
              showToast('Switched project target framework to Spring Boot', 'success');
            }}
            className="btn btn-primary btn-sm w-full"
          >
            <ArrowRightLeft size={14} aria-hidden="true" />
            Switch target framework to Spring Boot
          </button>
        </div>
      </Shell>
    );
  }

  const copy = async () => {
    if (!file) return;
    await navigator.clipboard.writeText(gen.files[file]);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  const downloadFull = async () => {
    setBusy(true);
    try {
      const r = await downloadProject();
      showToast(
        `Project downloaded with ${r.workflowFiles} workflow file(s)${r.skipped.length ? `, ${r.skipped.length} workflow(s) skipped` : ''}`,
        'success',
      );
    } catch (e) {
      showToast(`Could not generate the project: ${(e as Error).message}. Is the backend running?`, 'error');
    } finally {
      setBusy(false);
    }
  };

  const activeFileMeta = file ? gen.fileMeta[file] : undefined;
  const hasUnprotected =
    securitySummary.unprotectedWebhooks.length > 0 || securitySummary.unprotectedApis.length > 0;
  const hasProtected =
    securitySummary.protectedWebhooks.length > 0 || securitySummary.protectedApis.length > 0;

  return (
    <Shell onClose={onClose} subtitle={`${gen.workflowCount} workflow${gen.workflowCount === 1 ? '' : 's'} · ${allPaths.length} files merged into Spring Boot ZIP`}>
      {/* Compact Code Generation Map / Pipeline header */}
      <div className="space-y-2 border-b border-border px-3.5 py-2.5">
        <div
          data-testid="workflow-integration-summary"
          className="rounded-md border border-border bg-surface-2/70 px-2.5 py-2 text-[0.71rem]"
        >
          {/* Pipeline path + collapse toggle */}
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-1 font-mono text-[0.65rem] text-muted">
              <span className="shrink-0 font-sans font-semibold text-content">Output</span>
              <ArrowRight size={10} className="shrink-0 text-accent" aria-hidden="true" />
              <span className="truncate text-accent" title={targetFolder}>
                {targetFolder}
              </span>
            </div>
            <button
              type="button"
              onClick={() => setDetailsOpen((o) => !o)}
              aria-expanded={detailsOpen}
              className="flex shrink-0 items-center gap-0.5 rounded px-1.5 py-0.5 text-[0.65rem] font-medium text-muted hover:bg-surface-hover hover:text-content"
            >
              {detailsOpen ? <ChevronDown size={11} aria-hidden="true" /> : <ChevronRight size={11} aria-hidden="true" />}
              <span>Details</span>
            </button>
          </div>

          {/* Always-visible 1-line summary chips */}
          <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[0.68rem] text-muted">
            <span className="inline-flex min-w-0 items-center gap-1">
              <Zap size={11} className="shrink-0 text-accent" aria-hidden="true" />
              <span className="truncate font-mono text-content">{integration.triggerText}</span>
            </span>
            <span className="inline-flex items-center gap-1">
              <ShieldCheck size={11} className="shrink-0 text-success" aria-hidden="true" />
              <span>{integration.txText.split(' · ')[0]}</span>
            </span>
            <span className="inline-flex items-center gap-1">
              <Clock size={11} className="shrink-0 text-info" aria-hidden="true" />
              <span>{integration.isAsync ? integration.executionText : 'Sync'}</span>
            </span>
          </div>

          {detailsOpen && (
            <dl className="mt-2 space-y-1 border-t border-border/70 pt-2 text-muted">
              <div className="flex items-start gap-1.5">
                <dt className="shrink-0 font-medium text-content">Transaction:</dt>
                <dd>{integration.txText}</dd>
              </div>
              <div className="flex items-start gap-1.5">
                <dt className="shrink-0 font-medium text-content">Execution:</dt>
                <dd>{integration.executionText}</dd>
              </div>
              <div className="flex items-start gap-1.5">
                <Database size={11} className="mt-0.5 shrink-0 text-subtle" aria-hidden="true" />
                <div className="flex min-w-0 flex-wrap items-center gap-1">
                  <dt className="font-medium text-content">Entities:</dt>
                  {integration.entities.length === 0 ? (
                    <dd className="text-subtle">None referenced yet</dd>
                  ) : (
                    integration.entities.map((ent) => (
                      <dd
                        key={ent.name}
                        className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 font-mono text-[0.62rem] ${
                          ent.exists
                            ? 'border-border bg-surface text-content'
                            : 'border-warning/50 bg-warning/10 text-warning'
                        }`}
                      >
                        <span>{ent.name}</span>
                        <span className="text-[0.58rem] uppercase text-subtle">
                          {ent.read && ent.write ? 'R/W' : ent.write ? 'W' : 'R'}
                        </span>
                      </dd>
                    ))
                  )}
                </div>
              </div>
            </dl>
          )}
        </div>

        {skippedActive && (
          <div className="flex gap-2 rounded-md border border-warning/40 bg-warning/10 px-2.5 py-1.5 text-xs text-warning">
            <AlertTriangle size={13} className="mt-0.5 shrink-0" aria-hidden="true" />
            <span>
              &ldquo;{active.name}&rdquo; is not included: {skippedActive.reason}
            </span>
          </div>
        )}

        {/* Contextual Security Status — never warns falsely on secret-protected webhooks */}
        {hasUnprotected ? (
          <div
            data-testid="code-security-warning"
            className="flex gap-2 rounded-md border border-warning/35 bg-warning/8 px-2.5 py-1.5 text-[0.7rem] text-muted"
          >
            <ShieldAlert size={13} className="mt-0.5 shrink-0 text-warning" aria-hidden="true" />
            <span>
              {securitySummary.unprotectedWebhooks.length > 0 && securitySummary.unprotectedApis.length > 0
                ? 'Some API and webhook triggers have no authentication. Enable Auth + Roles (JWT) or add a webhook secret before deploying.'
                : securitySummary.unprotectedWebhooks.length > 0
                  ? 'Webhook trigger has no shared secret. Set a secret in the trigger settings to require X-Webhook-Secret.'
                  : 'API trigger is public while Auth + Roles (JWT) is off. Enable Auth + Roles in Project Config to protect /api/workflows/**.'}
            </span>
          </div>
        ) : hasProtected ? (
          <div
            data-testid="code-security-ok"
            className="flex items-center gap-1.5 rounded-md border border-success/30 bg-success/8 px-2.5 py-1 text-[0.7rem] text-success"
          >
            <Lock size={12} className="shrink-0" aria-hidden="true" />
            <span>
              {[
                securitySummary.protectedWebhooks.length > 0 ? 'Verified via X-Webhook-Secret' : null,
                securitySummary.protectedApis.length > 0 ? 'Protected by JWT (Auth + Roles)' : null,
              ]
                .filter(Boolean)
                .join(' · ')}
            </span>
          </div>
        ) : null}

        <div className="flex gap-2">
          <button
            type="button"
            onClick={downloadFull}
            disabled={busy || !allPaths.length}
            className="btn btn-primary btn-sm flex-1 !py-1.5"
          >
            {busy ? <Loader2 size={13} className="animate-spin" aria-hidden="true" /> : <Download size={13} aria-hidden="true" />}
            Download project (.zip)
          </button>
          <button
            type="button"
            onClick={async () =>
              downloadBlob(
                await workflowOnlyZip(gen.files, projectFolder(projectName)),
                `${projectName.toLowerCase()}-workflows.zip`,
              )
            }
            disabled={!allPaths.length}
            className="btn btn-secondary btn-sm !py-1.5"
            title="Only the workflow files, to copy into an existing project"
          >
            Workflow files only
          </button>
        </div>
      </div>

      {allPaths.length === 0 ? (
        <div className="p-4 text-sm text-muted">
          No workflow is ready to generate yet. Fix the problems shown on the canvas.
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col">
          {/* Single compact file selector bar (leaves ~70-75% height for code viewer) */}
          <div className="border-b border-border bg-surface-2/40 px-3 py-1.5">
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setFileMapOpen((o) => !o)}
                aria-expanded={fileMapOpen}
                title={fileMapOpen ? 'Hide file map' : 'Browse files with purpose descriptions'}
                className={`flex shrink-0 items-center gap-1 rounded px-1.5 py-1 text-[0.7rem] font-medium transition-colors ${
                  fileMapOpen ? 'bg-accent/15 text-accent' : 'text-muted hover:bg-surface-hover hover:text-content'
                }`}
              >
                {fileMapOpen ? <ChevronDown size={12} aria-hidden="true" /> : <ChevronRight size={12} aria-hidden="true" />}
                <FolderTree size={12} aria-hidden="true" />
                <span>{visiblePaths.length}</span>
              </button>

              <select
                aria-label="Generated file"
                value={file}
                onChange={(e) => selectFile(e.target.value)}
                className="select min-w-0 flex-1 !py-1 font-mono !text-[0.71rem]"
              >
                {sections.map((s) => (
                  <optgroup key={s.key} label={s.label}>
                    {s.files.map((p) => (
                      <option key={p} value={p}>
                        {shortOptionLabel(p)}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </select>

              {otherWorkflowFileCount > 0 && (
                <div
                  role="group"
                  aria-label="Workflow file scope"
                  className="flex shrink-0 overflow-hidden rounded-md border border-border bg-surface text-[0.65rem] font-medium"
                >
                  <button
                    type="button"
                    aria-pressed={scopeFilter === 'active'}
                    onClick={() => setScopeFilter('active')}
                    className={`px-1.5 py-1 transition-colors ${
                      scopeFilter === 'active' ? 'bg-accent/15 text-accent' : 'text-muted hover:text-content'
                    }`}
                  >
                    Active
                  </button>
                  <button
                    type="button"
                    aria-pressed={scopeFilter === 'all'}
                    onClick={() => setScopeFilter('all')}
                    className={`border-l border-border px-1.5 py-1 transition-colors ${
                      scopeFilter === 'all' ? 'bg-accent/15 text-accent' : 'text-muted hover:text-content'
                    }`}
                  >
                    All
                  </button>
                </div>
              )}
            </div>

            {fileMapOpen && (
              <div
                data-testid="workflow-file-explorer"
                className="scroll-thin mt-2 max-h-44 space-y-2 overflow-y-auto border-t border-border/60 pt-2 pr-1"
              >
                {sections.map((section) => (
                  <div key={section.key}>
                    <div className="mb-0.5 flex items-center justify-between px-1 text-[0.62rem] font-semibold uppercase tracking-wider text-subtle">
                      <span className="flex items-center gap-1">
                        <Layers size={10} aria-hidden="true" />
                        {section.label}
                      </span>
                      <span className="font-mono">{section.files.length}</span>
                    </div>
                    <div className="space-y-0.5">
                      {section.files.map((p) => {
                        const isSelected = p === file;
                        const fileName = p.split('/').pop() ?? p;
                        const meta = gen.fileMeta[p];
                        return (
                          <button
                            key={p}
                            type="button"
                            onClick={() => {
                              selectFile(p);
                              setFileMapOpen(false);
                            }}
                            title={p}
                            className={`flex w-full flex-col rounded px-2 py-1 text-left transition-colors ${
                              isSelected
                                ? 'bg-accent/15 text-content'
                                : 'text-muted hover:bg-surface-hover hover:text-content'
                            }`}
                          >
                            <span className="truncate font-mono text-[0.7rem] font-medium">{fileName}</span>
                            <span className="truncate text-[0.62rem] text-subtle">{meta?.purpose ?? p}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Active file path + purpose subtitle + step trace badge + copy */}
          <div className="border-b border-border bg-surface px-3 py-1.5">
            <div className="flex items-center justify-between gap-2">
              <span
                data-testid="code-active-path"
                title={file}
                className="min-w-0 truncate font-mono text-[0.66rem] text-muted"
              >
                {file}
              </span>
              <button
                type="button"
                onClick={copy}
                className="btn btn-secondary btn-sm shrink-0 !py-0.5 !px-2 !text-[0.68rem]"
                aria-label="Copy file"
              >
                {copied ? <Check size={11} aria-hidden="true" /> : <Copy size={11} aria-hidden="true" />}
                {copied ? 'Copied' : 'Copy'}
              </button>
            </div>
            {activeFileMeta?.purpose && (
              <p className="mt-0.5 truncate text-[0.66rem] text-subtle" title={activeFileMeta.purpose}>
                {activeFileMeta.purpose}
              </p>
            )}
            {selectedNode && selectedNodeLoc && (
              <div
                data-testid="code-step-trace"
                className="mt-1 flex items-center justify-between gap-2 rounded bg-accent/10 px-2 py-0.5 text-[0.66rem] text-accent"
              >
                <span className="truncate">
                  Step <strong>{selectedNode.data.title}</strong> ·{' '}
                  <code className="font-mono">{selectedNodeLoc.methodName}()</code> (L{selectedNodeLoc.startLine}–L
                  {selectedNodeLoc.endLine})
                </span>
                <div className="flex shrink-0 items-center gap-2">
                  {file !== selectedNodeLoc.filePath && (
                    <button
                      type="button"
                      onClick={() => selectFile(selectedNodeLoc.filePath)}
                      className="font-medium hover:underline"
                    >
                      Jump to method
                    </button>
                  )}
                  {onInspectStep && (
                    <button
                      type="button"
                      onClick={onInspectStep}
                      className="inline-flex items-center gap-1 font-medium hover:underline"
                    >
                      <SlidersHorizontal size={10} aria-hidden="true" />
                      Inspect
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>

          <div className="min-h-0 flex-1">
            <CodeHighlight
              code={gen.files[file] ?? ''}
              filePath={file}
              testId="code-view"
              highlightRange={highlightRange}
            />
          </div>

          <div className="flex items-center justify-between gap-2 border-t border-border px-3.5 py-1.5 text-[0.67rem] text-muted">
            <span className="shrink-0 font-medium text-content">
              {gen.workflowCount} workflow{gen.workflowCount === 1 ? '' : 's'} · {allPaths.length} files
            </span>
            <span className="truncate font-mono">{gen.endpoints.map((e) => e.trigger).join(' · ')}</span>
          </div>
        </div>
      )}
    </Shell>
  );
};

const Shell: React.FC<{ onClose: () => void; subtitle: string; children: React.ReactNode }> = ({
  onClose,
  subtitle,
  children,
}) => (
  <div className="flex h-full flex-col">
    <div className="flex items-center justify-between border-b border-border px-4 py-2.5">
      <div className="flex min-w-0 items-center gap-2">
        <FileCode2 size={16} className="shrink-0 text-accent" aria-hidden="true" />
        <div className="min-w-0">
          <h3 className="text-sm font-semibold text-content">Generated code</h3>
          <p className="truncate text-[0.7rem] text-muted">{subtitle}</p>
        </div>
      </div>
      <button
        type="button"
        onClick={onClose}
        aria-label="Close panel"
        className="shrink-0 rounded p-1 text-subtle hover:bg-surface-hover hover:text-content"
      >
        <X size={16} aria-hidden="true" />
      </button>
    </div>
    {children}
  </div>
);
