import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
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
  ShieldAlert,
  ShieldCheck,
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
import { useToast } from '../../hooks/useToast';
import { CodeHighlight } from './CodeHighlight';

type FileGroupKey = 'workflows' | 'triggers' | 'runtime' | 'config';

interface FileGroup {
  key: FileGroupKey;
  label: string;
  files: string[];
}

const GROUP_LABELS: Record<FileGroupKey, string> = {
  workflows: 'Workflow Classes',
  triggers: 'Triggers / Endpoints',
  runtime: 'Runtime Support',
  config: 'Configuration',
};

const GROUP_ORDER: FileGroupKey[] = ['workflows', 'triggers', 'runtime', 'config'];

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

function classifyFile(path: string): FileGroupKey {
  if (path.includes('/workflow/runtime/')) return 'runtime';
  if (path.endsWith('.properties') || path.includes('/resources/')) return 'config';
  const name = path.split('/').pop() ?? '';
  if (
    name.endsWith('Controller.java') ||
    name.endsWith('Schedule.java') ||
    name === 'WorkflowEventDispatcher.java'
  ) {
    return 'triggers';
  }
  return 'workflows';
}

function shortOptionLabel(path: string): string {
  return path.split('/workflow/')[1] ?? path;
}

interface EntityAccessSummary {
  name: string;
  read: boolean;
  write: boolean;
  exists: boolean;
}

function summarizeEntityAccess(wf: Workflow, entities: ErdEntity[]): EntityAccessSummary[] {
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
        const sm = (wf.stateMachines ?? []).find((m) => m.id === c.stateMachineId);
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
  onClose: () => void;
}> = ({ workflows, active, entities, onClose }) => {
  const basePackage = useDiagramStore((s) => s.basePackage);
  const projectName = useDiagramStore((s) => s.projectName);
  const framework = useDiagramStore((s) => s.targetFramework);
  const enabledFeatures = useDiagramStore((s) => s.enabledFeatures);
  const setTargetFramework = useDiagramStore((s) => s.setTargetFramework);
  const { showToast } = useToast();
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [explorerOpen, setExplorerOpen] = useState(true);
  const [selected, setSelected] = useState<string | null>(null);

  const gen = useMemo(
    () =>
      generateWorkflowsSpring(workflows, entities, {
        basePackage,
        features: enabledFeatures,
      }),
    [workflows, entities, basePackage, enabledFeatures],
  );

  const groups: FileGroup[] = useMemo(() => {
    const buckets: Record<FileGroupKey, string[]> = {
      workflows: [],
      triggers: [],
      runtime: [],
      config: [],
    };
    for (const path of Object.keys(gen.files).sort((a, b) => a.localeCompare(b))) {
      buckets[classifyFile(path)].push(path);
    }
    return GROUP_ORDER.map((key) => ({
      key,
      label: GROUP_LABELS[key],
      files: buckets[key],
    })).filter((g) => g.files.length > 0);
  }, [gen.files]);

  const paths = useMemo(() => groups.flatMap((g) => g.files), [groups]);
  const activeCls = javaClassName(active.name);
  const activeClass = paths.find((p) => p.endsWith(`/${activeCls}.java`));
  const file = selected && gen.files[selected] ? selected : activeClass ?? paths[0];
  const skippedActive = gen.skipped.find((s) => s.name === active.name);
  const hasOpenEndpoints = gen.endpoints.some((e) => e.trigger.startsWith('POST'));
  const frameworkLabel = FRAMEWORK_LABELS[framework] ?? framework;

  const integration = useMemo(() => {
    const trig = triggerOf(active);
    const c = trig?.data.config ?? {};
    let triggerText = 'No trigger configured';
    let txText = '@Transactional · rolls back all DB changes on error';
    if (trig?.data.kind === 'trigger.manual') {
      triggerText = `POST /api/workflows/${c.path || '(unset)'}`;
    } else if (trig?.data.kind === 'trigger.webhook') {
      triggerText = `POST ${c.path || '/webhooks/(unset)'}${c.secret ? ' · secret verified' : ''}`;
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
      entities: summarizeEntityAccess(active, entities),
    };
  }, [active, entities]);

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
            <ArrowRightLeft size={14} />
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

  return (
    <Shell onClose={onClose} subtitle="Spring Boot · included in project preview & ZIP">
      <div className="space-y-2.5 border-b border-border px-4 py-3">
        {/* How It Integrates summary */}
        <div
          data-testid="workflow-integration-summary"
          className="rounded-md border border-border bg-surface-2/70 p-2.5 text-[0.72rem]"
        >
          <div className="mb-1.5 flex items-center justify-between">
            <span className="text-[0.65rem] font-semibold uppercase tracking-wider text-subtle">
              How it integrates · {active.name}
            </span>
            <span className="rounded bg-surface-3 px-1.5 py-0.5 font-mono text-[0.64rem] text-muted">
              {basePackage}.workflow
            </span>
          </div>
          <dl className="space-y-1.5 text-muted">
            <div className="flex items-start gap-2">
              <Zap size={12} className="mt-0.5 shrink-0 text-accent" aria-hidden="true" />
              <div className="min-w-0">
                <dt className="inline font-medium text-content">Trigger: </dt>
                <dd className="inline break-words font-mono text-[0.68rem]">{integration.triggerText}</dd>
              </div>
            </div>
            <div className="flex items-start gap-2">
              <ShieldCheck size={12} className="mt-0.5 shrink-0 text-success" aria-hidden="true" />
              <div className="min-w-0">
                <dt className="inline font-medium text-content">Transaction: </dt>
                <dd className="inline">{integration.txText}</dd>
              </div>
            </div>
            <div className="flex items-start gap-2">
              <Clock size={12} className="mt-0.5 shrink-0 text-info" aria-hidden="true" />
              <div className="min-w-0">
                <dt className="inline font-medium text-content">Execution: </dt>
                <dd className="inline">{integration.executionText}</dd>
              </div>
            </div>
            <div className="flex items-start gap-2">
              <Database size={12} className="mt-0.5 shrink-0 text-subtle" aria-hidden="true" />
              <div className="flex min-w-0 flex-wrap items-center gap-1">
                <dt className="font-medium text-content">Entities:</dt>
                {integration.entities.length === 0 ? (
                  <dd className="text-subtle">None referenced yet</dd>
                ) : (
                  integration.entities.map((ent) => (
                    <dd
                      key={ent.name}
                      className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 font-mono text-[0.64rem] ${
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
        </div>

        {skippedActive && (
          <div className="flex gap-2 rounded-md border border-warning/40 bg-warning/10 p-2 text-xs text-warning">
            <AlertTriangle size={14} className="mt-0.5 shrink-0" />
            <span>
              &ldquo;{active.name}&rdquo; is not included: {skippedActive.reason}
            </span>
          </div>
        )}
        {hasOpenEndpoints && (
          <div className="flex gap-2 rounded-md border border-border bg-surface-2 p-2 text-xs text-muted">
            <ShieldAlert size={14} className="mt-0.5 shrink-0 text-warning" />
            <span>
              API and webhook triggers are public in the generated project. Add Spring Security or a webhook secret
              before deploying.
            </span>
          </div>
        )}

        <div className="flex gap-2">
          <button
            type="button"
            onClick={downloadFull}
            disabled={busy || !paths.length}
            className="btn btn-primary btn-sm flex-1"
          >
            {busy ? <Loader2 size={14} className="animate-spin" /> : <Download size={14} />}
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
            disabled={!paths.length}
            className="btn btn-secondary btn-sm"
            title="Only the workflow files, to copy into an existing project"
          >
            Workflow files only
          </button>
        </div>
      </div>

      {paths.length === 0 ? (
        <div className="p-4 text-sm text-muted">
          No workflow is ready to generate yet. Fix the problems shown on the canvas.
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col">
          {/* Quick select + collapsible grouped explorer */}
          <div className="border-b border-border bg-surface-2/40 px-3 py-2">
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setExplorerOpen((o) => !o)}
                className="flex shrink-0 items-center gap-1 rounded px-1.5 py-1 text-[0.7rem] font-medium text-muted hover:bg-surface-hover hover:text-content"
                aria-expanded={explorerOpen}
                title={explorerOpen ? 'Collapse file groups' : 'Expand file groups'}
              >
                {explorerOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                <FolderTree size={12} />
                <span>{paths.length}</span>
              </button>
              <select
                aria-label="Generated file"
                value={file}
                onChange={(e) => setSelected(e.target.value)}
                className="select min-w-0 flex-1 !py-1 font-mono !text-[0.72rem]"
              >
                {groups.map((g) => (
                  <optgroup key={g.key} label={g.label}>
                    {g.files.map((p) => (
                      <option key={p} value={p}>
                        {shortOptionLabel(p)}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </select>
            </div>

            {explorerOpen && (
              <div
                data-testid="workflow-file-explorer"
                className="scroll-thin mt-2 max-h-40 space-y-2 overflow-y-auto pr-1"
              >
                {groups.map((group) => (
                  <div key={group.key}>
                    <div className="mb-0.5 flex items-center justify-between px-1 text-[0.63rem] font-semibold uppercase tracking-wider text-subtle">
                      <span className="flex items-center gap-1">
                        <Layers size={10} aria-hidden="true" />
                        {group.label}
                      </span>
                      <span className="font-mono">{group.files.length}</span>
                    </div>
                    <div className="space-y-0.5">
                      {group.files.map((p) => {
                        const isSelected = p === file;
                        const fileName = p.split('/').pop() ?? p;
                        return (
                          <button
                            key={p}
                            type="button"
                            onClick={() => setSelected(p)}
                            title={p}
                            className={`flex w-full flex-col rounded px-2 py-1 text-left transition-colors ${
                              isSelected
                                ? 'bg-accent/15 text-content'
                                : 'text-muted hover:bg-surface-hover hover:text-content'
                            }`}
                          >
                            <span className="truncate font-mono text-[0.7rem] font-medium">{fileName}</span>
                            <span className="truncate font-mono text-[0.6rem] text-subtle">{p}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Active file path header + copy */}
          <div className="flex items-center justify-between gap-2 border-b border-border bg-surface px-3 py-1.5">
            <span
              data-testid="code-active-path"
              title={file}
              className="min-w-0 truncate font-mono text-[0.67rem] text-muted"
            >
              {file}
            </span>
            <button
              type="button"
              onClick={copy}
              className="btn btn-secondary btn-sm shrink-0 !py-0.5 !text-[0.7rem]"
              aria-label="Copy file"
            >
              {copied ? <Check size={12} /> : <Copy size={12} />}
              {copied ? 'Copied' : 'Copy'}
            </button>
          </div>

          <div className="min-h-0 flex-1">
            <CodeHighlight code={gen.files[file] ?? ''} filePath={file} testId="code-view" />
          </div>

          <div className="flex items-center justify-between gap-2 border-t border-border px-4 py-2 text-[0.68rem] text-muted">
            <span className="shrink-0 font-medium text-content">{paths.length} files</span>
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
    <div className="flex items-center justify-between border-b border-border px-4 py-3">
      <div className="flex items-center gap-2">
        <FileCode2 size={16} className="text-accent" />
        <div>
          <h3 className="text-sm font-semibold text-content">Generated code</h3>
          <p className="text-xs text-muted">{subtitle}</p>
        </div>
      </div>
      <button
        type="button"
        onClick={onClose}
        aria-label="Close panel"
        className="rounded p-1 text-subtle hover:bg-surface-hover hover:text-content"
      >
        <X size={16} />
      </button>
    </div>
    {children}
  </div>
);
