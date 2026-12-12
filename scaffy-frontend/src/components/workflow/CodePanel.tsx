import React, { useMemo, useState } from 'react';
import {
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
import { describeCron } from '../../workflow/nodeDefs';
import { generateServicesSpringPreview } from '../../workflow/codegen/springServicePreview';
import { downloadProject } from '../../workflow/codegen/download';
import { downloadBlob, projectFolder, workflowOnlyZip } from '../../workflow/codegen/package';
import { useDiagramStore } from '../../store/useDiagramStore';
import useWorkflowStore, { collectStateMachines, useActiveService } from '../../store/useWorkflowStore';
import { useToast } from '../../hooks/useToast';
import { CodeHighlight } from './CodeHighlight';

type FileSectionKey = 'service' | 'other-service' | 'support';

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

function shortOptionLabel(path: string, basePackage: string): string {
  const prefix = `src/main/java/${basePackage.replace(/\./g, '/')}/`;
  return path.startsWith(prefix) ? path.slice(prefix.length) : path;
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
      case 'map.toDto':
        touch(c.entity, 'read');
        break;
      case 'data.create':
      case 'data.update':
      case 'data.save':
      case 'data.delete':
      case 'map.toEntity':
      case 'map.updateFromDto':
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
  const services = useWorkflowStore((s) => s.services);
  const activeService = useActiveService();
  const projectStateMachines = useWorkflowStore((s) => s.stateMachines);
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

  const sharedStateMachines = useMemo(
    () => collectStateMachines(workflows, projectStateMachines),
    [workflows, projectStateMachines],
  );

  const gen = useMemo(
    () =>
      generateServicesSpringPreview(
        services,
        workflows,
        entities,
        basePackage,
        sharedStateMachines,
        activeService?.id,
      ),
    [services, workflows, entities, basePackage, sharedStateMachines, activeService?.id],
  );

  const targetFolder = `${projectFolder(projectName)}/src/main/java/${basePackage.replace(/\./g, '/')}/`;

  const sections: FileSection[] = useMemo(() => {
    const activeFiles: string[] = [];
    const supportFiles: string[] = [];
    const otherFiles: string[] = [];

    for (const path of Object.keys(gen.files).sort((a, b) => a.localeCompare(b))) {
      const meta = gen.fileMeta[path];
      if (meta?.scope === 'service') activeFiles.push(path);
      else if (meta?.scope === 'support') supportFiles.push(path);
      else otherFiles.push(path);
    }

    const result: FileSection[] = [];
    if (activeFiles.length > 0) {
      result.push({
        key: 'service',
        label: `This service (${activeService?.name || active.name})`,
        files: activeFiles,
      });
    }
    if (supportFiles.length > 0) {
      result.push({ key: 'support', label: 'On-demand support', files: supportFiles });
    }
    if (scopeFilter === 'all' && otherFiles.length > 0) {
      result.push({ key: 'other-service', label: 'Other services', files: otherFiles });
    }
    return result;
  }, [gen.files, gen.fileMeta, activeService?.name, active.name, scopeFilter]);

  const otherServiceFileCount = useMemo(
    () => Object.values(gen.fileMeta).filter((m) => m.scope === 'other-service').length,
    [gen.fileMeta],
  );

  const visiblePaths = useMemo(() => sections.flatMap((s) => s.files), [sections]);
  const allPaths = useMemo(() => Object.keys(gen.files).sort((a, b) => a.localeCompare(b)), [gen.files]);
  const selectedNodeLoc = selectedNodeId ? gen.nodeLocations[selectedNodeId] : undefined;
  const selectedNode = selectedNodeId ? active.nodes.find((n) => n.id === selectedNodeId) : undefined;
  const activeImplPath = allPaths.find(
    (p) => gen.fileMeta[p]?.scope === 'service' && p.includes('/service/impl/'),
  );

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
    if (activeImplPath && gen.files[activeImplPath] !== undefined) {
      return activeImplPath;
    }
    return visiblePaths[0] ?? allPaths[0] ?? '';
  }, [manualSelection, selectedNodeId, active.id, selectedNodeLoc, gen.files, activeImplPath, visiblePaths, allPaths]);

  const selectFile = (path: string) => {
    setManualSelection({ forNodeId: selectedNodeId, forWorkflowId: active.id, path });
  };

  const highlightRange =
    selectedNodeLoc && selectedNodeLoc.filePath === file
      ? { startLine: selectedNodeLoc.startLine, endLine: selectedNodeLoc.endLine }
      : null;

  const frameworkLabel = FRAMEWORK_LABELS[framework] ?? framework;
  const authRolesEnabled = Boolean(enabledFeatures['authRoles']);

  const securitySummary = useMemo(() => {
    const relevant =
      scopeFilter === 'active' && activeService
        ? gen.endpoints.filter((e) => e.serviceId === activeService.id)
        : gen.endpoints;
    const unprotectedWebhooks = relevant.filter((e) => e.kind === 'webhook' && !e.hasSecret);
    const protectedWebhooks = relevant.filter((e) => e.kind === 'webhook' && e.hasSecret);
    const unprotectedApis = !authRolesEnabled ? relevant.filter((e) => e.kind === 'rest') : [];
    const protectedApis = authRolesEnabled ? relevant.filter((e) => e.kind === 'rest') : [];
    return { unprotectedWebhooks, protectedWebhooks, unprotectedApis, protectedApis };
  }, [gen.endpoints, activeService, scopeFilter, authRolesEnabled]);

  const integration = useMemo(() => {
    const exp = active.exposure;
    let routeText = `${activeService?.name || 'Service'}.${active.methodName || active.name}()`;
    let txText = active.readOnly
      ? '@Transactional(readOnly = true) · optimized read transaction'
      : '@Transactional · rolls back all DB changes on exception';

    if (exp?.kind === 'rest') {
      const sub = exp.subPath ? (exp.subPath.startsWith('/') ? exp.subPath : `/${exp.subPath}`) : '';
      routeText = `${exp.httpMethod ?? 'POST'} ${(activeService?.basePath || '/api').replace(/\/+$/, '')}${sub}`;
    } else if (exp?.kind === 'webhook') {
      routeText = `POST ${exp.webhookPath || '/webhooks/hook'}${exp.webhookSecret ? ' · X-Webhook-Secret' : ''}`;
    } else if (exp?.kind === 'schedule') {
      routeText = `Cron ${exp.cron || '0 0 9 * * *'} (${describeCron(exp.cron)})`;
    } else if (exp?.kind === 'entityEvent') {
      routeText = `Hibernate Event · On ${exp.eventEntity || 'Record'} ${exp.eventType || 'created'}`;
      txText = '@Transactional(REQUIRES_NEW) · runs after commit';
    }

    const bg = active.backgroundJob;
    const executionText = bg?.enabled
      ? `Queued via WorkflowJobService · max ${bg.maxRetries ?? 3} retries (HTTP 202)`
      : 'Synchronous · executes directly in Spring ServiceImpl';

    return {
      routeText,
      txText,
      executionText,
      isAsync: Boolean(bg?.enabled),
      entities: summarizeEntityAccess(active, entities, sharedStateMachines),
    };
  }, [active, activeService, entities, sharedStateMachines]);

  if (framework !== 'SPRING_BOOT') {
    return (
      <Shell onClose={onClose} subtitle={`Target: ${frameworkLabel} · typed service codegen is Spring Boot only`}>
        <div className="space-y-4 p-4">
          <div className="rounded-md border border-border bg-surface-2 p-3.5 text-sm text-muted">
            <p className="font-medium text-content">Spring Boot only</p>
            <p className="mt-1.5 text-xs leading-relaxed">
              Your project is currently targeting <strong className="text-content">{frameworkLabel}</strong>. Visual
              service code generation currently emits typed Java classes for{' '}
              <strong className="text-content">Spring Boot</strong>. Switch to Spring Boot to generate and download
              your customized services.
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
      showToast(`Project downloaded with ${r.workflowFiles} active service(s)`, 'success');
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
    <Shell
      onClose={onClose}
      subtitle={`${gen.serviceCount} service${gen.serviceCount === 1 ? '' : 's'} · ${gen.operationCount} method${gen.operationCount === 1 ? '' : 's'} · typed Spring Boot`}
    >
      {/* Code Generation Map header */}
      <div className="space-y-2 border-b border-border px-3.5 py-2.5">
        <div
          data-testid="workflow-integration-summary"
          className="rounded-md border border-border bg-surface-2/70 px-2.5 py-2 text-[0.71rem]"
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-1 font-mono text-[0.65rem] text-muted">
              <span className="shrink-0 font-sans font-semibold text-content">Package</span>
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

          <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[0.68rem] text-muted">
            <span className="inline-flex min-w-0 items-center gap-1">
              <Zap size={11} className="shrink-0 text-accent" aria-hidden="true" />
              <span className="truncate font-mono text-content">{integration.routeText}</span>
            </span>
            <span className="inline-flex items-center gap-1">
              <ShieldCheck size={11} className="shrink-0 text-success" aria-hidden="true" />
              <span>{integration.txText.split(' · ')[0]}</span>
            </span>
            <span className="inline-flex items-center gap-1">
              <Clock size={11} className="shrink-0 text-info" aria-hidden="true" />
              <span>{integration.isAsync ? 'Async Job' : 'Direct Service'}</span>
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
                  <dt className="font-medium text-content">Repositories:</dt>
                  {integration.entities.length === 0 ? (
                    <dd className="text-subtle">None referenced</dd>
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
                        <span>{ent.name}Repository</span>
                      </dd>
                    ))
                  )}
                </div>
              </div>
            </dl>
          )}
        </div>

        {/* Security Status */}
        {hasUnprotected ? (
          <div
            data-testid="code-security-warning"
            className="flex gap-2 rounded-md border border-warning/35 bg-warning/8 px-2.5 py-1.5 text-[0.7rem] text-muted"
          >
            <ShieldAlert size={13} className="mt-0.5 shrink-0 text-warning" aria-hidden="true" />
            <span>
              {securitySummary.unprotectedWebhooks.length > 0
                ? 'Webhook has no shared secret. Set X-Webhook-Secret in entry settings before production.'
                : 'REST endpoints are public while Auth + Roles (JWT) is off. Enable Auth + Roles in Project Config to require JWT.'}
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
                `${projectName.toLowerCase()}-services.zip`,
              )
            }
            disabled={!allPaths.length}
            className="btn btn-secondary btn-sm !py-1.5"
            title="Download only the previewed service files"
          >
            Services only
          </button>
        </div>
      </div>

      {allPaths.length === 0 ? (
        <div className="p-4 text-sm text-muted">
          Enable a service or add an entity to preview generated Java services.
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col">
          {/* Compact file selector bar */}
          <div className="border-b border-border bg-surface-2/40 px-3 py-1.5">
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setFileMapOpen((o) => !o)}
                aria-expanded={fileMapOpen}
                title={fileMapOpen ? 'Hide file map' : 'Browse service files with purpose descriptions'}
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
                        {shortOptionLabel(p, basePackage)}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </select>

              {otherServiceFileCount > 0 && (
                <div
                  role="group"
                  aria-label="Service file scope"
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

          {/* Active file path + purpose + step trace */}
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
              {gen.serviceCount} service{gen.serviceCount === 1 ? '' : 's'} · {allPaths.length} files
            </span>
            <span className="truncate font-mono">
              {gen.endpoints
                .filter((e) => scopeFilter === 'all' || !activeService || e.serviceId === activeService.id)
                .map((e) => e.label)
                .join(' · ')}
            </span>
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
          <h3 className="text-sm font-semibold text-content">Generated Service Code</h3>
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
