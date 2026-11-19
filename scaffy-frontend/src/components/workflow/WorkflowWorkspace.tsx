import React, { useCallback, useEffect, useMemo, useState } from 'react';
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
  CheckCircle2,
  ChevronsLeft,
  ChevronsRight,
  Clock,
  Copy,
  FileCode2,
  FlaskConical,
  GitCommit,
  LayoutGrid,
  Plus,
  Redo2,
  Trash2,
  Undo2,
  Workflow as WorkflowIcon,
} from 'lucide-react';
import type { Workflow } from '../../workflow/model';
import { CATEGORY_META, NODE_DEFS, getNodeDef, isTrigger } from '../../workflow/nodeDefs';
import { NODE_H, NODE_W, outgoing, triggerOf, validateProject, type Issue } from '../../workflow/graph';
import useWorkflowStore, { canConnect, useActiveWorkflow, type AddStepTarget } from '../../store/useWorkflowStore';
import { useDiagramStore } from '../../store/useDiagramStore';
import { IssuesContext, WorkflowEdge, WorkflowNodeCard } from './NodeAndEdge';
import { StepInspector } from './StepInspector';
import { TestPanel } from './TestPanel';
import { CodePanel } from './CodePanel';
import { StepPicker } from './StepPicker';
import { NewWorkflowDialog } from './NewWorkflowDialog';
import { StateMachinePanel } from './StateMachinePanel';
import { BackgroundJobPanel } from './BackgroundJobPanel';
import { ICONS, useErdEntities, useWorkflowUi } from './shared';

const nodeTypes = { wf: WorkflowNodeCard };
const edgeTypes = { wf: WorkflowEdge };
const DRAG_MIME = 'application/x-scaffy-step';

/** Where a step added from the palette goes: after the selected step, else at the end of the main path. */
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
  }
  // Follow the first output from the trigger to the end of the chain.
  let cur = triggerOf(wf);
  const seen = new Set<string>();
  while (cur && !seen.has(cur.id)) {
    seen.add(cur.id);
    const f = free(cur.id);
    if (f) return { after: f };
    const next = wf.edges.find((e) => e.source === cur!.id);
    cur = next ? wf.nodes.find((n) => n.id === next.target) : undefined;
  }
  return { position: { x: 0, y: (wf.nodes.reduce((m, n) => Math.max(m, n.position.y), 0) || 0) + 160 } };
}

const Tool: React.FC<{ onClick: () => void; label: string; disabled?: boolean; active?: boolean; children: React.ReactNode; text?: string }> = ({
  onClick,
  label,
  disabled,
  active,
  children,
  text,
}) => (
  <button
    type="button"
    onClick={onClick}
    disabled={disabled}
    title={label}
    aria-label={label}
    aria-pressed={active}
    className={`flex h-8 items-center gap-1.5 rounded-md px-2 text-sm font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
      active ? 'bg-accent/15 text-accent' : 'text-content hover:bg-surface-hover hover:text-accent'
    }`}
  >
    {children}
    {text && <span className="hidden xl:inline">{text}</span>}
  </button>
);

// ───────────────────────── Left rail ─────────────────────────

const LeftRail: React.FC<{ issues: Map<string, Issue[]>; onNew: () => void; collapsed: boolean; setCollapsed: (v: boolean) => void }> = ({
  issues,
  onNew,
  collapsed,
  setCollapsed,
}) => {
  const workflows = useWorkflowStore((s) => s.workflows);
  const activeId = useWorkflowStore((s) => s.activeId);
  const setActive = useWorkflowStore((s) => s.setActive);
  const duplicate = useWorkflowStore((s) => s.duplicateWorkflow);
  const remove = useWorkflowStore((s) => s.deleteWorkflow);
  const addStep = useWorkflowStore((s) => s.addStep);
  const setPanel = useWorkflowUi((s) => s.setPanel);
  const wf = useActiveWorkflow();
  const steps = NODE_DEFS.filter((d) => !isTrigger(d.kind));

  if (collapsed) {
    return (
      <aside className="flex w-12 shrink-0 flex-col items-center gap-1 border-r border-border bg-surface py-2" aria-label="Workflows (collapsed)">
        <button onClick={() => setCollapsed(false)} className="rounded-md p-2 text-muted hover:bg-surface-hover hover:text-content" title="Expand sidebar" aria-label="Expand sidebar">
          <ChevronsRight size={16} />
        </button>
        <button onClick={onNew} className="rounded-md p-2 text-accent hover:bg-surface-hover" title="New workflow" aria-label="New workflow">
          <Plus size={16} />
        </button>
        <div className="my-1 h-px w-6 bg-border" />
        {wf &&
          steps.map((d) => {
            const Icon = ICONS[d.icon];
            return (
              <button
                key={d.kind}
                draggable
                onDragStart={(e) => e.dataTransfer.setData(DRAG_MIME, d.kind)}
                onClick={() => addStep(d.kind, appendTarget(wf)) && setPanel('step')}
                title={`Add "${d.label}"`}
                aria-label={`Add ${d.label}`}
                className="rounded-md p-1.5 hover:bg-surface-hover"
                style={{ color: CATEGORY_META[d.category].color }}
              >
                <Icon size={15} />
              </button>
            );
          })}
      </aside>
    );
  }

  return (
    <aside className="flex w-64 shrink-0 flex-col border-r border-border bg-surface" aria-label="Workflows">
      <div className="flex items-center justify-between px-3 pb-2 pt-3">
        <h2 className="text-xs font-semibold uppercase tracking-wider text-subtle">Workflows</h2>
        <div className="flex gap-0.5">
          <button onClick={onNew} className="btn btn-accent btn-sm !px-2 !py-1" aria-label="New workflow">
            <Plus size={13} /> New
          </button>
          <button onClick={() => setCollapsed(true)} className="rounded-md p-1.5 text-muted hover:bg-surface-hover hover:text-content" title="Collapse sidebar" aria-label="Collapse sidebar">
            <ChevronsLeft size={15} />
          </button>
        </div>
      </div>
      <ul className="max-h-[40%] space-y-0.5 overflow-y-auto px-2 pb-2">
        {workflows.length === 0 && <li className="px-2 py-3 text-xs text-muted">No workflows yet.</li>}
        {workflows.map((w) => {
          const errs = (issues.get(w.id) || []).filter((i) => i.level === 'error').length;
          const t = triggerOf(w);
          const on = w.id === activeId;
          return (
            <li key={w.id} className="group relative">
              <button
                onClick={() => {
                  setActive(w.id);
                  setPanel(null);
                }}
                aria-current={on ? 'true' : undefined}
                className={`w-full rounded-md px-2.5 py-2 pr-14 text-left transition-colors ${on ? 'bg-accent/10' : 'hover:bg-surface-hover'} ${w.enabled ? '' : 'opacity-60'}`}
              >
                <div className="flex items-center gap-1.5">
                  <span aria-hidden className={`h-1.5 w-1.5 shrink-0 rounded-full ${!w.enabled ? 'bg-subtle' : errs ? 'bg-danger' : 'bg-success'}`} title={!w.enabled ? 'Disabled' : errs ? `${errs} problem(s)` : 'Ready'} />
                  <span className={`truncate text-sm ${on ? 'font-semibold text-accent' : 'text-content'}`}>{w.name}</span>
                </div>
                <div className="truncate pl-3 text-[0.7rem] text-muted">{t ? getNodeDef(t.data.kind).summary(t.data.config) : 'No trigger'}</div>
              </button>
              <div className="absolute right-1 top-1.5 hidden gap-0.5 group-focus-within:flex group-hover:flex">
                <button onClick={() => duplicate(w.id)} className="rounded p-1 text-subtle hover:bg-surface-3 hover:text-content" title="Duplicate" aria-label={`Duplicate ${w.name}`}>
                  <Copy size={12} />
                </button>
                <button
                  onClick={() => window.confirm(`Delete workflow "${w.name}"? This cannot be undone.`) && remove(w.id)}
                  className="rounded p-1 text-subtle hover:bg-danger/10 hover:text-danger"
                  title="Delete"
                  aria-label={`Delete ${w.name}`}
                >
                  <Trash2 size={12} />
                </button>
              </div>
            </li>
          );
        })}
      </ul>

      {wf && (
        <div className="flex min-h-0 flex-1 flex-col border-t border-border">
          <div className="px-3 pb-1 pt-3">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-subtle">Add a step</h2>
            <p className="text-[0.7rem] text-muted">Click to add after the selected step, or drag onto the canvas.</p>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
            {(['data', 'logic', 'control', 'integration'] as const).map((cat) => (
              <div key={cat} className="mt-2">
                <div className="px-1 pb-1 text-[0.65rem] font-semibold uppercase tracking-wider" style={{ color: CATEGORY_META[cat].color }}>
                  {CATEGORY_META[cat].label}
                </div>
                {steps
                  .filter((d) => d.category === cat)
                  .map((d) => {
                    const Icon = ICONS[d.icon];
                    return (
                      <button
                        key={d.kind}
                        draggable
                        onDragStart={(e) => {
                          e.dataTransfer.setData(DRAG_MIME, d.kind);
                          e.dataTransfer.effectAllowed = 'copy';
                        }}
                        onClick={() => addStep(d.kind, appendTarget(wf)) && setPanel('step')}
                        title={d.description}
                        className="flex w-full cursor-grab items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm text-content hover:bg-surface-hover active:cursor-grabbing"
                      >
                        <Icon size={14} style={{ color: CATEGORY_META[cat].color }} className="shrink-0" />
                        <span className="truncate">{d.label}</span>
                      </button>
                    );
                  })}
              </div>
            ))}
          </div>
        </div>
      )}
    </aside>
  );
};

// ───────────────────────── Canvas ─────────────────────────

const Canvas: React.FC<{ wf: Workflow }> = ({ wf }) => {
  const onNodesChange = useWorkflowStore((s) => s.onNodesChange);
  const onEdgesChange = useWorkflowStore((s) => s.onEdgesChange);
  const connect = useWorkflowStore((s) => s.connect);
  const addStep = useWorkflowStore((s) => s.addStep);
  const snapshot = useWorkflowStore((s) => s.snapshot);
  const theme = useDiagramStore((s) => s.theme);
  const setPanel = useWorkflowUi((s) => s.setPanel);
  const panel = useWorkflowUi((s) => s.panel);
  const { screenToFlowPosition, fitView, getViewport, setCenter, setViewport } = useReactFlow();
  const wrapper = React.useRef<HTMLDivElement>(null);

  // Once per workflow (the canvas is remounted per id): fit it, but keep text readable. Long flows start at the
  // trigger at a comfortable zoom instead of shrinking everything to fit.
  useEffect(() => {
    const t = setTimeout(async () => {
      await fitView({ padding: 0.15, maxZoom: 1 });
      const { zoom } = getViewport();
      const trigger = triggerOf(wf);
      if (zoom < 0.8 && trigger && wrapper.current) {
        const z = 0.85;
        const width = wrapper.current.getBoundingClientRect().width;
        setViewport({ x: width / 2 - (trigger.position.x + NODE_W / 2) * z, y: 72 - trigger.position.y * z, zoom: z });
      }
    }, 30);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fitView]);

  // When a newly selected step is outside the visible area, pan to it without changing zoom.
  const sel = wf.nodes.find((n) => n.selected);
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

  const isValidConnection: IsValidConnection = useCallback((c) => canConnect(wf, c), [wf]);

  return (
    <div ref={wrapper} className="h-full w-full">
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
      onNodeClick={() => setPanel('step')}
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
      <MiniMap pannable zoomable position="bottom-right" style={{ width: 160, height: 110 }} nodeColor={(n) => CATEGORY_META[getNodeDef((n.data as Workflow['nodes'][number]['data']).kind).category].color} />
      {wf.nodes.length === 1 && (
        <div className="pointer-events-none absolute bottom-24 left-1/2 z-10 -translate-x-1/2 rounded-md bg-surface/90 px-3 py-1.5 text-xs text-muted shadow">
          Click <Plus size={11} className="inline" /> under the trigger to add the first step
        </div>
      )}
    </ReactFlow>
    </div>
  );
};

// ───────────────────────── Workspace ─────────────────────────

export const WorkflowWorkspace: React.FC = () => {
  const workflows = useWorkflowStore((s) => s.workflows);
  const wf = useActiveWorkflow();
  const setActive = useWorkflowStore((s) => s.setActive);
  const rename = useWorkflowStore((s) => s.renameWorkflow);
  const setEnabled = useWorkflowStore((s) => s.setEnabled);
  const undo = useWorkflowStore((s) => s.undo);
  const redo = useWorkflowStore((s) => s.redo);
  const tidy = useWorkflowStore((s) => s.tidy);
  const selectNode = useWorkflowStore((s) => s.selectNode);
  const history = useWorkflowStore((s) => (wf ? s.history[wf.id] : undefined));
  const panel = useWorkflowUi((s) => s.panel);
  const setPanel = useWorkflowUi((s) => s.setPanel);
  const entities = useErdEntities();
  const [dialog, setDialog] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [showIssues, setShowIssues] = useState(false);

  // Keep a valid workflow selected.
  useEffect(() => {
    if (!wf && workflows.length) setActive(workflows[0].id);
  }, [wf, workflows, setActive]);

  const issueMap = useMemo(() => validateProject(workflows, entities), [workflows, entities]);
  const issues = useMemo(() => (wf ? issueMap.get(wf.id) || [] : []), [issueMap, wf]);
  const byNode = useMemo(() => {
    const m = new Map<string, Issue[]>();
    issues.forEach((i) => i.nodeId && m.set(i.nodeId, [...(m.get(i.nodeId) || []), i]));
    return m;
  }, [issues]);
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
      } else if (e.key === 'Escape' && panel) {
        setPanel(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [undo, redo, panel, setPanel]);

  const focusNode = (id: string) => {
    selectNode(id);
    setPanel('step');
    setShowIssues(false);
  };

  return (
    <div className="flex h-full min-h-0 w-full" data-testid="workflow-workspace">
      <LeftRail issues={issueMap} onNew={() => setDialog(true)} collapsed={collapsed} setCollapsed={setCollapsed} />

      <div className="relative min-w-0 flex-1 bg-canvas">
        {!wf ? (
          <div className="flex h-full items-center justify-center p-6">
            <div className="max-w-md rounded-xl border border-border bg-surface p-8 text-center shadow-lg">
              <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-lg bg-accent/10 text-accent">
                <WorkflowIcon size={24} />
              </div>
              <h2 className="text-lg font-semibold text-content">Automate your app without code</h2>
              <p className="mt-2 text-sm text-muted">
                Workflows react to API calls, schedules, webhooks or record changes, and then look up data, branch, update records, call APIs and send emails. They are generated as Spring
                Boot code with your project.
              </p>
              <button onClick={() => setDialog(true)} className="btn btn-accent mt-5">
                <Plus size={16} /> Create a workflow
              </button>
            </div>
          </div>
        ) : (
          <IssuesContext.Provider value={byNode}>
            <ReactFlowProvider key={wf.id}>
              <Canvas wf={wf} />
              {/* Floating toolbar */}
              <div className="pointer-events-none absolute inset-x-3 top-3 z-10 flex items-start justify-between gap-3">
                <div className="pointer-events-auto flex min-w-0 items-center gap-1 rounded-lg border border-border bg-surface/95 p-1 shadow-lg backdrop-blur">
                  <input
                    aria-label="Workflow name"
                    value={wf.name}
                    onChange={(e) => rename(wf.id, e.target.value)}
                    className="w-44 min-w-0 rounded-md border border-transparent bg-transparent px-2 py-1 text-sm font-semibold text-content outline-none hover:border-border focus:border-border-focus lg:w-56"
                  />
                  <label className="flex cursor-pointer items-center gap-1.5 px-1.5 text-xs text-muted" title="Disabled workflows are not generated">
                    <input type="checkbox" checked={wf.enabled} onChange={(e) => setEnabled(wf.id, e.target.checked)} className="h-3.5 w-3.5 accent-[var(--c-accent)]" />
                    Enabled
                  </label>
                  <div className="mx-1 h-5 w-px bg-border" />
                  <div className="relative">
                    <button
                      data-testid="wf-status"
                      onClick={() => setShowIssues(!showIssues)}
                      aria-expanded={showIssues}
                      className={`flex h-8 items-center gap-1.5 rounded-md px-2 text-xs font-medium ${errors ? 'text-danger hover:bg-danger/10' : issues.length ? 'text-warning hover:bg-warning/10' : 'text-success'}`}
                    >
                      {issues.length ? <AlertTriangle size={14} /> : <CheckCircle2 size={14} />}
                      {issues.length ? `${issues.length} problem${issues.length > 1 ? 's' : ''}` : 'Ready'}
                    </button>
                    {showIssues && issues.length > 0 && (
                      <ul className="absolute left-0 top-10 w-80 space-y-0.5 rounded-lg border border-border bg-surface p-1.5 shadow-xl" aria-label="Problems">
                        {issues.map((i, k) => {
                          const n = wf.nodes.find((x) => x.id === i.nodeId);
                          return (
                            <li key={k}>
                              <button onClick={() => (i.nodeId ? focusNode(i.nodeId) : setShowIssues(false))} className="w-full rounded-md px-2 py-1.5 text-left hover:bg-surface-hover">
                                <div className={`text-xs ${i.level === 'error' ? 'text-danger' : 'text-warning'}`}>{i.message}</div>
                                {n && <div className="text-[0.7rem] text-muted">{n.data.title}</div>}
                              </button>
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </div>
                  <div className="mx-1 h-5 w-px bg-border" />
                  <Tool onClick={undo} label="Undo (Ctrl+Z)" disabled={!history?.past.length}>
                    <Undo2 size={15} />
                  </Tool>
                  <Tool onClick={redo} label="Redo (Ctrl+Shift+Z)" disabled={!history?.future.length}>
                    <Redo2 size={15} />
                  </Tool>
                  <Tool onClick={tidy} label="Tidy up layout" text="Tidy">
                    <LayoutGrid size={15} />
                  </Tool>
                </div>
                <div className="pointer-events-auto flex items-center gap-1 rounded-lg border border-border bg-surface/95 p-1 shadow-lg backdrop-blur">
                  <Tool onClick={() => setPanel(panel === 'stateMachines' ? null : 'stateMachines')} label="State machines" text="States" active={panel === 'stateMachines'}>
                    <GitCommit size={15} />
                  </Tool>
                  <Tool onClick={() => setPanel(panel === 'backgroundJob' ? null : 'backgroundJob')} label="Background jobs" text="Jobs" active={panel === 'backgroundJob'}>
                    <Clock size={15} />
                  </Tool>
                  <div className="mx-1 h-5 w-px bg-border" />
                  <Tool onClick={() => setPanel(panel === 'test' ? null : 'test')} label="Test run" text="Test" active={panel === 'test'}>
                    <FlaskConical size={15} />
                  </Tool>
                  <Tool onClick={() => setPanel(panel === 'code' ? null : 'code')} label="Generated code" text="Code" active={panel === 'code'}>
                    <FileCode2 size={15} />
                  </Tool>
                </div>
              </div>
            </ReactFlowProvider>
          </IssuesContext.Provider>
        )}
      </div>

      {wf && panelOpen && (
        <aside
          className={`shrink-0 border-l border-border bg-surface ${panel === 'code' ? 'w-[min(560px,45vw)]' : 'w-[380px]'}`}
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
            <StepInspector key={selected.id} node={selected} issues={byNode.get(selected.id) || []} entities={entities} onClose={() => setPanel(null)} />
          )}
          {panel === 'test' && <TestPanel key={wf.id} wf={wf} entities={entities} issues={issues} onClose={() => setPanel(null)} onSelect={(id) => selectNode(id)} />}
          {panel === 'code' && <CodePanel workflows={workflows} active={wf} entities={entities} onClose={() => setPanel(null)} />}
          {panel === 'stateMachines' && <StateMachinePanel wf={wf} entities={entities} issues={issues} onClose={() => setPanel(null)} />}
          {panel === 'backgroundJob' && <BackgroundJobPanel wf={wf} onClose={() => setPanel(null)} />}
        </aside>
      )}

      <StepPicker />
      {dialog && <NewWorkflowDialog open onClose={() => setDialog(false)} />}
    </div>
  );
};
