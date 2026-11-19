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

export const WorkflowNodeCard = memo(function WorkflowNodeCard({ id, data, selected }: NodeProps) {
  const d = data as WFNode['data'];
  const def = getNodeDef(d.kind);
  const color = CATEGORY_META[def.category].color;
  const Icon = ICONS[def.icon];
  const issues = useContext(IssuesContext).get(id) || [];
  const errors = issues.filter((i) => i.level === 'error');
  const highlight = useWorkflowStore((s) => s.highlight);
  const wf = useActiveWorkflow();
  const openPicker = useWorkflowUi((s) => s.openPicker);
  const connectedHandles = new Set(wf?.edges.filter((e) => e.source === id).map((e) => e.sourceHandle));
  const visited = highlight?.visited.includes(id);
  const failed = highlight?.failedNodeId === id;
  const trigger = isTrigger(d.kind);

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
          <Icon size={16} />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <span className="text-[0.62rem] font-semibold uppercase tracking-wider" style={{ color }}>
              {trigger ? 'Trigger' : def.label}
            </span>
            {visited && !failed && <CheckCircle2 size={12} className="text-success" aria-label="Ran" />}
            {failed && <XCircle size={12} className="text-danger" aria-label="Failed" />}
          </div>
          <div className="truncate text-sm font-semibold text-content">{d.title}</div>
          <div className="line-clamp-2 text-xs leading-snug text-muted">{def.summary(d.config)}</div>
        </div>
        {issues.length > 0 && (
          <span
            title={issues.map((i) => i.message).join('\n')}
            className={`flex h-5 min-w-5 shrink-0 items-center justify-center gap-0.5 rounded-full px-1 text-[0.65rem] font-bold text-white ${errors.length ? 'bg-danger' : 'bg-warning'}`}
          >
            <AlertTriangle size={10} />
            {issues.length}
          </span>
        )}
      </div>

      {def.outputs.map((o, i) => {
        const left = `${((i + 1) * 100) / (def.outputs.length + 1)}%`;
        const multi = def.outputs.length > 1;
        return (
          <React.Fragment key={o.id}>
            <Handle type="source" position={Position.Bottom} id={o.id} style={{ left }} />
            {multi && (
              <span
                className="pointer-events-none absolute -bottom-5 -translate-x-1/2 whitespace-nowrap text-[0.65rem] font-medium text-muted"
                style={{ left }}
              >
                {o.label}
              </span>
            )}
            {!connectedHandles.has(o.id) && (
              <button
                type="button"
                data-picker-trigger
                aria-label={`Add step after ${d.title}${multi ? ` (${o.label})` : ''}`}
                title={`Add a step${multi ? ` for "${o.label}"` : ''}`}
                onPointerDown={(e) => {
                  // Open on pointer-down: a click could miss if selection changes resize the canvas mid-click.
                  e.stopPropagation();
                  if (e.button === 0) openPicker(e.currentTarget, { after: { nodeId: id, handle: o.id } });
                }}
                onMouseDown={(e) => e.preventDefault() /* keep focus in the picker's search box */}
                onClick={(e) => {
                  e.stopPropagation();
                  if (e.detail === 0) openPicker(e.currentTarget, { after: { nodeId: id, handle: o.id } });
                }}
                className="nodrag nopan absolute flex h-6 w-6 -translate-x-1/2 items-center justify-center rounded-full border border-dashed border-border-strong bg-surface text-muted shadow-sm transition-colors hover:border-accent hover:bg-accent hover:text-white"
                style={{ left, bottom: multi ? -52 : -40 }}
              >
                <Plus size={13} />
              </button>
            )}
          </React.Fragment>
        );
      })}
    </div>
  );
});

export const WorkflowEdge = memo(function WorkflowEdge(props: EdgeProps) {
  const { id, sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, selected, sourceHandleId } = props;
  const [path, labelX, labelY] = getSmoothStepPath({ sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, borderRadius: 10 });
  const openPicker = useWorkflowUi((s) => s.openPicker);
  const onRun = useWorkflowStore((s) => s.highlight?.edges.includes(id));
  const branch = sourceHandleId ? BRANCH_LABELS[sourceHandleId] : undefined;
  return (
    <>
      <BaseEdge
        id={id}
        path={path}
        className={onRun ? 'wf-edge-run' : ''}
        style={onRun ? { stroke: 'var(--c-success)', strokeWidth: 3 } : undefined}
      />
      <EdgeLabelRenderer>
        <button
          type="button"
          data-picker-trigger
          aria-label={branch ? `Insert step on "${branch}" path` : 'Insert step here'}
          title="Insert a step here"
          onPointerDown={(e) => {
            e.stopPropagation();
            if (e.button === 0) openPicker(e.currentTarget, { edgeId: id });
          }}
          onMouseDown={(e) => e.preventDefault()}
          onClick={(e) => {
            e.stopPropagation();
            if (e.detail === 0) openPicker(e.currentTarget, { edgeId: id });
          }}
          className={`nodrag nopan pointer-events-auto absolute flex h-5 w-5 items-center justify-center rounded-full border bg-surface text-muted shadow-sm transition-colors hover:border-accent hover:bg-accent hover:text-white ${selected ? 'border-accent opacity-100' : 'border-border-strong opacity-70 hover:opacity-100'}`}
          style={{ transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)` }}
        >
          <Plus size={11} />
        </button>
      </EdgeLabelRenderer>
    </>
  );
});
