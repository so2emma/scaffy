import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Check,
  CheckCircle2,
  GitCommit,
  Grid3X3,
  Network,
  Plus,
  Trash2,
  X,
} from 'lucide-react';
import type { StateMachine, Workflow } from '../../workflow/model';
import { outgoing, triggerOf, type ErdEntity, type Issue } from '../../workflow/graph';
import { getNodeDef } from '../../workflow/nodeDefs';
import useWorkflowStore, { collectStateMachines, type AddStepTarget } from '../../store/useWorkflowStore';
import { useWorkflowUi } from './shared';

interface StateMachinePanelProps {
  wf: Workflow;
  entities: ErdEntity[];
  issues: Issue[];
  onClose: () => void;
}

function defaultAppendTarget(wf: Workflow): AddStepTarget {
  let cur = triggerOf(wf);
  const seen = new Set<string>();
  while (cur && !seen.has(cur.id)) {
    seen.add(cur.id);
    const freeOut = getNodeDef(cur.data.kind).outputs.find((o) => outgoing(wf.edges, cur!.id, o.id).length === 0);
    if (freeOut) return { after: { nodeId: cur.id, handle: freeOut.id } };
    const next = wf.edges.find((e) => e.source === cur!.id);
    cur = next ? wf.nodes.find((n) => n.id === next.target) : undefined;
  }
  return { position: { x: 0, y: (wf.nodes.reduce((m, n) => Math.max(m, n.position.y), 0) || 0) + 160 } };
}

function nextDefaultTransition(sm: StateMachine): { from: string; to: string } {
  const states = sm.states;
  if (states.length === 0) return { from: '', to: '' };
  if (states.length === 1) return { from: states[0], to: states[0] };
  const existing = new Set(sm.transitions.map((t) => `${t.from}->${t.to}`));

  for (let i = 0; i < states.length - 1; i++) {
    const key = `${states[i]}->${states[i + 1]}`;
    if (!existing.has(key)) return { from: states[i], to: states[i + 1] };
  }
  for (const from of states) {
    for (const to of states) {
      if (from !== to && !existing.has(`${from}->${to}`)) {
        return { from, to };
      }
    }
  }
  return { from: states[0], to: states[1] ?? states[0] };
}

function computeReachable(sm: StateMachine): Set<string> {
  const reachable = new Set<string>();
  if (!sm.initialState) return reachable;
  const adj = new Map<string, string[]>();
  for (const t of sm.transitions) {
    const list = adj.get(t.from) ?? [];
    list.push(t.to);
    adj.set(t.from, list);
  }
  const queue = [sm.initialState];
  while (queue.length > 0) {
    const cur = queue.shift()!;
    if (reachable.has(cur)) continue;
    reachable.add(cur);
    const nexts = adj.get(cur);
    if (nexts) queue.push(...nexts);
  }
  return reachable;
}

/** Compact SVG directed state graph visualizing states and allowed transitions. */
const StateMachineGraph: React.FC<{ sm: StateMachine; reachableStates: Set<string> }> = ({
  sm,
  reachableStates,
}) => {
  const states = sm.states;
  if (states.length === 0) return null;

  const cols = Math.min(3, Math.max(1, states.length));
  const nodeW = 92;
  const nodeH = 28;
  const gapX = 28;
  const gapY = 44;
  const padX = 14;
  const padY = 18;
  const rows = Math.ceil(states.length / cols);
  const svgW = padX * 2 + cols * nodeW + Math.max(0, cols - 1) * gapX;
  const svgH = padY * 2 + rows * nodeH + Math.max(0, rows - 1) * gapY + 12;

  const pos = new Map<string, { x: number; y: number; cx: number; cy: number }>();
  states.forEach((s, i) => {
    const col = i % cols;
    const row = Math.floor(i / cols);
    const x = padX + col * (nodeW + gapX);
    const y = padY + row * (nodeH + gapY);
    pos.set(s, { x, y, cx: x + nodeW / 2, cy: y + nodeH / 2 });
  });

  const markerId = `sm-arrow-${sm.id.replace(/[^a-zA-Z0-9_-]/g, '')}`;

  return (
    <div className="scroll-thin overflow-x-auto rounded border border-border/70 bg-surface p-1.5">
      <svg
        width={svgW}
        height={svgH}
        viewBox={`0 0 ${svgW} ${svgH}`}
        role="img"
        aria-label={`${sm.name || 'State machine'} transition graph`}
        className="mx-auto block max-w-full"
      >
        <defs>
          <marker
            id={markerId}
            viewBox="0 0 10 10"
            refX="8"
            refY="5"
            markerWidth="5"
            markerHeight="5"
            orient="auto-start-reverse"
          >
            <path d="M 0 1 L 10 5 L 0 9 z" fill="var(--c-accent)" />
          </marker>
        </defs>

        {sm.transitions.map((t, idx) => {
          const from = pos.get(t.from);
          const to = pos.get(t.to);
          if (!from || !to) return null;
          if (t.from === t.to) {
            const lx = from.cx;
            const ly = from.y;
            return (
              <path
                key={`${t.from}-${t.to}-${idx}`}
                d={`M ${lx - 10} ${ly} C ${lx - 18} ${ly - 20}, ${lx + 18} ${ly - 20}, ${lx + 10} ${ly}`}
                fill="none"
                stroke="var(--c-warning)"
                strokeWidth={1.5}
                markerEnd={`url(#${markerId})`}
              />
            );
          }
          const dx = to.cx - from.cx;
          const dy = to.cy - from.cy;
          const dist = Math.hypot(dx, dy) || 1;
          const ux = dx / dist;
          const uy = dy / dist;
          const startX = from.cx + ux * (nodeW / 2 - 4);
          const startY = from.cy + uy * (nodeH / 2);
          const endX = to.cx - ux * (nodeW / 2 + 2);
          const endY = to.cy - uy * (nodeH / 2);
          const curve = dy === 0 && Math.abs(dx) > nodeW + gapX + 10 ? -24 : 12;
          const midX = (startX + endX) / 2 - uy * curve;
          const midY = (startY + endY) / 2 + ux * curve;
          return (
            <path
              key={`${t.from}-${t.to}-${idx}`}
              d={`M ${startX} ${startY} Q ${midX} ${midY} ${endX} ${endY}`}
              fill="none"
              stroke="var(--c-accent)"
              strokeWidth={1.5}
              opacity={0.85}
              markerEnd={`url(#${markerId})`}
            />
          );
        })}

        {states.map((s) => {
          const p = pos.get(s)!;
          const isInit = sm.initialState === s;
          const isUnreachable = Boolean(sm.initialState) && !reachableStates.has(s);
          const stroke = isInit
            ? 'var(--c-accent)'
            : isUnreachable
              ? 'var(--c-warning)'
              : 'var(--c-border-strong)';
          const fill = isInit ? 'color-mix(in srgb, var(--c-accent) 14%, var(--c-surface))' : 'var(--c-surface-2)';
          const label = s.length > 11 ? `${s.slice(0, 10)}…` : s;
          return (
            <g key={s}>
              <rect x={p.x} y={p.y} width={nodeW} height={nodeH} rx={6} fill={fill} stroke={stroke} strokeWidth={1.5} />
              <text
                x={p.cx}
                y={p.cy + 3.5}
                textAnchor="middle"
                fontSize={9.5}
                fontFamily="var(--f-mono)"
                fontWeight={isInit ? 600 : 500}
                fill={isInit ? 'var(--c-accent)' : 'var(--c-content)'}
              >
                {label}
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
};

export const StateMachinePanel: React.FC<StateMachinePanelProps> = ({ wf, entities, issues, onClose }) => {
  const workflows = useWorkflowStore((s) => s.workflows);
  const projectStateMachines = useWorkflowStore((s) => s.stateMachines);
  const addStateMachine = useWorkflowStore((s) => s.addStateMachine);
  const updateStateMachine = useWorkflowStore((s) => s.updateStateMachine);
  const deleteStateMachine = useWorkflowStore((s) => s.deleteStateMachine);

  const allStateMachines = useMemo(
    () => collectStateMachines(workflows, projectStateMachines),
    [workflows, projectStateMachines],
  );
  const [expanded, setExpanded] = useState<string | null>(allStateMachines[0]?.id ?? null);

  const handleAdd = () => {
    const id = addStateMachine(wf.id, {
      name: 'New State Machine',
      entity: '',
      field: '',
      states: [],
      transitions: [],
    });
    setExpanded(id);
  };

  const handleDeleteConfirmed = (smId: string) => {
    deleteStateMachine(wf.id, smId);
    if (expanded === smId) setExpanded(null);
  };

  const smIssues = issues.filter((i) => i.nodeId === null);

  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center gap-3 border-b border-border px-4 py-3">
        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-indigo-500/15 text-indigo-500">
          <GitCommit size={16} aria-hidden="true" />
        </span>
        <div className="min-w-0 flex-1">
          <h2 className="text-sm font-semibold text-content">State Machines</h2>
          <p className="text-xs text-muted">Shared entity lifecycle definitions reusable across workflows</p>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close panel"
          className="rounded p-1 text-subtle hover:bg-surface-hover hover:text-content"
        >
          <X size={16} aria-hidden="true" />
        </button>
      </div>

      <div className="scroll-thin flex-1 space-y-3 overflow-y-auto px-4 py-4">
        {smIssues.length > 0 && (
          <ul className="space-y-1 rounded-md border border-danger/30 bg-danger/5 p-2.5" aria-label="State machine problems">
            {smIssues.map((i, k) => (
              <li key={k} className={`flex gap-1.5 text-xs ${i.level === 'error' ? 'text-danger' : 'text-warning'}`}>
                <AlertTriangle size={12} className="mt-0.5 shrink-0" aria-hidden="true" />
                {i.message}
              </li>
            ))}
          </ul>
        )}

        {allStateMachines.length === 0 && (
          <div className="rounded-md border border-border bg-surface-2/50 p-4 text-center">
            <p className="text-sm text-muted">
              No state machines yet. Define valid transitions on any Enum field and reuse them across workflows.
            </p>
          </div>
        )}

        {allStateMachines.map((sm) => (
          <StateMachineEditor
            key={sm.id}
            sm={sm}
            wf={wf}
            allWorkflows={workflows}
            entities={entities}
            expanded={expanded === sm.id}
            onToggle={() => setExpanded(expanded === sm.id ? null : sm.id)}
            onUpdate={(patch) => updateStateMachine(wf.id, sm.id, patch)}
            onDelete={() => handleDeleteConfirmed(sm.id)}
          />
        ))}
      </div>

      <div className="border-t border-border px-4 py-3">
        <button type="button" onClick={handleAdd} className="btn btn-accent btn-sm w-full">
          <Plus size={14} aria-hidden="true" />
          Add State Machine
        </button>
      </div>
    </div>
  );
};

interface StateMachineEditorProps {
  sm: StateMachine;
  wf: Workflow;
  allWorkflows: Workflow[];
  entities: ErdEntity[];
  expanded: boolean;
  onToggle: () => void;
  onUpdate: (patch: Partial<StateMachine>) => void;
  onDelete: () => void;
}

const StateMachineEditor: React.FC<StateMachineEditorProps> = ({
  sm,
  wf,
  allWorkflows,
  entities,
  expanded,
  onToggle,
  onUpdate,
  onDelete,
}) => {
  const addStep = useWorkflowStore((s) => s.addStep);
  const selectNode = useWorkflowStore((s) => s.selectNode);
  const setPanel = useWorkflowUi((s) => s.setPanel);
  const [previewMode, setPreviewMode] = useState<'matrix' | 'graph'>('matrix');
  const [confirmingDelete, setConfirmingDelete] = useState(false);

  const entity = entities.find((e) => e.name === sm.entity);

  const enforcingNodes = useMemo(
    () => wf.nodes.filter((n) => n.data.kind === 'state.transition' && n.data.config.stateMachineId === sm.id),
    [wf.nodes, sm.id],
  );

  const enforcingWorkflowCount = useMemo(
    () =>
      allWorkflows.filter((w) =>
        w.nodes.some((n) => n.data.kind === 'state.transition' && n.data.config.stateMachineId === sm.id),
      ).length,
    [allWorkflows, sm.id],
  );

  const reachableStates = useMemo(() => computeReachable(sm), [sm]);
  const transitionSet = useMemo(() => new Set(sm.transitions.map((t) => `${t.from}->${t.to}`)), [sm.transitions]);

  const handleEntityChange = (entityName: string) => {
    onUpdate({ entity: entityName, field: '', states: [], initialState: undefined, transitions: [] });
  };

  const handleFieldChange = (fieldName: string) => {
    const newField = entities.find((e) => e.name === sm.entity)?.attributes.find((a) => a.name === fieldName);
    const newStates = newField?.type === 'Enum' && newField.enumValues ? newField.enumValues : [];
    onUpdate({ field: fieldName, states: newStates, initialState: newStates[0], transitions: [] });
  };

  const toggleMatrixCell = (from: string, to: string) => {
    if (from === to) return;
    const key = `${from}->${to}`;
    if (transitionSet.has(key)) {
      onUpdate({ transitions: sm.transitions.filter((t) => !(t.from === from && t.to === to)) });
    } else {
      onUpdate({ transitions: [...sm.transitions, { from, to }] });
    }
  };

  const handleTransitionAdd = () => {
    onUpdate({ transitions: [...sm.transitions, nextDefaultTransition(sm)] });
  };

  const handleTransitionUpdate = (index: number, patch: Partial<StateMachine['transitions'][number]>) => {
    const transitions = [...sm.transitions];
    transitions[index] = { ...transitions[index], ...patch };
    onUpdate({ transitions });
  };

  const handleTransitionDelete = (index: number) => {
    onUpdate({ transitions: sm.transitions.filter((_, i) => i !== index) });
  };

  const handleAddTransitionStep = () => {
    const defaultTo = sm.transitions[0]?.to ?? sm.states[1] ?? sm.states[0] ?? '';
    const id = addStep('state.transition', defaultAppendTarget(wf), {
      stateMachineId: sm.id,
      target: '{{record}}',
      toState: defaultTo,
    });
    if (id) setPanel('step');
  };

  return (
    <div className="rounded-md border border-border bg-surface">
      <div
        onClick={onToggle}
        className="flex w-full cursor-pointer items-center justify-between gap-2 px-3 py-2.5 text-left hover:bg-surface-hover"
        role="button"
        tabIndex={0}
        aria-expanded={expanded}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            onToggle();
          }
        }}
      >
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <span className="truncate text-sm font-medium text-content">{sm.name || 'Unnamed'}</span>
            {enforcingNodes.length > 0 ? (
              <span className="inline-flex shrink-0 items-center gap-0.5 rounded bg-success/12 px-1.5 py-0.5 text-[0.62rem] font-medium text-success">
                <CheckCircle2 size={10} aria-hidden="true" />
                {enforcingNodes.length} step{enforcingNodes.length > 1 ? 's' : ''}
              </span>
            ) : enforcingWorkflowCount > 0 ? (
              <span className="shrink-0 rounded bg-accent/12 px-1.5 py-0.5 text-[0.62rem] font-medium text-accent">
                {enforcingWorkflowCount} workflow{enforcingWorkflowCount > 1 ? 's' : ''}
              </span>
            ) : (
              <span className="shrink-0 rounded bg-surface-3 px-1.5 py-0.5 text-[0.62rem] text-muted">
                Unenforced
              </span>
            )}
          </div>
          <div className="truncate font-mono text-[0.7rem] text-muted">
            {sm.entity && sm.field ? `${sm.entity}.${sm.field}` : 'Not configured'}
          </div>
        </div>

        {/* Inline non-blocking delete confirmation (replaces window.confirm) */}
        <div className="flex shrink-0 items-center gap-1" onClick={(e) => e.stopPropagation()}>
          {confirmingDelete ? (
            <>
              <button
                type="button"
                onClick={onDelete}
                className="rounded bg-danger px-2 py-0.5 text-[0.65rem] font-semibold text-white hover:bg-danger-hover"
              >
                Delete
              </button>
              <button
                type="button"
                onClick={() => setConfirmingDelete(false)}
                className="rounded border border-border bg-surface px-1.5 py-0.5 text-[0.65rem] font-medium text-muted hover:text-content"
              >
                Cancel
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={() => setConfirmingDelete(true)}
              className="rounded p-1 text-subtle hover:bg-danger/10 hover:text-danger"
              title="Delete state machine"
              aria-label={`Delete ${sm.name}`}
            >
              <Trash2 size={13} aria-hidden="true" />
            </button>
          )}
        </div>
      </div>

      {expanded && (
        <div className="space-y-3 border-t border-border p-3">
          {/* Enforcement status bar */}
          <div className="flex items-center justify-between gap-2 rounded-md border border-border bg-surface-2/60 px-2.5 py-2 text-xs">
            {enforcingNodes.length > 0 ? (
              <>
                <span className="flex items-center gap-1.5 font-medium text-success">
                  <CheckCircle2 size={13} aria-hidden="true" />
                  Enforced by {enforcingNodes.length} transition step{enforcingNodes.length > 1 ? 's' : ''}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    selectNode(enforcingNodes[0].id);
                    setPanel('step');
                  }}
                  className="text-[0.7rem] font-medium text-accent hover:underline"
                >
                  Inspect step
                </button>
              </>
            ) : (
              <>
                <span className="text-muted">Not enforced by any step yet</span>
                <button
                  type="button"
                  onClick={handleAddTransitionStep}
                  disabled={!sm.entity || !sm.field}
                  className="btn btn-secondary btn-sm !px-2 !py-0.5 !text-[0.68rem]"
                >
                  <Plus size={11} aria-hidden="true" />
                  Add step
                </button>
              </>
            )}
          </div>

          <div>
            <label className="field-label mb-1.5 block" htmlFor={`sm-name-${sm.id}`}>
              Name
            </label>
            <input
              id={`sm-name-${sm.id}`}
              className="input"
              value={sm.name}
              onChange={(e) => onUpdate({ name: e.target.value })}
              placeholder="Order Status"
            />
          </div>

          <div>
            <label className="field-label mb-1.5 block" htmlFor={`sm-entity-${sm.id}`}>
              Entity <span className="text-danger">*</span>
            </label>
            <select
              id={`sm-entity-${sm.id}`}
              className="select"
              value={sm.entity}
              onChange={(e) => handleEntityChange(e.target.value)}
            >
              <option value="">Select an entity…</option>
              {sm.entity && !entity && <option value={sm.entity}>{sm.entity} (missing)</option>}
              {entities.map((e) => (
                <option key={e.name} value={e.name}>
                  {e.name}
                </option>
              ))}
            </select>
            {entities.length === 0 && (
              <p className="mt-1 text-xs text-warning">Your ERD has no entities yet. Add them in the ERD Designer tab.</p>
            )}
          </div>

          <div>
            <label className="field-label mb-1.5 block" htmlFor={`sm-field-${sm.id}`}>
              Status Field (Enum) <span className="text-danger">*</span>
            </label>
            <select
              id={`sm-field-${sm.id}`}
              className="select"
              value={sm.field}
              onChange={(e) => handleFieldChange(e.target.value)}
              disabled={!entity}
            >
              <option value="">{entity ? 'Select a field…' : 'Select an entity first'}</option>
              {entity?.attributes
                .filter((a) => a.type === 'Enum')
                .map((a) => (
                  <option key={a.name} value={a.name}>
                    {a.name}
                  </option>
                ))}
            </select>
            {entity && !entity.attributes.some((a) => a.type === 'Enum') && (
              <p className="mt-1 text-xs text-warning">
                {entity.name} has no Enum fields. Add one in the ERD Designer.
              </p>
            )}
          </div>

          {sm.states.length > 0 && (
            <>
              <div>
                <label className="field-label mb-1.5 block" htmlFor={`sm-initial-${sm.id}`}>
                  Initial State
                </label>
                <select
                  id={`sm-initial-${sm.id}`}
                  className="select"
                  value={sm.initialState ?? ''}
                  onChange={(e) => onUpdate({ initialState: e.target.value || undefined })}
                >
                  <option value="">None (must be set manually)</option>
                  {sm.states.map((state) => (
                    <option key={state} value={state}>
                      {state}
                    </option>
                  ))}
                </select>
              </div>

              {/* Interactive Transition Matrix / Visual Graph preview */}
              <div
                data-testid="sm-visual-preview"
                className="space-y-2 rounded-md border border-border bg-surface-2/60 p-2.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[0.65rem] font-semibold uppercase tracking-wider text-subtle">
                    State flow ({sm.states.length} · {sm.transitions.length})
                  </span>
                  <div
                    role="group"
                    aria-label="State machine preview view"
                    className="flex overflow-hidden rounded border border-border bg-surface text-[0.62rem] font-medium"
                  >
                    <button
                      type="button"
                      aria-pressed={previewMode === 'matrix'}
                      onClick={() => setPreviewMode('matrix')}
                      className={`flex items-center gap-1 px-1.5 py-0.5 ${
                        previewMode === 'matrix' ? 'bg-accent/15 text-accent' : 'text-muted hover:text-content'
                      }`}
                    >
                      <Grid3X3 size={10} aria-hidden="true" />
                      Matrix
                    </button>
                    <button
                      type="button"
                      aria-pressed={previewMode === 'graph'}
                      onClick={() => setPreviewMode('graph')}
                      className={`flex items-center gap-1 border-l border-border px-1.5 py-0.5 ${
                        previewMode === 'graph' ? 'bg-accent/15 text-accent' : 'text-muted hover:text-content'
                      }`}
                    >
                      <Network size={10} aria-hidden="true" />
                      Graph
                    </button>
                  </div>
                </div>

                {/* State pills showing initial & reachability */}
                <div className="flex flex-wrap gap-1">
                  {sm.states.map((state) => {
                    const isInit = sm.initialState === state;
                    const isUnreachable = Boolean(sm.initialState) && !reachableStates.has(state);
                    return (
                      <span
                        key={state}
                        title={
                          isInit
                            ? 'Initial state'
                            : isUnreachable
                              ? 'Unreachable from initial state'
                              : 'Reachable state'
                        }
                        className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-mono text-[0.64rem] font-medium ${
                          isInit
                            ? 'border-accent bg-accent/15 text-accent'
                            : isUnreachable
                              ? 'border-warning/50 bg-warning/10 text-warning'
                              : 'border-border bg-surface text-content'
                        }`}
                      >
                        {isInit && <span className="h-1.5 w-1.5 rounded-full bg-accent" aria-hidden="true" />}
                        {isUnreachable && <AlertTriangle size={9} aria-hidden="true" />}
                        <span>{state}</span>
                      </span>
                    );
                  })}
                </div>

                {previewMode === 'matrix' ? (
                  <div className="scroll-thin overflow-x-auto">
                    <table className="w-full border-collapse text-center font-mono text-[0.62rem]">
                      <thead>
                        <tr>
                          <th className="p-1 text-left font-sans text-[0.58rem] font-medium uppercase text-subtle">
                            From \ To
                          </th>
                          {sm.states.map((to) => (
                            <th key={to} className="max-w-[64px] truncate p-1 font-medium text-muted" title={to}>
                              {to.slice(0, 6)}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {sm.states.map((from) => (
                          <tr key={from} className="border-t border-border/60">
                            <th
                              scope="row"
                              className="max-w-[72px] truncate py-1 pr-1.5 text-left font-medium text-content"
                              title={from}
                            >
                              {from}
                            </th>
                            {sm.states.map((to) => {
                              const isSelf = from === to;
                              const active = transitionSet.has(`${from}->${to}`);
                              return (
                                <td key={to} className="p-0.5">
                                  <button
                                    type="button"
                                    disabled={isSelf}
                                    aria-pressed={active}
                                    aria-label={`Toggle transition ${from} to ${to}`}
                                    title={isSelf ? 'Same state' : `${from} → ${to}`}
                                    onClick={() => toggleMatrixCell(from, to)}
                                    className={`mx-auto flex h-5 w-5 items-center justify-center rounded border transition-colors ${
                                      isSelf
                                        ? 'cursor-default border-transparent bg-surface-3/40 text-subtle/50'
                                        : active
                                          ? 'border-accent bg-accent text-primary-fg'
                                          : 'border-border bg-surface text-subtle hover:border-accent/60'
                                    }`}
                                  >
                                    {isSelf ? '·' : active ? <Check size={10} aria-hidden="true" /> : ''}
                                  </button>
                                </td>
                              );
                            })}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <StateMachineGraph sm={sm} reachableStates={reachableStates} />
                )}

                {sm.transitions.length > 0 && (
                  <div className="space-y-1 border-t border-border/70 pt-1.5">
                    {sm.transitions.map((t, i) => (
                      <div key={i} className="flex items-center gap-1.5 font-mono text-[0.65rem] text-muted">
                        <span className="rounded bg-surface px-1.5 py-0.5 text-content">{t.from}</span>
                        <ArrowRight size={10} className="shrink-0 text-accent" aria-hidden="true" />
                        <span className="rounded bg-surface px-1.5 py-0.5 text-content">{t.to}</span>
                        {t.from === t.to && <span className="text-[0.6rem] text-warning">(self-loop)</span>}
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div>
                <label className="field-label mb-1.5 block">Allowed Transitions</label>
                <div className="space-y-2">
                  {sm.transitions.map((t, i) => (
                    <div key={i} className="flex gap-1.5 rounded-md border border-border bg-surface-2/50 p-2">
                      <select
                        aria-label="From state"
                        className="select !py-1.5 !text-xs"
                        value={t.from}
                        onChange={(e) => handleTransitionUpdate(i, { from: e.target.value })}
                      >
                        {sm.states.map((state) => (
                          <option key={state} value={state}>
                            {state}
                          </option>
                        ))}
                      </select>
                      <span className="flex items-center px-1 text-xs text-subtle">→</span>
                      <select
                        aria-label="To state"
                        className="select !py-1.5 !text-xs"
                        value={t.to}
                        onChange={(e) => handleTransitionUpdate(i, { to: e.target.value })}
                      >
                        {sm.states.map((state) => (
                          <option key={state} value={state}>
                            {state}
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        onClick={() => handleTransitionDelete(i)}
                        className="shrink-0 rounded p-1.5 text-subtle hover:bg-danger/10 hover:text-danger"
                        aria-label="Remove transition"
                        title="Remove transition"
                      >
                        <Trash2 size={13} aria-hidden="true" />
                      </button>
                    </div>
                  ))}
                  {sm.transitions.length === 0 && (
                    <p className="text-xs text-muted">Click any cell in the matrix above or add a transition below.</p>
                  )}
                  <button
                    type="button"
                    onClick={handleTransitionAdd}
                    disabled={sm.states.length === 0}
                    className="btn btn-ghost btn-sm !px-1.5 text-accent"
                  >
                    <Plus size={13} aria-hidden="true" />
                    Add Transition
                  </button>
                </div>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
};
