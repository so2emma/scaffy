import React, { createContext, memo, useContext } from 'react';
import { BaseEdge, EdgeLabelRenderer, getSmoothStepPath, Handle, Position, type EdgeProps, type NodeProps } from '@xyflow/react';
import { AlertTriangle, CheckCircle2, Plus, XCircle } from 'lucide-react';
import type { WFNode } from '../../workflow/model';
import { CATEGORY_META, getNodeDef, isTrigger } from '../../workflow/nodeDefs';
import { NODE_H, NODE_W, type Issue } from '../../workflow/graph';
import useWorkflowStore, { useActiveWorkflow } from '../../store/useWorkflowStore';
import { ICONS, useWorkflowUi } from './shared';

export const IssuesContext = createContext<Map<string, Issue[]>>(new Map());

const BRANCH_LABELS: Record<string, string> = {
  true: 'Yes',
  false: 'No',
  each: 'Each item',
  done: 'After all',
  ok: 'Success',
  failed: 'Failed',
};

const BRANCH_PILL_STYLES: Record<string, string> = {
  true: 'border-success/50 bg-surface text-success',
  ok: 'border-success/50 bg-surface text-success',
  false: 'border-border-strong bg-surface text-muted',
  failed: 'border-danger/50 bg-surface text-danger',
  each: 'border-accent/50 bg-surface text-accent',
  done: 'border-border-strong bg-surface text-muted',
};

const BRANCH_EDGE_STROKE: Record<string, string> = {
  true: 'color-mix(in srgb, var(--c-success) 60%, var(--c-border-strong))',
  ok: 'color-mix(in srgb, var(--c-success) 60%, var(--c-border-strong))',
  failed: 'color-mix(in srgb, var(--c-danger) 55%, var(--c-border-strong))',
  each: 'color-mix(in srgb, var(--c-accent) 60%, var(--c-border-strong))',
};

export const WorkflowNodeCard = memo(function WorkflowNodeCard({ id, data, selected }: NodeProps) {
  const d = data as WFNode['data'];
  const def = getNodeDef(d.kind);
  const color = CATEGORY_META[def.category].color;
  const Icon = ICONS[def.icon];
  const issues = useContext(IssuesContext).get(id) || [];
  const errors = issues.filter((i) => i.level === 'error');
  const highlight = useWorkflowStore((s) => s.highlight);
  const services = useWorkflowStore((s) => s.services);
  const allWorkflows = useWorkflowStore((s) => s.workflows);
  const wf = useActiveWorkflow();
  const openPicker = useWorkflowUi((s) => s.openPicker);
  const connectedHandles = new Set(wf?.edges.filter((e) => e.source === id).map((e) => e.sourceHandle));
  const visited = highlight?.visited.includes(id);
  const failed = highlight?.failedNodeId === id;
  const trigger = isTrigger(d.kind);

  // Enrich card summary for service-native entry.method & service.call nodes
  let cardSummary = def.summary(d.config);
  let entryBadge: string | null = null;
  if (d.kind === 'entry.method' && wf) {
    const exp = wf.exposure;
    if (exp?.kind === 'rest') entryBadge = exp.httpMethod ?? 'POST';
    else if (exp?.kind === 'internal') entryBadge = 'INTERNAL';
    else if (exp?.kind === 'schedule') entryBadge = 'CRON';
    else if (exp?.kind === 'webhook') entryBadge = 'WEBHOOK';
    else if (exp?.kind === 'entityEvent') entryBadge = 'EVENT';
    const paramSig = (wf.params ?? []).map((p) => `${p.type} ${p.name}`).join(', ');
    cardSummary = `${wf.methodName ?? wf.name}(${paramSig}) → ${wf.returnType ?? 'void'}`;
  } else if (d.kind === 'service.call' && d.config.targetServiceId) {
    const tgtSvc = services.find((s) => s.id === d.config.targetServiceId);
    const tgtOp = allWorkflows.find((w) => w.id === d.config.targetOperationId);
    if (tgtSvc && tgtOp) {
      const argList = (d.config.callArgs ?? []).map((a) => a.value || a.name).join(', ');
      cardSummary = `${tgtSvc.name}.${tgtOp.methodName ?? tgtOp.name}(${argList})${d.config.output ? ` → ${d.config.output}` : ''}`;
    }
  }

  const ring = failed
    ? 'border-danger ring-2 ring-danger/40'
    : selected
      ? 'border-accent ring-2 ring-accent/30'
      : visited
        ? 'border-success ring-2 ring-success/30'
        : errors.length
          ? 'border-danger/60'
          : 'border-border hover:border-border-strong';

  return (
    <div
      data-testid="wf-node"
      data-kind={d.kind}
      aria-label={`${d.title} step`}
      className={`relative rounded-lg border bg-surface shadow-sm transition-shadow hover:shadow-md ${ring} ${highlight && !visited ? 'opacity-50' : ''}`}
      style={{ width: NODE_W, height: NODE_H }}
    >
      {!trigger && <Handle type="target" position={Position.Top} id="in" />}
      <div className="absolute inset-y-0 left-0 w-1 rounded-l-lg" style={{ background: color }} />
      <div className="flex h-full gap-3 py-2.5 pl-4 pr-3">
        <span
          className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-md"
          style={{ background: `${color}1f`, color }}
        >
          <Icon size={16} aria-hidden="true" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <span className="text-[0.62rem] font-semibold uppercase tracking-wider" style={{ color }}>
              {d.kind === 'entry.method' ? 'Service Entry' : trigger ? 'Trigger' : def.label}
            </span>
            {entryBadge && (
              <span className="rounded bg-accent/15 px-1 py-0.5 font-mono text-[0.58rem] font-bold text-accent">
                {entryBadge}
              </span>
            )}
            {visited && !failed && <CheckCircle2 size={12} className="text-success" aria-label="Ran" />}
            {failed && <XCircle size={12} className="text-danger" aria-label="Failed" />}
          </div>
          <div className="truncate text-sm font-semibold text-content">{d.title}</div>
          <div className="line-clamp-2 text-xs leading-snug text-muted">{cardSummary}</div>
        </div>
        {issues.length > 0 && (
          <span
            title={issues.map((i) => i.message).join('\n')}
            className={`flex h-5 min-w-5 shrink-0 items-center justify-center gap-0.5 rounded-full px-1 text-[0.65rem] font-bold text-white ${errors.length ? 'bg-danger' : 'bg-warning'}`}
          >
            <AlertTriangle size={10} aria-hidden="true" />
            {issues.length}
          </span>
        )}
      </div>

      {def.outputs.map((o, i) => {
        const left = `${((i + 1) * 100) / (def.outputs.length + 1)}%`;
        const multi = def.outputs.length > 1;
        const connected = connectedHandles.has(o.id);
        const pillTone = BRANCH_PILL_STYLES[o.id] ?? 'border-border bg-surface-2 text-muted';
        return (
          <React.Fragment key={o.id}>
            <Handle type="source" position={Position.Bottom} id={o.id} style={{ left }} />
            {/* Show bottom branch pill on unconnected outputs; connected branches display their inline label cleanly on the edge */}
            {multi && !connected && (
              <span
                className={`pointer-events-none absolute -bottom-7 z-[2] -translate-x-1/2 whitespace-nowrap rounded-full border px-2 py-0.5 text-[0.62rem] font-semibold leading-none shadow-xs ${pillTone}`}
                style={{ left }}
              >
                {o.label}
              </span>
            )}
            {!connected && (
              <button
                type="button"
                data-picker-trigger
                aria-label={`Add step after ${d.title}${multi ? ` (${o.label})` : ''}`}
                title={`Add a step${multi ? ` for "${o.label}"` : ''}`}
                onPointerDown={(e) => {
                  e.stopPropagation();
                  if (e.button === 0) openPicker(e.currentTarget, { after: { nodeId: id, handle: o.id } });
                }}
                onMouseDown={(e) => {
                  e.stopPropagation();
                  e.preventDefault();
                }}
                onClick={(e) => {
                  e.stopPropagation();
                  if (e.detail === 0) openPicker(e.currentTarget, { after: { nodeId: id, handle: o.id } });
                }}
                className="nodrag nopan absolute flex h-6 w-6 -translate-x-1/2 items-center justify-center rounded-full border border-dashed border-border-strong bg-surface text-muted shadow-sm transition-colors hover:border-accent hover:bg-accent hover:text-white"
                style={{ left, bottom: multi ? -56 : -40 }}
              >
                <Plus size={13} aria-hidden="true" />
              </button>
            )}
          </React.Fragment>
        );
      })}
    </div>
  );
});

export const WorkflowEdge = memo(function WorkflowEdge(props: EdgeProps) {
  const { id, source, sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, selected, sourceHandleId } = props;
  const [path, labelX, labelY] = getSmoothStepPath({
    sourceX,
    sourceY,
    targetX,
    targetY,
    sourcePosition,
    targetPosition,
    borderRadius: 12,
  });
  const openPicker = useWorkflowUi((s) => s.openPicker);
  const wf = useActiveWorkflow();
  const onRun = useWorkflowStore((s) => s.highlight?.edges.includes(id));

  // Resolve exact branch label from the source step definition (e.g. "Not allowed" for state.transition vs "Failed" for http.request)
  const sourceNode = wf?.nodes.find((n) => n.id === source);
  const sourceDef = sourceNode ? getNodeDef(sourceNode.data.kind) : null;
  const branch =
    sourceHandleId && sourceDef && sourceDef.outputs.length > 1
      ? sourceDef.outputs.find((o) => o.id === sourceHandleId)?.label ?? BRANCH_LABELS[sourceHandleId]
      : sourceHandleId
        ? BRANCH_LABELS[sourceHandleId]
        : undefined;
  const pillTone = (sourceHandleId && BRANCH_PILL_STYLES[sourceHandleId]) ?? 'border-border-strong bg-surface text-muted';
  const strokeColor = onRun
    ? 'var(--c-success)'
    : selected
      ? 'var(--c-accent)'
      : sourceHandleId && BRANCH_EDGE_STROKE[sourceHandleId]
        ? BRANCH_EDGE_STROKE[sourceHandleId]
        : undefined;

  return (
    <>
      <BaseEdge
        id={id}
        path={path}
        className={onRun ? 'wf-edge-run' : ''}
        style={
          strokeColor
            ? { stroke: strokeColor, strokeWidth: onRun ? 3 : selected ? 2.5 : 2 }
            : undefined
        }
      />
      <EdgeLabelRenderer>
        <div
          className="nodrag nopan pointer-events-auto absolute flex items-center gap-1"
          style={{ transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)` }}
        >
          {branch && (
            <span
              data-testid="wf-edge-label"
              className={`pointer-events-none select-none whitespace-nowrap rounded-full border px-2 py-0.5 text-[0.62rem] font-semibold leading-none shadow-xs ${pillTone}`}
            >
              {branch}
            </span>
          )}
          <button
            type="button"
            data-picker-trigger
            aria-label={branch ? `Insert step on "${branch}" path` : 'Insert step here'}
            title="Insert a step here"
            onPointerDown={(e) => {
              e.stopPropagation();
              if (e.button === 0) openPicker(e.currentTarget, { edgeId: id });
            }}
            onMouseDown={(e) => {
              e.stopPropagation();
              e.preventDefault();
            }}
            onClick={(e) => {
              e.stopPropagation();
              if (e.detail === 0) openPicker(e.currentTarget, { edgeId: id });
            }}
            className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full border bg-surface text-muted shadow-sm transition-colors hover:border-accent hover:bg-accent hover:text-white ${
              selected ? 'border-accent opacity-100' : 'border-border-strong opacity-85 hover:opacity-100'
            }`}
          >
            <Plus size={11} aria-hidden="true" />
          </button>
        </div>
      </EdgeLabelRenderer>
    </>
  );
});
