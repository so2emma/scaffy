import React, { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import {
  Background,
  BackgroundVariant,
  Controls,
  MiniMap,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  type Connection,
  type Edge,
  type IsValidConnection,
  type Node,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import {
  AlertTriangle,
  ArrowRightLeft,
  ArrowUpRight,
  Box,
  CheckCircle2,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  Clock,
  Copy,
  Database,
  FileCode2,
  FlaskConical,
  GitCommit,
  Info,
  Layers,
  LayoutGrid,
  Map as MapIcon,
  Maximize2,
  MoreVertical,
  Plus,
  Power,
  Redo2,
  RotateCcw,
  Search,
  Trash2,
  Undo2,
} from 'lucide-react';
import type { CrudRole, ServiceDefinition, Workflow } from '../../workflow/model';
import { ALL_CRUD_ROLES } from '../../workflow/defaultCrudService';
import { CATEGORY_META, NODE_DEFS, getNodeDef, isTrigger } from '../../workflow/nodeDefs';
import {
  NODE_H,
  NODE_W,
  analyzeWorkflowEntities,
  outgoing,
  triggerOf,
  validateProject,
  type ErdEntity,
  type Issue,
  type WorkflowEntityUsage,
} from '../../workflow/graph';
import useWorkflowStore, {
  canConnect,
  collectStateMachines,
  useActiveService,
  useActiveWorkflow,
  type AddStepTarget,
} from '../../store/useWorkflowStore';
import { useDiagramStore } from '../../store/useDiagramStore';
import { AVAILABLE_FRAMEWORKS } from '../FrameworkSelectorModal';
import { useToast } from '../../hooks/useToast';
import { IssuesContext, WorkflowEdge, WorkflowNodeCard } from './NodeAndEdge';
import { StepInspector } from './StepInspector';
import { TestPanel } from './TestPanel';
import { CodePanel } from './CodePanel';
import { StepPicker } from './StepPicker';
import { NewWorkflowDialog } from './NewWorkflowDialog';
import { StateMachinePanel } from './StateMachinePanel';
import { BackgroundJobPanel } from './BackgroundJobPanel';
import { IssueQuickFixBar } from './IssueQuickFixBar';
import { ICONS, useErdEntities, useWorkflowUi } from './shared';

const nodeTypes = { wf: WorkflowNodeCard };
const edgeTypes = { wf: WorkflowEdge };
const DRAG_MIME = 'application/x-scaffy-step';

const subscribeNarrowViewport = (cb: () => void) => {
  const mq = window.matchMedia('(max-width: 719px)');
  mq.addEventListener('change', cb);
  return () => mq.removeEventListener('change', cb);
};
const getNarrowViewportSnapshot = () => window.matchMedia('(max-width: 719px)').matches;
const getNarrowViewportServerSnapshot = () => false;

/** Where a step added from the palette goes: after the selected step, or cleanly inserted before any terminal Return/Stop/Throw node. */
function appendTarget(wf: Workflow): AddStepTarget {
  const free = (id: string) => {
    const n = wf.nodes.find((x) => x.id === id);
    if (!n) return null;
    const o = getNodeDef(n.data.kind).outputs.find((out) => outgoing(wf.edges, id, out.id).length === 0);
    return o ? { nodeId: id, handle: o.id } : null;
  };
  const sel = wf.nodes.find((n) => n.selected);
  if (sel) {
    const f = free(sel.id);
    if (f) return { after: f };
    const out = getNodeDef(sel.data.kind).outputs[0];
    if (out) return { after: { nodeId: sel.id, handle: out.id } };
    const incomingToSel = wf.edges.find((e) => e.target === sel.id);
    if (incomingToSel) return { edgeId: incomingToSel.id };
  }
  // Follow the first output from the trigger to the end of the chain.
  let cur = triggerOf(wf);
  const seen = new Set<string>();
  while (cur && !seen.has(cur.id)) {
    seen.add(cur.id);
    const f = free(cur.id);
    if (f) return { after: f };
    const next = wf.edges.find((e) => e.source === cur!.id);
    if (!next) {
      // Terminal node (Return / Stop / Throw): insert right before it so the new step stays connected!
      const inc = wf.edges.find((e) => e.target === cur!.id);
      if (inc) return { edgeId: inc.id };
      break;
    }
    cur = wf.nodes.find((n) => n.id === next.target);
  }
  return { position: { x: 0, y: (wf.nodes.reduce((m, n) => Math.max(m, n.position.y), 0) || 0) + 160 } };
}

const Tool: React.FC<{
  onClick: () => void;
  label: string;
  disabled?: boolean;
  active?: boolean;
  children: React.ReactNode;
  text?: string;
  badge?: string | number;
  secondaryLabel?: boolean;
}> = ({ onClick, label, disabled, active, children, text, badge, secondaryLabel }) => (
  <button
    type="button"
    onClick={onClick}
    disabled={disabled}
    title={label}
    aria-label={label}
    aria-pressed={active !== undefined ? active : undefined}
    className={`flex min-h-7 min-w-7 shrink-0 items-center justify-center gap-1 rounded-md px-1.5 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
      active ? 'bg-accent/15 text-accent ring-1 ring-inset ring-accent/35' : 'text-content hover:bg-surface-hover hover:text-accent'
    }`}
  >
    {children}
    {text && <span className={secondaryLabel ? 'hidden @[920px]:inline' : 'hidden @[620px]:inline'}>{text}</span>}
    {badge !== undefined && (
      <span className="rounded bg-surface-3 px-1 font-mono text-[0.62rem] text-muted">{badge}</span>
    )}
  </button>
);

/** Compact overflow menu for secondary canvas controls when toolbar width < 540px. */
const ToolbarOverflowMenu: React.FC<{
  open: boolean;
  onToggle: () => void;
  onClose: () => void;
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
  onTidy: () => void;
  enabled: boolean;
  onToggleEnabled: () => void;
}> = ({ open, onToggle, onClose, canUndo, canRedo, onUndo, onRedo, onTidy, enabled, onToggleEnabled }) => {
  const { fitView } = useReactFlow();
  return (
    <div className="relative @[900px]:hidden">
      <button
        type="button"
        onClick={onToggle}
        aria-label="More actions"
        aria-haspopup="menu"
        aria-expanded={open}
        title="More actions"
        className={`flex min-h-7 min-w-7 items-center justify-center rounded-md px-1 text-content transition-colors ${
          open ? 'bg-accent/15 text-accent ring-1 ring-inset ring-accent/35' : 'hover:bg-surface-hover hover:text-accent'
        }`}
      >
        <MoreVertical size={14} aria-hidden="true" />
      </button>
      {open && (
        <div
          role="menu"
          aria-label="More actions"
          className="absolute right-0 top-9 z-30 w-44 rounded-lg border border-border bg-surface p-1 shadow-xl"
        >
          <button
            type="button"
            role="menuitem"
            disabled={!canUndo}
            onClick={() => {
              onUndo();
              onClose();
            }}
            className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs text-content hover:bg-surface-hover disabled:opacity-40"
          >
            <Undo2 size={13} aria-hidden="true" />
            Undo
          </button>
          <button
            type="button"
            role="menuitem"
            disabled={!canRedo}
            onClick={() => {
              onRedo();
              onClose();
            }}
            className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs text-content hover:bg-surface-hover disabled:opacity-40"
          >
            <Redo2 size={13} aria-hidden="true" />
            Redo
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              onTidy();
              onClose();
            }}
            className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs text-content hover:bg-surface-hover"
          >
            <LayoutGrid size={13} aria-hidden="true" />
            Tidy up layout
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              fitView({ padding: 0.18, maxZoom: 1, duration: 220 });
              onClose();
            }}
            className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs text-content hover:bg-surface-hover"
          >
            <Maximize2 size={13} aria-hidden="true" />
            Fit workflow to view
          </button>
          <div role="separator" className="my-1 border-t border-border" />
          <button
            type="button"
            role="menuitemcheckbox"
            aria-checked={enabled}
            onClick={() => {
              onToggleEnabled();
              onClose();
            }}
            className="flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-xs text-content hover:bg-surface-hover"
          >
            <span>Workflow enabled</span>
            <span className={`font-mono text-[0.65rem] ${enabled ? 'text-success' : 'text-subtle'}`}>
              {enabled ? 'ON' : 'OFF'}
            </span>
          </button>
        </div>
      )}
    </div>
  );
};

// ───────────────────────── Left rail (Services tree + Step palette) ─────────────────────────

function exposureBadge(op: Workflow): { text: string; tone: string } {
  const exp = op.exposure;
  if (exp?.kind === 'rest') {
    const m = (exp.httpMethod ?? 'POST').toUpperCase();
    if (m === 'GET') return { text: 'GET', tone: 'bg-success/15 text-success' };
    if (m === 'POST') return { text: 'POST', tone: 'bg-accent/15 text-accent' };
    if (m === 'PUT' || m === 'PATCH') return { text: m, tone: 'bg-warning/15 text-warning' };
    if (m === 'DELETE') return { text: 'DEL', tone: 'bg-danger/15 text-danger' };
    return { text: m, tone: 'bg-surface-3 text-muted' };
  }
  if (exp?.kind === 'internal') return { text: 'INT', tone: 'bg-surface-3 text-muted' };
  if (exp?.kind === 'schedule') return { text: 'CRON', tone: 'bg-info/15 text-info' };
  if (exp?.kind === 'webhook') return { text: 'HOOK', tone: 'bg-accent/15 text-accent' };
  if (exp?.kind === 'entityEvent') return { text: 'EVT', tone: 'bg-warning/15 text-warning' };
  const t = triggerOf(op);
  if (t?.data.kind === 'trigger.schedule') return { text: 'CRON', tone: 'bg-info/15 text-info' };
  if (t?.data.kind === 'trigger.webhook') return { text: 'HOOK', tone: 'bg-accent/15 text-accent' };
  if (t?.data.kind === 'trigger.entity') return { text: 'EVT', tone: 'bg-warning/15 text-warning' };
  return { text: 'POST', tone: 'bg-accent/15 text-accent' };
}

function sortOpsForService(ops: Workflow[]): Workflow[] {
  const roleOrder = new Map<string, number>(ALL_CRUD_ROLES.map((r, idx) => [r, idx]));
  return [...ops].sort((a, b) => {
    const ra = a.crudRole ? (roleOrder.get(a.crudRole) ?? 99) : 100;
    const rb = b.crudRole ? (roleOrder.get(b.crudRole) ?? 99) : 100;
    if (ra !== rb) return ra - rb;
    return a.createdAt.localeCompare(b.createdAt);
  });
}

const LeftRail: React.FC<{
  issues: Map<string, Issue[]>;
  entities: ErdEntity[];
  onNewOperation: (serviceId?: string, entityName?: string) => void;
  onNewService: () => void;
  collapsed: boolean;
  setCollapsed: (v: boolean) => void;
}> = ({ issues, entities, onNewOperation, onNewService, collapsed, setCollapsed }) => {
  const services = useWorkflowStore((s) => s.services);
  const workflows = useWorkflowStore((s) => s.workflows);
  const activeId = useWorkflowStore((s) => s.activeId);
  const setActive = useWorkflowStore((s) => s.setActive);
  const duplicate = useWorkflowStore((s) => s.duplicateWorkflow);
  const remove = useWorkflowStore((s) => s.deleteWorkflow);
  const deleteService = useWorkflowStore((s) => s.deleteService);
  const enableEntityService = useWorkflowStore((s) => s.enableEntityService);
  const restoreCrudOperation = useWorkflowStore((s) => s.restoreCrudOperation);
  const addStep = useWorkflowStore((s) => s.addStep);
  const setPanel = useWorkflowUi((s) => s.setPanel);
  const wf = useActiveWorkflow();
  const [railTab, setRailTab] = useState<'services' | 'steps'>('services');
  const [filter, setFilter] = useState('');
  const [stepFilter, setStepFilter] = useState('');
  const [confirmDeleteOpId, setConfirmDeleteOpId] = useState<string | null>(null);
  const [confirmServiceId, setConfirmServiceId] = useState<string | null>(null);
  const steps = NODE_DEFS.filter((d) => !isTrigger(d.kind));
  const entityMap = useMemo(() => new Map(entities.map((e) => [e.name, e])), [entities]);

  const opsByService = useMemo(() => {
    const map = new Map<string, Workflow[]>();
    for (const op of workflows) {
      const key = op.serviceId ?? '__unassigned__';
      const list = map.get(key) ?? [];
      list.push(op);
      map.set(key, list);
    }
    for (const [k, list] of map.entries()) {
      map.set(k, sortOpsForService(list));
    }
    return map;
  }, [workflows]);

  const q = filter.trim().toLowerCase();
  const matchesFilter = (svc: ServiceDefinition, ops: Workflow[]) => {
    if (!q) return true;
    if (svc.name.toLowerCase().includes(q)) return true;
    if (svc.entityName?.toLowerCase().includes(q)) return true;
    if (svc.basePath?.toLowerCase().includes(q)) return true;
    return ops.some(
      (op) =>
        op.name.toLowerCase().includes(q) ||
        (op.methodName ?? '').toLowerCase().includes(q),
    );
  };

  const entityServices = useMemo(
    () =>
      services
        .filter((s) => s.kind === 'entity')
        .filter((s) => matchesFilter(s, opsByService.get(s.id) ?? [])),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [services, opsByService, q],
  );
  const standaloneServices = useMemo(
    () =>
      services
        .filter((s) => s.kind === 'standalone')
        .filter((s) => matchesFilter(s, opsByService.get(s.id) ?? [])),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [services, opsByService, q],
  );

  if (collapsed) {
    return (
      <aside className="flex w-12 shrink-0 flex-col items-center gap-1 border-r border-border bg-surface py-2" aria-label="Services (collapsed)">
        <button
          type="button"
          onClick={() => setCollapsed(false)}
          className="rounded-md p-2 text-muted hover:bg-surface-hover hover:text-content"
          title="Expand sidebar"
          aria-label="Expand sidebar"
        >
          <ChevronsRight size={16} aria-hidden="true" />
        </button>
        <button
          type="button"
          onClick={() => onNewOperation()}
          className="rounded-md p-2 text-accent hover:bg-surface-hover"
          title="Add service method"
          aria-label="Add service method"
        >
          <Plus size={16} aria-hidden="true" />
        </button>
        <div className="my-1 h-px w-6 bg-border" />
        {wf &&
          steps.map((d) => {
            const Icon = ICONS[d.icon];
            return (
              <button
                key={d.kind}
                type="button"
                draggable
                onDragStart={(e) => e.dataTransfer.setData(DRAG_MIME, d.kind)}
                onClick={() => addStep(d.kind, appendTarget(wf)) && setPanel('step')}
                title={`Add "${d.label}"`}
                aria-label={`Add ${d.label}`}
                className="rounded-md p-1.5 hover:bg-surface-hover"
                style={{ color: CATEGORY_META[d.category].color }}
              >
                <Icon size={15} aria-hidden="true" />
              </button>
            );
          })}
      </aside>
    );
  }

  const renderServiceGroup = (svc: ServiceDefinition) => {
    const allOps = opsByService.get(svc.id) ?? [];
    const visibleOps = q
      ? allOps.filter(
          (op) =>
            svc.name.toLowerCase().includes(q) ||
            op.name.toLowerCase().includes(q) ||
            (op.methodName ?? '').toLowerCase().includes(q),
        )
      : allOps;
    const deletedRoles = (svc.deletedCrudRoles ?? []).filter(
      (r) => !allOps.some((op) => op.crudRole === r),
    );
    const boundEntity = svc.entityName ? entityMap.get(svc.entityName) : undefined;
    const isConfirmingSvc = confirmServiceId === svc.id;

    return (
      <details
        key={svc.id}
        open={svc.enabled}
        data-testid={`service-group-${svc.name}`}
        className={`service-group rounded-md border border-transparent ${svc.enabled ? '' : 'opacity-70'}`}
      >
        <summary className="group/svc flex cursor-pointer select-none items-center justify-between gap-1 rounded-md px-1.5 py-1.5 hover:bg-surface-hover">
          <span className="flex min-w-0 items-center gap-1.5">
            <ChevronRight size={13} className="service-chevron shrink-0 text-subtle" aria-hidden="true" />
            {svc.kind === 'entity' ? (
              <Database size={12} className="shrink-0 text-primary" aria-hidden="true" />
            ) : (
              <Box size={12} className="shrink-0 text-accent" aria-hidden="true" />
            )}
            <span className="truncate text-xs font-semibold text-content">{svc.name}</span>
          </span>
          <span className="flex shrink-0 items-center gap-1">
            {!svc.enabled ? (
              <span className="rounded bg-surface-3 px-1.5 py-0.5 text-[0.6rem] font-medium text-subtle">
                Off
              </span>
            ) : (
              <span className="rounded bg-surface-2 px-1 font-mono text-[0.62rem] text-muted">
                {allOps.length}
              </span>
            )}
          </span>
        </summary>

        <div className="space-y-1 pb-1.5 pl-3 pr-1 pt-0.5">
          {/* Service base path + inline actions */}
          <div className="flex items-center justify-between gap-1 px-1 text-[0.65rem] text-subtle">
            <span className="truncate font-mono">{svc.basePath || 'internal'}</span>
            {isConfirmingSvc ? (
              <div className="flex shrink-0 items-center gap-1">
                <button
                  type="button"
                  onClick={() => {
                    deleteService(svc.id);
                    setConfirmServiceId(null);
                  }}
                  className="rounded bg-danger px-1.5 py-0.5 text-[0.62rem] font-semibold text-white hover:bg-danger-hover"
                >
                  {svc.kind === 'entity' ? 'Disable' : 'Delete'}
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmServiceId(null)}
                  className="rounded border border-border bg-surface px-1.5 py-0.5 text-[0.62rem] text-muted hover:text-content"
                >
                  Cancel
                </button>
              </div>
            ) : svc.enabled ? (
              <div className="flex shrink-0 items-center gap-0.5">
                <button
                  type="button"
                  onClick={() => onNewOperation(svc.id, svc.entityName)}
                  title={`Add method to ${svc.name}`}
                  aria-label={`Add method to ${svc.name}`}
                  className="rounded p-0.5 text-subtle hover:bg-surface-hover hover:text-accent"
                >
                  <Plus size={12} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmServiceId(svc.id)}
                  title={
                    svc.kind === 'entity'
                      ? `Disable ${svc.name} (keeps Entity & Repository)`
                      : `Delete ${svc.name}`
                  }
                  aria-label={svc.kind === 'entity' ? `Disable ${svc.name}` : `Delete ${svc.name}`}
                  className="rounded p-0.5 text-subtle hover:bg-danger/10 hover:text-danger"
                >
                  {svc.kind === 'entity' ? (
                    <Power size={11} aria-hidden="true" />
                  ) : (
                    <Trash2 size={11} aria-hidden="true" />
                  )}
                </button>
              </div>
            ) : (
              boundEntity && (
                <button
                  type="button"
                  onClick={() => enableEntityService(boundEntity)}
                  className="rounded border border-primary/40 bg-primary/10 px-1.5 py-0.5 text-[0.62rem] font-semibold text-primary hover:bg-primary/20"
                >
                  Enable
                </button>
              )
            )}
          </div>

          {!svc.enabled ? (
            <p className="px-1 text-[0.66rem] text-muted">
              Service &amp; Controller skipped (Entity &amp; Repository remain).
            </p>
          ) : (
            <>
              <ul className="space-y-0.5">
                {visibleOps.map((op) => {
                  const errs = (issues.get(op.id) || []).filter((i) => i.level === 'error').length;
                  const on = op.id === activeId;
                  const badge = exposureBadge(op);
                  const displayName = op.methodName || op.name;
                  return (
                    <li key={op.id} className="group relative">
                      <button
                        type="button"
                        data-testid={`service-op-${svc.name}-${displayName}`}
                        onClick={() => {
                          setActive(op.id);
                          setPanel(null);
                        }}
                        aria-current={on ? 'true' : undefined}
                        className={`flex w-full items-center gap-1.5 rounded-md px-1.5 py-1.5 pr-12 text-left transition-colors ${
                          on ? 'bg-accent/12 text-accent' : 'text-content hover:bg-surface-hover'
                        } ${op.enabled ? '' : 'opacity-55'}`}
                      >
                        <span
                          className={`w-9 shrink-0 rounded px-1 py-0.5 text-center font-mono text-[0.58rem] font-bold ${badge.tone}`}
                        >
                          {badge.text}
                        </span>
                        <span className={`min-w-0 flex-1 truncate font-mono text-xs ${on ? 'font-semibold' : ''}`}>
                          {displayName}
                        </span>
                        {!op.enabled && (
                          <span className="shrink-0 rounded bg-surface-3 px-1 text-[0.58rem] font-medium text-subtle">
                            Off
                          </span>
                        )}
                        {op.crudRole && op.customized && (
                          <span
                            className="h-1.5 w-1.5 shrink-0 rounded-full bg-warning"
                            title="Customized CRUD flow"
                            aria-label="Customized"
                          />
                        )}
                        {errs > 0 && (
                          <span
                            className="h-1.5 w-1.5 shrink-0 rounded-full bg-danger"
                            title={`${errs} problem(s)`}
                            aria-label={`${errs} problems`}
                          />
                        )}
                      </button>

                      <div
                        className={`absolute right-1 top-1 gap-0.5 ${
                          confirmDeleteOpId === op.id || on
                            ? 'flex'
                            : 'hidden group-focus-within:flex group-hover:flex'
                        }`}
                      >
                        {confirmDeleteOpId === op.id ? (
                          <>
                            <button
                              type="button"
                              onClick={() => {
                                remove(op.id);
                                setConfirmDeleteOpId(null);
                              }}
                              className="rounded bg-danger px-1.5 py-0.5 text-[0.62rem] font-semibold text-white hover:bg-danger-hover"
                              aria-label={`Confirm delete ${displayName}`}
                            >
                              Delete
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteOpId(null)}
                              className="rounded border border-border bg-surface px-1 py-0.5 text-[0.62rem] text-muted hover:text-content"
                            >
                              Cancel
                            </button>
                          </>
                        ) : (
                          <>
                            <button
                              type="button"
                              onClick={() => duplicate(op.id)}
                              className="rounded p-1 text-subtle hover:bg-surface-3 hover:text-content"
                              title="Duplicate method"
                              aria-label={`Duplicate ${displayName}`}
                            >
                              <Copy size={11} aria-hidden="true" />
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteOpId(op.id)}
                              className="rounded p-1 text-subtle hover:bg-danger/10 hover:text-danger"
                              title={`Delete ${displayName}`}
                              aria-label={`Delete ${displayName}`}
                            >
                              <Trash2 size={11} aria-hidden="true" />
                            </button>
                          </>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>

              {/* Restore chips for deleted standard CRUD operations */}
              {deletedRoles.length > 0 && boundEntity && (
                <div className="flex flex-wrap items-center gap-1 px-1 pt-1">
                  <span className="text-[0.62rem] text-subtle">Restore:</span>
                  {deletedRoles.map((role: CrudRole) => (
                    <button
                      key={role}
                      type="button"
                      data-testid={`restore-crud-${svc.name}-${role}`}
                      onClick={() => restoreCrudOperation(svc.id, role, boundEntity)}
                      className="rounded border border-dashed border-border-strong bg-surface-2 px-1.5 py-0.5 font-mono text-[0.6rem] text-muted hover:border-accent hover:text-accent"
                    >
                      + {role}
                    </button>
                  ))}
                </div>
              )}
            </>
          )}
        </div>
      </details>
    );
  };

  const activeRailTab = wf ? railTab : 'services';
  const stepQ = stepFilter.trim().toLowerCase();

  return (
    <aside className="flex w-64 shrink-0 flex-col border-r border-border bg-surface lg:w-68" aria-label="Services">
      <div className="flex items-center justify-between px-3 pb-2 pt-3">
        <h2 className="text-xs font-semibold uppercase tracking-wider text-subtle">Services</h2>
        <div className="flex gap-0.5">
          <button
            type="button"
            data-testid="new-service-or-op-btn"
            onClick={() => onNewOperation()}
            className="btn btn-accent btn-sm !px-2 !py-1"
            aria-label="New service or method"
          >
            <Plus size={13} aria-hidden="true" /> New
          </button>
          <button
            type="button"
            onClick={() => setCollapsed(true)}
            className="rounded-md p-1.5 text-muted hover:bg-surface-hover hover:text-content"
            title="Collapse sidebar"
            aria-label="Collapse sidebar"
          >
            <ChevronsLeft size={15} aria-hidden="true" />
          </button>
        </div>
      </div>

      {/* Full-height segmented switcher between Services tree and Add Steps palette */}
      {wf && (
        <div className="px-2.5 pb-2">
          <div
            role="tablist"
            aria-label="Sidebar view"
            className="grid grid-cols-2 gap-1 rounded-lg border border-border bg-surface-2 p-0.5"
          >
            <button
              type="button"
              role="tab"
              aria-selected={activeRailTab === 'services'}
              onClick={() => setRailTab('services')}
              className={`flex items-center justify-center gap-1 rounded-md py-1 text-xs font-medium transition-colors ${
                activeRailTab === 'services'
                  ? 'bg-surface text-accent shadow-xs'
                  : 'text-muted hover:text-content'
              }`}
            >
              <span>Services</span>
              <span className="rounded bg-surface-3 px-1 font-mono text-[0.6rem] text-muted">
                {services.length}
              </span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeRailTab === 'steps'}
              onClick={() => setRailTab('steps')}
              className={`flex items-center justify-center gap-1 rounded-md py-1 text-xs font-medium transition-colors ${
                activeRailTab === 'steps'
                  ? 'bg-surface text-accent shadow-xs'
                  : 'text-muted hover:text-content'
              }`}
            >
              <Plus size={11} aria-hidden="true" />
              <span>Add Steps</span>
            </button>
          </div>
        </div>
      )}

      {activeRailTab === 'services' ? (
        <>
          {(services.length >= 2 || workflows.length >= 5) && (
            <div className="px-2.5 pb-2">
              <div className="relative flex items-center">
                <Search size={12} className="pointer-events-none absolute left-2.5 text-subtle" aria-hidden="true" />
                <input
                  type="text"
                  value={filter}
                  onChange={(e) => setFilter(e.target.value)}
                  placeholder="Filter services or methods…"
                  aria-label="Filter services or methods"
                  className="input !py-1 !pl-7 !text-xs"
                />
              </div>
            </div>
          )}

          <div className="scroll-thin min-h-0 flex-1 space-y-3 overflow-y-auto px-2 pb-4">
            {services.length === 0 && (
              <p className="px-2 py-3 text-xs text-muted">
                Add entities in the ERD Designer to auto-scaffold their CRUD services, or create a standalone Application Service.
              </p>
            )}

            {entityServices.length > 0 && (
              <section aria-label="Entity Services" className="space-y-1">
                <div className="px-1.5">
                  <div className="text-[0.62rem] font-semibold uppercase tracking-wider text-subtle">
                    Entity Services ({entityServices.length})
                  </div>
                  <p className="text-[0.65rem] text-subtle">
                    Auto-generated CRUD · click to customize or delete
                  </p>
                </div>
                {entityServices.map(renderServiceGroup)}
              </section>
            )}

            <section aria-label="Application Services" className="space-y-1 border-t border-border/60 pt-2.5">
              <div className="flex items-center justify-between px-1.5">
                <span className="text-[0.62rem] font-semibold uppercase tracking-wider text-subtle">
                  Application Services ({standaloneServices.length})
                </span>
                <button
                  type="button"
                  data-testid="new-standalone-service-btn"
                  onClick={onNewService}
                  className="rounded px-1.5 py-0.5 text-[0.64rem] font-medium text-accent hover:bg-surface-hover"
                >
                  + Service
                </button>
              </div>
              {standaloneServices.length === 0 ? (
                <p className="px-1.5 text-[0.68rem] leading-relaxed text-subtle">
                  Cross-entity orchestration services (e.g. CheckoutService).
                </p>
              ) : (
                standaloneServices.map(renderServiceGroup)
              )}
            </section>
          </div>
        </>
      ) : (
        wf && (
          <div className="flex min-h-0 flex-1 flex-col">
            <div className="px-2.5 pb-2">
              <div className="relative flex items-center">
                <Search size={12} className="pointer-events-none absolute left-2.5 text-subtle" aria-hidden="true" />
                <input
                  type="text"
                  value={stepFilter}
                  onChange={(e) => setStepFilter(e.target.value)}
                  placeholder="Search steps to add…"
                  aria-label="Filter step palette"
                  className="input !py-1 !pl-7 !text-xs"
                />
              </div>
              <p className="mt-1.5 px-0.5 text-[0.66rem] text-muted">
                Click a step to append it, or drag directly onto the canvas.
              </p>
            </div>
            <div className="scroll-thin min-h-0 flex-1 overflow-y-auto px-2 pb-4">
              {(['data', 'logic', 'control', 'integration'] as const).map((cat) => {
                const catSteps = steps.filter(
                  (d) =>
                    d.category === cat &&
                    (!stepQ ||
                      d.label.toLowerCase().includes(stepQ) ||
                      d.description.toLowerCase().includes(stepQ)),
                );
                if (catSteps.length === 0) return null;
                return (
                  <div key={cat} className="mt-2.5 first:mt-0.5">
                    <div
                      className="px-1.5 pb-1 text-[0.65rem] font-semibold uppercase tracking-wider"
                      style={{ color: CATEGORY_META[cat].color }}
                    >
                      {CATEGORY_META[cat].label}
                    </div>
                    {catSteps.map((d) => {
                      const Icon = ICONS[d.icon];
                      return (
                        <button
                          key={d.kind}
                          type="button"
                          draggable
                          onDragStart={(e) => {
                            e.dataTransfer.setData(DRAG_MIME, d.kind);
                            e.dataTransfer.effectAllowed = 'copy';
                          }}
                          onClick={() => addStep(d.kind, appendTarget(wf)) && setPanel('step')}
                          title={d.description}
                          className="flex w-full cursor-grab items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs text-content hover:bg-surface-hover active:cursor-grabbing"
                        >
                          <Icon size={13} style={{ color: CATEGORY_META[cat].color }} className="shrink-0" aria-hidden="true" />
                          <span className="truncate">{d.label}</span>
                        </button>
                      );
                    })}
                  </div>
                );
              })}
            </div>
          </div>
        )
      )}
    </aside>
  );
};

// ───────────────────────── Canvas ─────────────────────────

const Canvas: React.FC<{ wf: Workflow; showMinimap: boolean }> = ({ wf, showMinimap }) => {
  const onNodesChange = useWorkflowStore((s) => s.onNodesChange);
  const onEdgesChange = useWorkflowStore((s) => s.onEdgesChange);
  const connect = useWorkflowStore((s) => s.connect);
  const addStep = useWorkflowStore((s) => s.addStep);
  const snapshot = useWorkflowStore((s) => s.snapshot);
  const theme = useDiagramStore((s) => s.theme);
  const setPanel = useWorkflowUi((s) => s.setPanel);
  const panel = useWorkflowUi((s) => s.panel);
  const { screenToFlowPosition, fitView, getViewport, setCenter, setViewport } = useReactFlow();
  const wrapper = useRef<HTMLDivElement>(null);

  // Once per workflow (the canvas is remounted per id): fit it, keeping text readable.
  useEffect(() => {
    const t = setTimeout(async () => {
      await fitView({ padding: 0.16, maxZoom: 1 });
      const { zoom } = getViewport();
      const trigger = triggerOf(wf);
      if (zoom < 0.72 && trigger && wrapper.current) {
        const z = 0.82;
        const width = wrapper.current.getBoundingClientRect().width;
        setViewport({ x: width / 2 - (trigger.position.x + NODE_W / 2) * z, y: 40 - trigger.position.y * z, zoom: z });
      }
    }, 30);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fitView]);

  // When a newly selected step is outside the visible area, pan to it without changing zoom.
  const sel = wf.nodes.find((n) => n.selected);
  const selRef = useRef(sel);
  useEffect(() => {
    selRef.current = sel;
  }, [sel]);

  const selKey = sel ? `${sel.id}:${sel.position.x}:${sel.position.y}` : '';
  useEffect(() => {
    if (!sel || !wrapper.current) return;
    const { x, y, zoom } = getViewport();
    const { width, height } = wrapper.current.getBoundingClientRect();
    const sx = sel.position.x * zoom + x;
    const sy = sel.position.y * zoom + y;
    const margin = 80;
    if (sx < margin || sy < margin || sx + NODE_W * zoom > width - margin || sy + NODE_H * zoom > height - margin) {
      setCenter(sel.position.x + NODE_W / 2, sel.position.y + NODE_H / 2, { zoom, duration: 250 });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selKey]);

  // Smoothly pan/fit when the canvas resizes (e.g. opening/switching a docked right panel or collapsing the rail)
  useEffect(() => {
    const el = wrapper.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    let lastSize: { w: number; h: number } | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const ro = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      if (!rect || rect.width <= 0 || rect.height <= 0) return;
      if (!lastSize) {
        lastSize = { w: rect.width, h: rect.height };
        return;
      }
      if (Math.abs(rect.width - lastSize.w) < 24 && Math.abs(rect.height - lastSize.h) < 24) {
        return;
      }
      lastSize = { w: rect.width, h: rect.height };
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        const curSel = selRef.current;
        if (curSel) {
          const { x, y, zoom } = getViewport();
          const sx = curSel.position.x * zoom + x;
          const sy = curSel.position.y * zoom + y;
          const margin = 56;
          if (
            sx < margin ||
            sy < margin ||
            sx + NODE_W * zoom > rect.width - margin ||
            sy + NODE_H * zoom > rect.height - margin
          ) {
            setCenter(curSel.position.x + NODE_W / 2, curSel.position.y + NODE_H / 2, { zoom, duration: 220 });
          }
        } else {
          fitView({ padding: 0.16, maxZoom: 1, duration: 240 });
        }
      }, 140);
    });

    ro.observe(el);
    return () => {
      ro.disconnect();
      if (timer) clearTimeout(timer);
    };
  }, [fitView, getViewport, setCenter]);

  const isValidConnection: IsValidConnection = useCallback((c) => canConnect(wf, c), [wf]);

  return (
    <div ref={wrapper} className="@container relative h-full min-h-0 min-w-0 flex-1 bg-canvas">
      <ReactFlow
        className={`wf-canvas ${theme === 'dark' ? 'dark' : ''}`}
        nodes={wf.nodes as unknown as Node[]}
        edges={wf.edges as unknown as Edge[]}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        onNodesChange={onNodesChange}
        onEdgesChange={onEdgesChange}
        onConnect={(c: Connection) => connect(c)}
        isValidConnection={isValidConnection}
        onNodeClick={() => {
          if (panel !== 'code') setPanel('step');
        }}
        onPaneClick={() => panel === 'step' && setPanel(null)}
        onNodeDragStart={() => snapshot()}
        onDragOver={(e) => {
          if (e.dataTransfer.types.includes(DRAG_MIME)) {
            e.preventDefault();
            e.dataTransfer.dropEffect = 'copy';
          }
        }}
        onDrop={(e) => {
          const kind = e.dataTransfer.getData(DRAG_MIME) as Workflow['nodes'][number]['data']['kind'];
          if (!kind) return;
          e.preventDefault();
          const p = screenToFlowPosition({ x: e.clientX, y: e.clientY });
          if (addStep(kind, { position: { x: p.x - 136, y: p.y - 44 } })) setPanel('step');
        }}
        deleteKeyCode={['Backspace', 'Delete']}
        minZoom={0.2}
        maxZoom={1.5}
        proOptions={{ hideAttribution: true }}
      >
        <Background variant={BackgroundVariant.Dots} gap={20} size={1} color="var(--dot-grid)" />
        <Controls showInteractive={false} position="bottom-left" />
        {showMinimap && (
          <div className="hidden @[640px]:block">
            <MiniMap
              pannable
              zoomable
              position="bottom-right"
              maskColor="color-mix(in srgb, var(--c-canvas) 65%, transparent)"
              style={{ background: 'var(--c-surface)', width: 148, height: 96 }}
              nodeColor="var(--c-border-strong)"
              nodeStrokeColor="var(--c-accent)"
              nodeStrokeWidth={2}
            />
          </div>
        )}
        {wf.nodes.length === 1 && (
          <div className="pointer-events-none absolute bottom-16 left-1/2 z-10 -translate-x-1/2 rounded-md border border-border bg-surface/95 px-3 py-1.5 text-xs text-muted shadow-sm">
            Click <Plus size={11} className="inline" aria-hidden="true" /> under the trigger to add the first step
          </div>
        )}
      </ReactFlow>
    </div>
  );
};

// ───────────────────────── Entity usage popover ─────────────────────────

const EntityUsageMenu: React.FC<{
  usage: WorkflowEntityUsage[];
  open: boolean;
  onToggle: () => void;
  onClose: () => void;
  onJumpToErd: (entityName: string) => void;
}> = ({ usage, open, onToggle, onClose, onJumpToErd }) => {
  const missingCount = usage.filter((u) => !u.exists || u.missingFields.length > 0).length;
  return (
    <div className="relative">
      <button
        type="button"
        data-testid="wf-entities-btn"
        onClick={onToggle}
        aria-expanded={open}
        title="ERD entities used by this workflow"
        className={`flex min-h-7 items-center gap-1 rounded-md px-2 text-xs font-medium transition-colors ${
          missingCount > 0
            ? 'text-warning hover:bg-warning/10'
            : open
              ? 'bg-accent/15 text-accent'
              : 'text-muted hover:bg-surface-hover hover:text-content'
        }`}
      >
        <Database size={13} aria-hidden="true" />
        <span className="hidden @[980px]:inline">Entities</span>
        <span className="rounded bg-surface-3 px-1 font-mono text-[0.65rem] text-content">{usage.length}</span>
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="ERD entities used"
          className="absolute left-0 top-9 z-30 w-72 rounded-lg border border-border bg-surface p-2 shadow-xl"
        >
          <div className="mb-1.5 flex items-center justify-between px-1">
            <span className="text-[0.68rem] font-semibold uppercase tracking-wider text-subtle">
              ERD entities used
            </span>
            <span className="text-[0.65rem] text-muted">{usage.length} total</span>
          </div>
          {usage.length === 0 ? (
            <p className="px-1 py-2 text-xs text-muted">
              No ERD entities referenced yet. Bind a Record trigger or add a Find / Create / Update step.
            </p>
          ) : (
            <ul className="space-y-1">
              {usage.map((u) => (
                <li
                  key={u.name}
                  className={`flex items-center justify-between gap-2 rounded-md border px-2 py-1.5 text-xs ${
                    !u.exists || u.missingFields.length > 0
                      ? 'border-warning/40 bg-warning/5'
                      : 'border-border bg-surface-2/60'
                  }`}
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      {(!u.exists || u.missingFields.length > 0) && (
                        <AlertTriangle size={12} className="shrink-0 text-warning" aria-hidden="true" />
                      )}
                      <span className="truncate font-semibold text-content">{u.name}</span>
                    </div>
                    <div className="truncate text-[0.66rem] text-muted">
                      {!u.exists
                        ? 'Missing from ERD'
                        : u.missingFields.length > 0
                          ? `Missing field(s): ${u.missingFields.join(', ')}`
                          : u.operations.join(' · ')}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onJumpToErd(u.name);
                    }}
                    className="btn btn-ghost btn-sm shrink-0 !px-1.5 !py-0.5 !text-[0.68rem] text-accent"
                    title={u.exists ? `View ${u.name} in ERD Designer` : 'Open ERD Designer'}
                  >
                    ERD
                    <ArrowUpRight size={11} aria-hidden="true" />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
};

// ───────────────────────── Workspace ─────────────────────────

export const WorkflowWorkspace: React.FC = () => {
  const workflows = useWorkflowStore((s) => s.workflows);
  const projectStateMachines = useWorkflowStore((s) => s.stateMachines);
  const wf = useActiveWorkflow();
  const activeService = useActiveService();
  const setActive = useWorkflowStore((s) => s.setActive);
  const rename = useWorkflowStore((s) => s.renameWorkflow);
  const setEnabled = useWorkflowStore((s) => s.setEnabled);
  const resetOperationToDefault = useWorkflowStore((s) => s.resetOperationToDefault);
  const undo = useWorkflowStore((s) => s.undo);
  const redo = useWorkflowStore((s) => s.redo);
  const tidy = useWorkflowStore((s) => s.tidy);
  const selectNode = useWorkflowStore((s) => s.selectNode);
  const history = useWorkflowStore((s) => (wf ? s.history[wf.id] : undefined));
  const panel = useWorkflowUi((s) => s.panel);
  const setPanel = useWorkflowUi((s) => s.setPanel);
  const jumpToErdEntity = useWorkflowUi((s) => s.jumpToErdEntity);
  const pendingNewWorkflow = useWorkflowUi((s) => s.pendingNewWorkflow);
  const consumePendingNewWorkflow = useWorkflowUi((s) => s.consumePendingNewWorkflow);
  const entities = useErdEntities();
  const targetFramework = useDiagramStore((s) => s.targetFramework);
  const setTargetFramework = useDiagramStore((s) => s.setTargetFramework);
  const { showToast } = useToast();
  const [dialogSeed, setDialogSeed] = useState<{
    open: boolean;
    serviceId?: string;
    entity?: string;
    mode?: 'operation' | 'service';
  }>({ open: false });
  const isDialogOpen = dialogSeed.open || Boolean(pendingNewWorkflow);
  const [confirmReset, setConfirmReset] = useState(false);
  const isNarrowViewport = useSyncExternalStore(
    subscribeNarrowViewport,
    getNarrowViewportSnapshot,
    getNarrowViewportServerSnapshot,
  );
  const [collapsedOverride, setCollapsedOverride] = useState<boolean | null>(null);
  const collapsed = collapsedOverride ?? isNarrowViewport;
  const setCollapsed = useCallback((v: boolean) => setCollapsedOverride(v), []);
  const [showIssues, setShowIssues] = useState(false);
  const [showEntitiesMenu, setShowEntitiesMenu] = useState(false);
  const [showOverflowMenu, setShowOverflowMenu] = useState(false);
  const [showMinimap, setShowMinimap] = useState(true);
  const [showFrameworkPlan, setShowFrameworkPlan] = useState(false);
  const topBarRef = useRef<HTMLDivElement>(null);
  const currentFrameworkLabel =
    AVAILABLE_FRAMEWORKS.find((fw) => fw.id === targetFramework)?.displayName ?? targetFramework;

  // Keep a valid workflow selected.
  useEffect(() => {
    if (!wf && workflows.length) setActive(workflows[0].id);
  }, [wf, workflows, setActive]);

  // Dismiss toolbar popovers on outside click.
  useEffect(() => {
    if (!showIssues && !showEntitiesMenu && !showOverflowMenu) return;
    const onPointerDown = (e: PointerEvent) => {
      if (e.target instanceof Element && topBarRef.current?.contains(e.target)) return;
      setShowIssues(false);
      setShowEntitiesMenu(false);
      setShowOverflowMenu(false);
    };
    window.addEventListener('pointerdown', onPointerDown, true);
    return () => window.removeEventListener('pointerdown', onPointerDown, true);
  }, [showIssues, showEntitiesMenu, showOverflowMenu]);

  // Arrow-key navigation fallback across toolbar buttons when native `focusgroup` is unavailable
  useEffect(() => {
    const bar = topBarRef.current;
    if (!bar || 'focusGroup' in HTMLElement.prototype) return;
    const getItems = () =>
      Array.from(bar.querySelectorAll<HTMLButtonElement>('button')).filter(
        (b) => !b.closest('[role="menu"], [role="dialog"], [aria-label="Problems"]') && b.offsetParent !== null,
      );
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (!target || target.closest('input, textarea, select, [role="menu"], [role="dialog"]')) return;
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
      const items = getItems();
      const idx = items.indexOf(target as HTMLButtonElement);
      if (idx === -1 || items.length < 2) return;
      const rtl = getComputedStyle(bar).direction === 'rtl';
      let nextIdx = idx;
      if (e.key === 'Home') nextIdx = 0;
      else if (e.key === 'End') nextIdx = items.length - 1;
      else if (e.key === 'ArrowRight') nextIdx = (idx + (rtl ? -1 : 1) + items.length) % items.length;
      else if (e.key === 'ArrowLeft') nextIdx = (idx + (rtl ? 1 : -1) + items.length) % items.length;
      e.preventDefault();
      items[nextIdx]?.focus();
    };
    bar.addEventListener('keydown', onKeyDown);
    return () => bar.removeEventListener('keydown', onKeyDown);
  }, [wf?.id]);

  const allStateMachines = useMemo(
    () => collectStateMachines(workflows, projectStateMachines),
    [workflows, projectStateMachines],
  );
  const issueMap = useMemo(
    () => validateProject(workflows, entities, allStateMachines),
    [workflows, entities, allStateMachines],
  );
  const issues = useMemo(() => (wf ? issueMap.get(wf.id) || [] : []), [issueMap, wf]);
  const byNode = useMemo(() => {
    const m = new Map<string, Issue[]>();
    issues.forEach((i) => i.nodeId && m.set(i.nodeId, [...(m.get(i.nodeId) || []), i]));
    return m;
  }, [issues]);
  const entityUsage = useMemo(
    () => (wf ? analyzeWorkflowEntities(wf, entities, allStateMachines) : []),
    [wf, entities, allStateMachines],
  );
  const errors = issues.filter((i) => i.level === 'error').length;
  const selected = wf?.nodes.find((n) => n.selected);
  const panelOpen = panel === 'step' ? !!selected : !!panel && !!wf;

  // Undo / redo shortcuts (ignored while typing in a field).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t.closest('input, textarea, select, [contenteditable="true"]')) return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) redo();
        else undo();
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        redo();
      } else if (e.key === 'Escape') {
        if (showIssues || showEntitiesMenu || showOverflowMenu) {
          setShowIssues(false);
          setShowEntitiesMenu(false);
          setShowOverflowMenu(false);
        } else if (panel) {
          setPanel(null);
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [undo, redo, panel, setPanel, showIssues, showEntitiesMenu, showOverflowMenu]);

  const focusNode = (id: string) => {
    selectNode(id);
    setPanel('step');
    setShowIssues(false);
  };

  const activeBoundEntity = useMemo(
    () => (activeService?.entityName ? entities.find((e) => e.name === activeService.entityName) : undefined),
    [activeService, entities],
  );

  return (
    <div className="flex h-full min-h-0 w-full" data-testid="workflow-workspace">
      <LeftRail
        issues={issueMap}
        entities={entities}
        onNewOperation={(serviceId, entity) => setDialogSeed({ open: true, serviceId, entity, mode: 'operation' })}
        onNewService={() => setDialogSeed({ open: true, mode: 'service' })}
        collapsed={collapsed}
        setCollapsed={setCollapsed}
      />

      <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-canvas">
        {targetFramework !== 'SPRING_BOOT' && (
          <div
            data-testid="workflow-framework-banner"
            role="status"
            className="shrink-0 border-b border-warning/35 bg-warning/10 px-3 py-2 text-xs text-content"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-2">
                <Info size={14} className="shrink-0 text-warning" aria-hidden="true" />
                <span className="min-w-0">
                  Target framework is <strong>{currentFrameworkLabel}</strong>. You can design and simulate services
                  here, while typed service code generation currently emits Java for{' '}
                  <strong>Spring Boot</strong>.
                </span>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setShowFrameworkPlan((v) => !v)}
                  aria-expanded={showFrameworkPlan}
                  className="btn btn-ghost btn-sm !px-2 !py-1 !text-[0.7rem]"
                >
                  {showFrameworkPlan ? 'Hide details' : 'Multi-framework status'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setTargetFramework('SPRING_BOOT');
                    showToast('Switched project target framework to Spring Boot', 'success');
                  }}
                  className="btn btn-primary btn-sm !px-2.5 !py-1 !text-[0.7rem]"
                >
                  <ArrowRightLeft size={12} aria-hidden="true" />
                  Switch to Spring Boot
                </button>
              </div>
            </div>
            {showFrameworkPlan && (
              <p className="mt-1.5 border-t border-warning/25 pt-1.5 text-[0.7rem] text-muted">
                Service operation flows are stored in a framework-agnostic JSON IR (method signatures, repository
                queries, DTO mapping, state transitions, and service calls). The Spring Boot emitter compiles this IR
                into typed Java Service, ServiceImpl, Controller, and Repository classes; Express, FastAPI, and NestJS
                emitters plug into the same IR without changing your saved services.
              </p>
            )}
          </div>
        )}
        {!wf ? (
          <div className="flex h-full items-center justify-center p-6">
            <div className="max-w-md rounded-xl border border-border bg-surface p-8 text-center shadow-lg">
              <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-lg bg-accent/10 text-accent">
                <Layers size={24} aria-hidden="true" />
              </div>
              <h2 className="text-lg font-semibold text-content">Visual Application Services</h2>
              <p className="mt-2 text-sm text-muted">
                Every ERD entity automatically gets an editable CRUD service (<code className="font-mono text-xs">getAll</code>,{' '}
                <code className="font-mono text-xs">getById</code>, <code className="font-mono text-xs">create</code>,{' '}
                <code className="font-mono text-xs">update</code>, <code className="font-mono text-xs">delete</code>). Customize any method, delete endpoints you don&apos;t need, or create a standalone Application Service.
              </p>
              <button
                type="button"
                onClick={() => setDialogSeed({ open: true, mode: 'service' })}
                className="btn btn-accent mt-5"
              >
                <Plus size={16} aria-hidden="true" /> Create Application Service
              </button>
            </div>
          </div>
        ) : (
          <IssuesContext.Provider value={byNode}>
            <ReactFlowProvider key={wf.id}>
              {/* Full-width non-overlapping workspace bar (40px height preserves >800px canvas at 1440x900) */}
              <div
                ref={topBarRef}
                role="toolbar"
                {...({ focusgroup: 'toolbar wrap' } as Record<string, string>)}
                aria-label="Service operation toolbar"
                data-testid="workflow-toolbar"
                className="@container z-20 flex h-10 shrink-0 items-center justify-between gap-2 border-b border-border bg-surface px-2.5"
              >
                {/* Left cluster: service breadcrumb, method name, reset-default, enabled toggle, status, ERD entities */}
                <div className="flex min-w-0 flex-1 items-center gap-1.5">
                  {activeService && (
                    <span
                      data-testid="active-service-breadcrumb"
                      className="hidden shrink-0 items-center gap-1 rounded border border-border bg-surface-2 px-1.5 py-0.5 font-mono text-[0.7rem] font-medium text-muted @[860px]:inline-flex"
                    >
                      {activeService.name}
                    </span>
                  )}
                  <input
                    aria-label="Operation name"
                    value={wf.name}
                    onChange={(e) => rename(wf.id, e.target.value)}
                    title="Click to rename operation"
                    className="min-w-[4.5rem] max-w-[13rem] flex-1 rounded-md border border-border/60 bg-surface-2/40 px-2 py-0.5 font-mono text-sm font-semibold text-content outline-none transition-colors hover:border-border-strong focus:border-border-focus focus:bg-surface"
                  />
                  {wf.crudRole && wf.customized && activeBoundEntity && (
                    <div className="relative shrink-0">
                      <button
                        type="button"
                        data-testid="reset-crud-default-btn"
                        onClick={() => {
                          setShowIssues(false);
                          setShowEntitiesMenu(false);
                          setConfirmReset((v) => !v);
                        }}
                        aria-expanded={confirmReset}
                        title="Reset this CRUD operation back to its clean standard Spring Boot implementation"
                        className="hidden shrink-0 items-center gap-1 rounded-md border border-warning/35 bg-warning/10 px-1.5 py-0.5 text-[0.68rem] font-medium text-warning hover:bg-warning/20 @[640px]:inline-flex"
                      >
                        <RotateCcw size={11} aria-hidden="true" />
                        <span>Reset<span className="hidden @[960px]:inline"> default</span></span>
                      </button>
                      {confirmReset && (
                        <div className="absolute left-0 top-9 z-30 w-56 rounded-lg border border-border bg-surface p-2.5 shadow-xl">
                          <p className="text-xs text-content">
                            Restore <strong className="font-mono">{wf.crudRole}</strong> to default CRUD?
                          </p>
                          <p className="mt-0.5 text-[0.68rem] text-muted">
                            Replaces custom steps with the clean standard implementation.
                          </p>
                          <div className="mt-2 flex items-center justify-end gap-1.5">
                            <button
                              type="button"
                              onClick={() => setConfirmReset(false)}
                              className="rounded border border-border bg-surface px-2 py-1 text-[0.68rem] font-medium text-muted hover:text-content"
                            >
                              Cancel
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                resetOperationToDefault(wf.id, activeBoundEntity);
                                setConfirmReset(false);
                                showToast(`Reset ${activeService?.name}.${wf.crudRole} to default CRUD`, 'info');
                              }}
                              className="rounded bg-warning px-2 py-1 text-[0.68rem] font-semibold text-white hover:opacity-90"
                            >
                              Confirm reset
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                  <label
                    className="hidden shrink-0 cursor-pointer items-center gap-1.5 rounded-md border border-border/70 bg-surface-2/50 px-2 py-0.5 text-xs text-muted hover:border-border-strong hover:text-content @[600px]:flex"
                    title="Disabled methods are omitted from generated service & controller code"
                  >
                    <input
                      type="checkbox"
                      checked={wf.enabled}
                      onChange={(e) => setEnabled(wf.id, e.target.checked)}
                      className="h-3.5 w-3.5 accent-[var(--c-accent)]"
                    />
                    <span>Enabled</span>
                  </label>

                  <span role="separator" aria-orientation="vertical" className="mx-0.5 hidden h-4 border-l border-border @[540px]:block" />

                  <div className="relative shrink-0">
                    <button
                      type="button"
                      data-testid="wf-status"
                      onClick={() => {
                        setShowEntitiesMenu(false);
                        setShowOverflowMenu(false);
                        setShowIssues((v) => !v);
                      }}
                      aria-expanded={showIssues}
                      className={`flex min-h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-md px-1.5 text-xs font-medium transition-colors @[540px]:px-2 ${
                        errors
                          ? 'text-danger hover:bg-danger/10'
                          : issues.length
                            ? 'text-warning hover:bg-warning/10'
                            : 'text-success hover:bg-success/10'
                      }`}
                    >
                      {issues.length ? (
                        <AlertTriangle size={13} aria-hidden="true" />
                      ) : (
                        <CheckCircle2 size={13} aria-hidden="true" />
                      )}
                      <span>{issues.length ? `${issues.length} problem${issues.length > 1 ? 's' : ''}` : 'Ready'}</span>
                    </button>
                    {showIssues && issues.length > 0 && (
                      <ul
                        className="scroll-thin absolute left-0 top-9 z-30 max-h-72 w-[min(20rem,calc(100vw-2rem))] space-y-0.5 overflow-y-auto rounded-lg border border-border bg-surface p-1.5 shadow-xl"
                        aria-label="Problems"
                      >
                        {issues.map((i, k) => {
                          const n = wf.nodes.find((x) => x.id === i.nodeId);
                          return (
                            <li key={k} className="rounded-md px-2 py-1.5 hover:bg-surface-hover">
                              <button
                                type="button"
                                onClick={() => (i.nodeId ? focusNode(i.nodeId) : setShowIssues(false))}
                                className="w-full text-left"
                              >
                                <div className={`text-xs ${i.level === 'error' ? 'text-danger' : 'text-warning'}`}>
                                  {i.message}
                                </div>
                                {n && <div className="text-[0.7rem] text-muted">{n.data.title}</div>}
                              </button>
                              {i.fix && (
                                <IssueQuickFixBar
                                  issue={i}
                                  workflowId={wf.id}
                                  entities={entities}
                                />
                              )}
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </div>

                  <div className="hidden shrink-0 @[460px]:block">
                    <EntityUsageMenu
                      usage={entityUsage}
                      open={showEntitiesMenu}
                      onToggle={() => {
                        setShowIssues(false);
                        setShowOverflowMenu(false);
                        setShowEntitiesMenu((v) => !v);
                      }}
                      onClose={() => setShowEntitiesMenu(false)}
                      onJumpToErd={jumpToErdEntity}
                    />
                  </div>
                </div>

                {/* Right cluster: canvas history/layout + right-drawer panels + narrow overflow */}
                <div className="flex shrink-0 items-center gap-1">
                  <div role="group" aria-label="History and layout" className="hidden items-center gap-0.5 @[900px]:flex">
                    <Tool onClick={undo} label="Undo (Ctrl+Z)" disabled={!history?.past.length}>
                      <Undo2 size={14} aria-hidden="true" />
                    </Tool>
                    <Tool onClick={redo} label="Redo (Ctrl+Shift+Z)" disabled={!history?.future.length}>
                      <Redo2 size={14} aria-hidden="true" />
                    </Tool>
                    <Tool onClick={tidy} label="Tidy up layout" text="Tidy" secondaryLabel>
                      <LayoutGrid size={14} aria-hidden="true" />
                    </Tool>
                    <Tool
                      onClick={() => setShowMinimap((m) => !m)}
                      label={showMinimap ? 'Hide minimap' : 'Show minimap'}
                      active={showMinimap}
                    >
                      <MapIcon size={14} aria-hidden="true" />
                    </Tool>
                  </div>

                  <span role="separator" aria-orientation="vertical" className="mx-0.5 hidden h-4 border-l border-border @[900px]:block" />

                  <div role="group" aria-label="Workflow panels" className="flex items-center gap-0.5">
                    <Tool
                      onClick={() => setPanel(panel === 'stateMachines' ? null : 'stateMachines')}
                      label="State machines"
                      text="States"
                      active={panel === 'stateMachines'}
                      badge={allStateMachines.length ? allStateMachines.length : undefined}
                    >
                      <GitCommit size={14} aria-hidden="true" />
                    </Tool>
                    <Tool
                      onClick={() => setPanel(panel === 'backgroundJob' ? null : 'backgroundJob')}
                      label="Background jobs"
                      text="Jobs"
                      active={panel === 'backgroundJob'}
                      badge={wf.backgroundJob?.enabled ? 'ON' : undefined}
                    >
                      <Clock size={14} aria-hidden="true" />
                    </Tool>
                    <Tool
                      onClick={() => setPanel(panel === 'test' ? null : 'test')}
                      label="Test run"
                      text="Test"
                      active={panel === 'test'}
                    >
                      <FlaskConical size={14} aria-hidden="true" />
                    </Tool>
                    <Tool
                      onClick={() => setPanel(panel === 'code' ? null : 'code')}
                      label="Generated code"
                      text="Code"
                      active={panel === 'code'}
                    >
                      <FileCode2 size={14} aria-hidden="true" />
                    </Tool>
                    <ToolbarOverflowMenu
                      open={showOverflowMenu}
                      onToggle={() => {
                        setShowIssues(false);
                        setShowEntitiesMenu(false);
                        setShowOverflowMenu((v) => !v);
                      }}
                      onClose={() => setShowOverflowMenu(false)}
                      canUndo={Boolean(history?.past.length)}
                      canRedo={Boolean(history?.future.length)}
                      onUndo={undo}
                      onRedo={redo}
                      onTidy={tidy}
                      enabled={wf.enabled}
                      onToggleEnabled={() => setEnabled(wf.id, !wf.enabled)}
                    />
                  </div>
                </div>
              </div>

              {/* Canvas + Docked right panel */}
              <div className="flex min-h-0 flex-1">
                <Canvas wf={wf} showMinimap={showMinimap} />

                {panelOpen && (
                  <aside
                    className={`shrink-0 border-l border-border bg-surface ${
                      panel === 'code' ? 'w-[min(560px,50vw)]' : 'w-[min(380px,46vw)]'
                    }`}
                    aria-label={
                      panel === 'step'
                        ? 'Step settings'
                        : panel === 'test'
                          ? 'Test run'
                          : panel === 'code'
                            ? 'Generated code'
                            : panel === 'stateMachines'
                              ? 'State machines'
                              : 'Background jobs'
                    }
                  >
                    {panel === 'step' && selected && (
                      <StepInspector
                        key={selected.id}
                        node={selected}
                        issues={byNode.get(selected.id) || []}
                        entities={entities}
                        onClose={() => setPanel(null)}
                      />
                    )}
                    {panel === 'test' && (
                      <TestPanel
                        key={wf.id}
                        wf={wf}
                        entities={entities}
                        issues={issues}
                        onClose={() => setPanel(null)}
                        onSelect={(id) => selectNode(id)}
                      />
                    )}
                    {panel === 'code' && (
                      <CodePanel
                        workflows={workflows}
                        active={wf}
                        entities={entities}
                        selectedNodeId={selected?.id ?? null}
                        onInspectStep={() => setPanel('step')}
                        onClose={() => setPanel(null)}
                      />
                    )}
                    {panel === 'stateMachines' && (
                      <StateMachinePanel wf={wf} entities={entities} issues={issues} onClose={() => setPanel(null)} />
                    )}
                    {panel === 'backgroundJob' && <BackgroundJobPanel wf={wf} onClose={() => setPanel(null)} />}
                  </aside>
                )}
              </div>
            </ReactFlowProvider>
          </IssuesContext.Provider>
        )}
      </div>

      <StepPicker />
      {isDialogOpen && (
        <NewWorkflowDialog
          key={
            pendingNewWorkflow
              ? `pending:${pendingNewWorkflow.serviceId ?? ''}:${pendingNewWorkflow.entity ?? ''}:${pendingNewWorkflow.mode ?? ''}`
              : `local:${dialogSeed.serviceId ?? ''}:${dialogSeed.entity ?? ''}:${dialogSeed.mode ?? ''}`
          }
          open
          initialEntity={pendingNewWorkflow?.entity ?? dialogSeed.entity}
          initialServiceId={pendingNewWorkflow?.serviceId ?? dialogSeed.serviceId ?? activeService?.id}
          initialMode={pendingNewWorkflow?.mode ?? dialogSeed.mode ?? 'operation'}
          initialTrigger={pendingNewWorkflow?.trigger}
          onClose={() => {
            setDialogSeed({ open: false });
            if (pendingNewWorkflow) consumePendingNewWorkflow();
          }}
        />
      )}
    </div>
  );
};
