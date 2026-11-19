import React, { useMemo } from 'react';
import {
  BaseEdge,
  EdgeLabelRenderer,
  EdgeProps,
  Position,
  getBezierPath,
  getSmoothStepPath,
} from '@xyflow/react';
import { useDiagramStore, RelationshipConfig } from '../store/useDiagramStore';
import { computeEdgeRoutingMeta } from '../utils/diagramLayout';

export type RelationshipType = 'ONE_TO_ONE' | 'ONE_TO_MANY' | 'MANY_TO_ONE' | 'MANY_TO_MANY';
type MarkerKind = 'one-mandatory' | 'one-optional' | 'many-mandatory' | 'many-optional';

const EDGE_COLORS_DARK: Record<RelationshipType, string> = {
  ONE_TO_ONE: '#4ec9b0',
  ONE_TO_MANY: '#38bdf8',
  MANY_TO_ONE: '#e2a07a',
  MANY_TO_MANY: '#c586c0',
};

const EDGE_COLORS_LIGHT: Record<RelationshipType, string> = {
  ONE_TO_ONE: '#0f766e',
  ONE_TO_MANY: '#007acc',
  MANY_TO_ONE: '#c2410c',
  MANY_TO_MANY: '#7e22ce',
};

export const EDGE_LABELS: Record<RelationshipType, string> = {
  ONE_TO_ONE: '1:1',
  ONE_TO_MANY: '1:N',
  MANY_TO_ONE: 'N:1',
  MANY_TO_MANY: 'M:N',
};

export function getRelationshipColor(type: RelationshipType, theme: 'light' | 'dark'): string {
  return theme === 'dark' ? EDGE_COLORS_DARK[type] : EDGE_COLORS_LIGHT[type];
}

function getMarkerId(type: RelationshipType, kind: MarkerKind, theme: 'light' | 'dark'): string {
  return `erd-${theme}-${type.toLowerCase()}-${kind}`;
}

function resolveEndMarkers(
  type: RelationshipType,
  fromNullable: boolean,
  toNullable: boolean,
): { startKind: MarkerKind; endKind: MarkerKind } {
  const sourceMany = type === 'MANY_TO_ONE' || type === 'MANY_TO_MANY';
  const targetMany = type === 'ONE_TO_MANY' || type === 'MANY_TO_MANY';

  const startKind: MarkerKind = sourceMany
    ? fromNullable
      ? 'many-optional'
      : 'many-mandatory'
    : fromNullable
      ? 'one-optional'
      : 'one-mandatory';

  const endKind: MarkerKind = targetMany
    ? toNullable
      ? 'many-optional'
      : 'many-mandatory'
    : toNullable
      ? 'one-optional'
      : 'one-mandatory';

  return { startKind, endKind };
}

/**
 * Renders reusable SVG <defs> markers for Crow's Foot ERD notation across all
 * 4 cardinality types and mandatory/optional combinations, synchronized with theme.
 */
export const ErdMarkerDefs: React.FC = () => {
  const theme = useDiagramStore((state) => state.theme);
  const palette = theme === 'dark' ? EDGE_COLORS_DARK : EDGE_COLORS_LIGHT;
  const canvasFill = theme === 'dark' ? '#1e1e1e' : '#f5f5f5';
  const types: RelationshipType[] = ['ONE_TO_ONE', 'ONE_TO_MANY', 'MANY_TO_ONE', 'MANY_TO_MANY'];
  const kinds: MarkerKind[] = ['one-mandatory', 'one-optional', 'many-mandatory', 'many-optional'];

  return (
    <svg
      style={{ position: 'absolute', width: 0, height: 0, overflow: 'hidden', pointerEvents: 'none' }}
      aria-hidden="true"
    >
      <defs>
        {types.map((relType) => {
          const color = palette[relType];
          return kinds.map((kind) => {
            const markerId = getMarkerId(relType, kind, theme);
            return (
              <marker
                key={markerId}
                id={markerId}
                viewBox="0 0 22 18"
                refX="21"
                refY="9"
                markerWidth="22"
                markerHeight="18"
                markerUnits="userSpaceOnUse"
                orient="auto-start-reverse"
              >
                <path
                  d="M 0 9 L 21 9"
                  fill="none"
                  stroke={color}
                  strokeWidth="1.8"
                  strokeLinecap="round"
                />
                {kind === 'one-mandatory' && (
                  <>
                    <path
                      d="M 11 3.5 L 11 14.5 M 16 3.5 L 16 14.5"
                      fill="none"
                      stroke={color}
                      strokeWidth="1.8"
                      strokeLinecap="round"
                    />
                  </>
                )}
                {kind === 'one-optional' && (
                  <>
                    <circle
                      cx="7.5"
                      cy="9"
                      r="3.2"
                      fill={canvasFill}
                      stroke={color}
                      strokeWidth="1.8"
                    />
                    <path
                      d="M 15.5 3.5 L 15.5 14.5"
                      fill="none"
                      stroke={color}
                      strokeWidth="1.8"
                      strokeLinecap="round"
                    />
                  </>
                )}
                {kind === 'many-mandatory' && (
                  <>
                    <path
                      d="M 7.5 3.5 L 7.5 14.5"
                      fill="none"
                      stroke={color}
                      strokeWidth="1.8"
                      strokeLinecap="round"
                    />
                    <path
                      d="M 10.5 9 L 21 2.5 M 10.5 9 L 21 15.5"
                      fill="none"
                      stroke={color}
                      strokeWidth="1.8"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </>
                )}
                {kind === 'many-optional' && (
                  <>
                    <circle
                      cx="6"
                      cy="9"
                      r="3"
                      fill={canvasFill}
                      stroke={color}
                      strokeWidth="1.8"
                    />
                    <path
                      d="M 11 9 L 21 2.5 M 11 9 L 21 15.5"
                      fill="none"
                      stroke={color}
                      strokeWidth="1.8"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </>
                )}
              </marker>
            );
          });
        })}
      </defs>
    </svg>
  );
};

function buildSelfLoopPath(
  sx: number,
  sy: number,
  tx: number,
  ty: number,
  loopIndex: number,
): [string, number, number] {
  const pad = 42 + loopIndex * 24;
  const r = 10;
  const rightX = Math.max(sx, tx) + pad;
  const topY = Math.min(sy, ty) - pad;

  const path = [
    `M ${sx} ${sy}`,
    `L ${rightX - r} ${sy}`,
    `Q ${rightX} ${sy} ${rightX} ${sy - r}`,
    `L ${rightX} ${topY + r}`,
    `Q ${rightX} ${topY} ${rightX - r} ${topY}`,
    `L ${tx + r} ${topY}`,
    `Q ${tx} ${topY} ${tx} ${topY + r}`,
    `L ${tx} ${ty}`,
  ].join(' ');

  return [path, rightX, (sy + topY) / 2];
}

function buildOffsetCurvedPath(
  sx: number,
  sy: number,
  tx: number,
  ty: number,
  offset: number,
): [string, number, number] {
  const dx = tx - sx;
  const dy = ty - sy;
  const len = Math.hypot(dx, dy) || 1;
  // Unit normal perpendicular to chord
  const nx = -dy / len;
  const ny = dx / len;

  const cx = (sx + tx) / 2 + nx * offset * 1.8;
  const cy = (sy + ty) / 2 + ny * offset * 1.8;
  const path = `M ${sx} ${sy} Q ${cx} ${cy} ${tx} ${ty}`;
  // Point on quadratic Bezier at t = 0.5
  const lx = 0.25 * sx + 0.5 * cx + 0.25 * tx;
  const ly = 0.25 * sy + 0.5 * cy + 0.25 * ty;
  return [path, lx, ly];
}

export const RelationshipEdge: React.FC<EdgeProps> = ({
  id,
  source,
  target,
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  style = {},
  data,
  selected,
}) => {
  const nodes = useDiagramStore((state) => state.nodes);
  const edges = useDiagramStore((state) => state.edges);
  const theme = useDiagramStore((state) => state.theme);
  const compactMode = useDiagramStore((state) => state.compactMode);
  const edgeRoutingStyle = useDiagramStore((state) => state.edgeRoutingStyle);
  const selectedNodeId = useDiagramStore((state) => state.selectedNodeId);
  const selectedEdgeId = useDiagramStore((state) => state.selectedEdgeId);
  const hoveredNodeId = useDiagramStore((state) => state.hoveredNodeId);
  const hoveredEdgeId = useDiagramStore((state) => state.hoveredEdgeId);
  const setSelectedEdgeId = useDiagramStore((state) => state.setSelectedEdgeId);
  const setHoveredEdgeId = useDiagramStore((state) => state.setHoveredEdgeId);

  const relData = (data ?? {}) as Partial<RelationshipConfig>;
  const relationshipType = (relData.type || 'ONE_TO_MANY') as RelationshipType;
  const fromNullable = relData.fromNullable !== false;
  const toNullable = relData.toNullable !== false;
  const edgeColor = getRelationshipColor(relationshipType, theme);
  const edgeLabel = EDGE_LABELS[relationshipType];

  const routingMeta = useMemo(
    () =>
      computeEdgeRoutingMeta(
        id,
        source,
        target,
        sourcePosition,
        targetPosition,
        nodes,
        edges,
        compactMode,
      ),
    [id, source, target, sourcePosition, targetPosition, nodes, edges, compactMode],
  );

  // Apply port spreading along each node border so multiple lines never pile onto one dot
  const isSourceHorizontalSide =
    sourcePosition === Position.Left || sourcePosition === Position.Right;
  const isTargetHorizontalSide =
    targetPosition === Position.Left || targetPosition === Position.Right;

  const sx = isSourceHorizontalSide ? sourceX : sourceX + routingMeta.sourcePortOffset;
  const sy = isSourceHorizontalSide ? sourceY + routingMeta.sourcePortOffset : sourceY;
  const tx = isTargetHorizontalSide ? targetX : targetX + routingMeta.targetPortOffset;
  const ty = isTargetHorizontalSide ? targetY + routingMeta.targetPortOffset : targetY;

  let edgePath = '';
  let labelX = (sx + tx) / 2;
  let labelY = (sy + ty) / 2;

  if (routingMeta.isSelfLoop) {
    [edgePath, labelX, labelY] = buildSelfLoopPath(sx, sy, tx, ty, routingMeta.parallelIndex);
  } else if (edgeRoutingStyle === 'curved') {
    if (routingMeta.parallelCount > 1) {
      [edgePath, labelX, labelY] = buildOffsetCurvedPath(
        sx,
        sy,
        tx,
        ty,
        routingMeta.parallelOffset * routingMeta.pairDirection,
      );
    } else {
      [edgePath, labelX, labelY] = getBezierPath({
        sourceX: sx,
        sourceY: sy,
        sourcePosition,
        targetX: tx,
        targetY: ty,
        targetPosition,
        curvature: 0.28,
      });
    }
  } else {
    // Orthogonal smooth-step routing (primary style)
    const primaryHorizontal = isSourceHorizontalSide && isTargetHorizontalSide;
    const primaryVertical = !isSourceHorizontalSide && !isTargetHorizontalSide;
    const spanX = Math.abs(tx - sx);
    const spanY = Math.abs(ty - sy);

    const maxSafeBendX = Math.max(0, Math.min(48, spanX * 0.28));
    const maxSafeBendY = Math.max(0, Math.min(48, spanY * 0.28));
    const clampedBendX = Math.max(-maxSafeBendX, Math.min(maxSafeBendX, routingMeta.bendOffset));
    const clampedBendY = Math.max(-maxSafeBendY, Math.min(maxSafeBendY, routingMeta.bendOffset));

    const [path, lx, ly] = getSmoothStepPath({
      sourceX: sx,
      sourceY: sy,
      sourcePosition,
      targetX: tx,
      targetY: ty,
      targetPosition,
      borderRadius: 12,
      offset: routingMeta.stepOffset,
      ...(primaryHorizontal && spanX > 64 ? { centerX: (sx + tx) / 2 + clampedBendX } : {}),
      ...(primaryVertical && spanY > 64 ? { centerY: (sy + ty) / 2 + clampedBendY } : {}),
    });

    edgePath = path;
    labelX = lx;
    labelY = ly;

    // For parallel orthogonal edges, also separate badges along the perpendicular axis
    if (routingMeta.parallelCount > 1) {
      if (primaryHorizontal) {
        labelY += routingMeta.parallelOffset * 0.45;
      } else {
        labelX += routingMeta.parallelOffset * 0.45;
      }
    }
  }

  // Focus & hover highlighting
  const hasAnyFocus = Boolean(selectedEdgeId || hoveredEdgeId || selectedNodeId || hoveredNodeId);
  const isDirectlyFocused = Boolean(selected || selectedEdgeId === id || hoveredEdgeId === id);
  const isConnectedToFocusedNode = Boolean(
    (selectedNodeId && (source === selectedNodeId || target === selectedNodeId)) ||
      (hoveredNodeId && (source === hoveredNodeId || target === hoveredNodeId)),
  );
  const isHighlighted = isDirectlyFocused || isConnectedToFocusedNode;
  const isDimmed = hasAnyFocus && !isHighlighted;

  const { startKind, endKind } = resolveEndMarkers(relationshipType, fromNullable, toNullable);
  const markerStartUrl = `url(#${getMarkerId(relationshipType, startKind, theme)})`;
  const markerEndUrl = `url(#${getMarkerId(relationshipType, endKind, theme)})`;

  const isBothMandatory = !fromNullable && !toNullable;

  const edgeStyle: React.CSSProperties = {
    ...style,
    stroke: edgeColor,
    strokeWidth: isDirectlyFocused ? 2.75 : isConnectedToFocusedNode ? 2.4 : 1.9,
    strokeDasharray: isBothMandatory ? undefined : '6 4',
    opacity: isDimmed ? 0.2 : isHighlighted ? 1 : 0.82,
    transition: 'opacity 150ms ease, stroke-width 150ms ease',
  };

  const fieldHint =
    relData.fromField && relData.toField
      ? `${relData.fromField} / ${relData.toField}`
      : relData.fromField || relData.toField || '';

  return (
    <>
      <g
        onMouseEnter={() => setHoveredEdgeId(id)}
        onMouseLeave={() => setHoveredEdgeId(null)}
        data-edge-highlighted={isHighlighted ? 'true' : 'false'}
        data-edge-routing={edgeRoutingStyle}
      >
        <BaseEdge
          id={id}
          path={edgePath}
          markerStart={markerStartUrl}
          markerEnd={markerEndUrl}
          interactionWidth={22}
          style={edgeStyle}
        />
      </g>
      <EdgeLabelRenderer>
        <div
          style={{
            position: 'absolute',
            transform: `translate(-50%, -50%) translate(${labelX}px,${labelY}px)`,
            pointerEvents: 'all',
            zIndex: isDirectlyFocused ? 1000 : isConnectedToFocusedNode ? 500 : 10,
            opacity: isDimmed ? 0.28 : 1,
            transition: 'opacity 150ms ease',
          }}
          className="nodrag nopan"
          onMouseEnter={() => setHoveredEdgeId(id)}
          onMouseLeave={() => setHoveredEdgeId(null)}
        >
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setSelectedEdgeId(id);
            }}
            aria-label={`Relationship ${edgeLabel}${fieldHint ? ` (${fieldHint})` : ''}`}
            title={fieldHint ? `${edgeLabel} — ${fieldHint}` : edgeLabel}
            style={{
              background: isDirectlyFocused ? edgeColor : 'var(--c-surface)',
              color: isDirectlyFocused ? (theme === 'dark' ? '#121212' : '#ffffff') : edgeColor,
              borderColor: edgeColor,
              fontFamily: 'var(--f-mono)',
            }}
            className="flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[10px] font-semibold leading-none shadow-sm transition-transform duration-150 hover:scale-105 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
          >
            <span>{edgeLabel}</span>
            {isDirectlyFocused && fieldHint && (
              <span className="max-w-[120px] truncate opacity-95 font-sans text-[10px] font-medium">
                {fieldHint}
              </span>
            )}
          </button>
        </div>
      </EdgeLabelRenderer>
    </>
  );
};

// Keep SmoothStepEdge exported for backwards compatibility with saved diagrams using type: 'smoothstep'
export const SmoothStepEdge: React.FC<EdgeProps> = (props) => <RelationshipEdge {...props} />;
