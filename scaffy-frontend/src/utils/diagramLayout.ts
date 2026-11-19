import dagre from '@dagrejs/dagre';
import type { Edge, Position } from '@xyflow/react';
import type { EntityNode } from '../store/useDiagramStore';

export type LayoutDirection = 'LR' | 'TB';
export type EdgeRoutingStyle = 'orthogonal' | 'curved';
export type HandleSide = 'top' | 'right' | 'bottom' | 'left';

export const EXPANDED_NODE_WIDTH = 368;
export const COMPACT_NODE_WIDTH = 300;

export interface NodeBox {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export function normalizeHandleId(handleId?: string | null): HandleSide | undefined {
  if (!handleId) return undefined;
  switch (handleId) {
    case 'top':
    case 't-top':
    case 's-top':
      return 'top';
    case 'right':
    case 't-right':
    case 's-right':
      return 'right';
    case 'bottom':
    case 't-bottom':
    case 's-bottom':
      return 'bottom';
    case 'left':
    case 't-left':
    case 's-left':
      return 'left';
    default:
      return undefined;
  }
}

export function estimateNodeDimensions(
  node: EntityNode,
  compactMode = false,
  ignoreMeasured = false,
): { width: number; height: number } {
  const measuredW = node.measured?.width;
  const measuredH = node.measured?.height;
  if (
    !ignoreMeasured &&
    typeof measuredW === 'number' &&
    Number.isFinite(measuredW) &&
    measuredW > 80 &&
    typeof measuredH === 'number' &&
    Number.isFinite(measuredH) &&
    measuredH > 60
  ) {
    return {
      width: Math.ceil(measuredW),
      height: Math.ceil(measuredH),
    };
  }

  const attributes = Array.isArray(node.data?.attributes) ? node.data.attributes : [];
  const attrCount = Math.max(1, attributes.length);

  if (compactMode) {
    const hasTableName = Boolean(node.data?.tableName?.trim());
    const height = 56 + (hasTableName ? 16 : 0) + attrCount * 28 + 16;
    return { width: COMPACT_NODE_WIDTH, height };
  }

  const enumCount = attributes.filter((a) => a.type === 'Enum').length;
  // Header (~96) + column headers (~20) + attribute rows (38 each) + inline enum editors (68 each) + add button & padding (~72)
  const height = 96 + 20 + attrCount * 38 + enumCount * 68 + 72;
  return { width: EXPANDED_NODE_WIDTH, height };
}

/**
 * Computes optimal sourceHandle and targetHandle ('top' | 'right' | 'bottom' | 'left')
 * based on normalized relative box positions so edges take the shortest, cleanest side.
 */
export function computeOptimalHandlesForPair(
  sourceBox: NodeBox,
  targetBox: NodeBox,
): { sourceHandle: HandleSide; targetHandle: HandleSide } {
  if (sourceBox.id === targetBox.id) {
    return { sourceHandle: 'right', targetHandle: 'top' };
  }

  const scx = sourceBox.x + sourceBox.width / 2;
  const scy = sourceBox.y + sourceBox.height / 2;
  const tcx = targetBox.x + targetBox.width / 2;
  const tcy = targetBox.y + targetBox.height / 2;

  const dx = tcx - scx;
  const dy = tcy - scy;

  const halfW = (sourceBox.width + targetBox.width) / 2;
  const halfH = (sourceBox.height + targetBox.height) / 2;

  const gapX = Math.abs(dx) - halfW;
  const gapY = Math.abs(dy) - halfH;

  // Prefer horizontal handles whenever nodes sit clearly side-by-side,
  // or when normalized horizontal offset exceeds normalized vertical offset.
  let useHorizontal: boolean;
  if (gapX > 12 && gapY <= 12) {
    useHorizontal = true;
  } else if (gapY > 12 && gapX <= 12) {
    useHorizontal = false;
  } else {
    const normX = Math.abs(dx) / Math.max(1, halfW);
    const normY = Math.abs(dy) / Math.max(1, halfH);
    useHorizontal = normX >= normY;
  }

  if (useHorizontal) {
    return dx >= 0
      ? { sourceHandle: 'right', targetHandle: 'left' }
      : { sourceHandle: 'left', targetHandle: 'right' };
  }

  return dy >= 0
    ? { sourceHandle: 'bottom', targetHandle: 'top' }
    : { sourceHandle: 'top', targetHandle: 'bottom' };
}

export function assignOptimalHandles(
  nodes: EntityNode[],
  edges: Edge[],
  compactMode = false,
  filterNodeIds?: Set<string>,
  ignoreMeasured = false,
): Edge[] {
  if (edges.length === 0) return edges;

  const boxMap = new Map<string, NodeBox>();
  for (const node of nodes) {
    const dims = estimateNodeDimensions(node, compactMode, ignoreMeasured);
    boxMap.set(node.id, {
      id: node.id,
      x: node.position.x,
      y: node.position.y,
      width: dims.width,
      height: dims.height,
    });
  }

  let changed = false;
  const nextEdges = edges.map((edge) => {
    if (filterNodeIds && !filterNodeIds.has(edge.source) && !filterNodeIds.has(edge.target)) {
      return edge;
    }
    const sourceBox = boxMap.get(edge.source);
    const targetBox = boxMap.get(edge.target);
    if (!sourceBox || !targetBox) return edge;

    const { sourceHandle, targetHandle } = computeOptimalHandlesForPair(sourceBox, targetBox);
    if (edge.sourceHandle === sourceHandle && edge.targetHandle === targetHandle) {
      return edge;
    }
    changed = true;
    return {
      ...edge,
      sourceHandle,
      targetHandle,
    };
  });

  return changed ? nextEdges : edges;
}

/**
 * Iterative bounding-box separation pass ensuring zero overlapping entity cards
 * with generous whitespace margins for edges and badges.
 */
export function resolveNodeOverlaps(
  boxes: NodeBox[],
  direction: LayoutDirection = 'LR',
  minGapX = 76,
  minGapY = 56,
): NodeBox[] {
  const result = boxes.map((b) => ({ ...b }));
  const maxIterations = 60;

  for (let iter = 0; iter < maxIterations; iter++) {
    let anyOverlap = false;

    for (let i = 0; i < result.length; i++) {
      for (let j = i + 1; j < result.length; j++) {
        const a = result[i];
        const b = result[j];

        const acx = a.x + a.width / 2;
        const acy = a.y + a.height / 2;
        const bcx = b.x + b.width / 2;
        const bcy = b.y + b.height / 2;

        const dx = bcx - acx;
        const dy = bcy - acy;

        const reqX = (a.width + b.width) / 2 + minGapX;
        const reqY = (a.height + b.height) / 2 + minGapY;

        const penX = reqX - Math.abs(dx);
        const penY = reqY - Math.abs(dy);

        if (penX > 0 && penY > 0) {
          anyOverlap = true;
          // Prefer separating along the cross-rank axis so Dagre ranks stay tidy
          const separateY =
            direction === 'LR' ? penY <= penX * 1.65 : penY * 1.65 < penX;

          if (separateY) {
            const sign = dy === 0 ? (i < j ? 1 : -1) : Math.sign(dy);
            const shift = penY / 2 + 1;
            a.y -= sign * shift;
            b.y += sign * shift;
          } else {
            const sign = dx === 0 ? (i < j ? 1 : -1) : Math.sign(dx);
            const shift = penX / 2 + 1;
            a.x -= sign * shift;
            b.x += sign * shift;
          }
        }
      }
    }

    if (!anyOverlap) break;
  }

  // Normalize so top-left starts neatly at (40, 40)
  if (result.length > 0) {
    let minX = Infinity;
    let minY = Infinity;
    for (const b of result) {
      if (b.x < minX) minX = b.x;
      if (b.y < minY) minY = b.y;
    }
    const offsetX = 40 - minX;
    const offsetY = 40 - minY;
    for (const b of result) {
      b.x = Math.round(b.x + offsetX);
      b.y = Math.round(b.y + offsetY);
    }
  }

  return result;
}

/**
 * Runs Dagre auto-layout with real measured (or accurate fallback) node sizes,
 * resolves any residual overlaps, and assigns optimal 4-sided edge handles.
 */
export function layoutDiagramGraph(
  nodes: EntityNode[],
  edges: Edge[],
  options: {
    direction?: LayoutDirection;
    compactMode?: boolean;
    ignoreMeasured?: boolean;
  } = {},
): { nodes: EntityNode[]; edges: Edge[] } {
  const { direction = 'LR', compactMode = false, ignoreMeasured = false } = options;
  if (nodes.length === 0) return { nodes, edges };

  const dagreGraph = new dagre.graphlib.Graph({ multigraph: true });
  dagreGraph.setDefaultEdgeLabel(() => ({}));
  dagreGraph.setGraph({
    rankdir: direction,
    ranker: 'network-simplex',
    nodesep: direction === 'LR' ? 76 : 92,
    ranksep: direction === 'LR' ? 175 : 145,
    edgesep: 48,
    marginx: 40,
    marginy: 40,
  });

  const dimsById = new Map<string, { width: number; height: number }>();
  for (const node of nodes) {
    const dims = estimateNodeDimensions(node, compactMode, ignoreMeasured);
    dimsById.set(node.id, dims);
    dagreGraph.setNode(node.id, { width: dims.width, height: dims.height });
  }

  for (const edge of edges) {
    if (edge.source !== edge.target && dimsById.has(edge.source) && dimsById.has(edge.target)) {
      dagreGraph.setEdge(edge.source, edge.target, {}, edge.id);
    }
  }

  dagre.layout(dagreGraph);

  const initialBoxes: NodeBox[] = nodes.map((node) => {
    const pos = dagreGraph.node(node.id);
    const dims = dimsById.get(node.id)!;
    return {
      id: node.id,
      x: (pos?.x ?? 0) - dims.width / 2,
      y: (pos?.y ?? 0) - dims.height / 2,
      width: dims.width,
      height: dims.height,
    };
  });

  const resolvedBoxes = resolveNodeOverlaps(
    initialBoxes,
    direction,
    direction === 'LR' ? 96 : 72,
    direction === 'LR' ? 56 : 84,
  );
  const resolvedById = new Map(resolvedBoxes.map((b) => [b.id, b]));

  const layoutedNodes: EntityNode[] = nodes.map((node) => {
    const box = resolvedById.get(node.id);
    if (!box) return node;
    return {
      ...node,
      position: { x: box.x, y: box.y },
    };
  });

  const layoutedEdges = assignOptimalHandles(layoutedNodes, edges, compactMode, undefined, ignoreMeasured);
  return { nodes: layoutedNodes, edges: layoutedEdges };
}

/**
 * Finds a clean non-overlapping spawn coordinate for a newly added entity card.
 */
export function findNextSpawnPosition(
  nodes: EntityNode[],
  compactMode = false,
): { x: number; y: number } {
  if (nodes.length === 0) return { x: 80, y: 80 };

  const newW = compactMode ? COMPACT_NODE_WIDTH : EXPANDED_NODE_WIDTH;
  const newH = 260;
  const gapX = 72;
  const gapY = 56;

  const existingBoxes: NodeBox[] = nodes.map((n) => {
    const dims = estimateNodeDimensions(n, compactMode);
    return {
      id: n.id,
      x: n.position.x,
      y: n.position.y,
      width: dims.width,
      height: dims.height,
    };
  });

  const overlapsAny = (x: number, y: number) =>
    existingBoxes.some(
      (b) =>
        !(
          x + newW + gapX <= b.x ||
          x >= b.x + b.width + gapX ||
          y + newH + gapY <= b.y ||
          y >= b.y + b.height + gapY
        ),
    );

  // Try laying out on a neat 3-column grid starting from (80, 80)
  const colStep = newW + gapX;
  const rowStep = 340;
  for (let row = 0; row < 20; row++) {
    for (let col = 0; col < 3; col++) {
      const cx = 80 + col * colStep;
      const cy = 80 + row * rowStep;
      if (!overlapsAny(cx, cy)) {
        return { x: cx, y: cy };
      }
    }
  }

  const maxX = Math.max(...existingBoxes.map((b) => b.x + b.width));
  return { x: Math.round(maxX + gapX), y: 80 };
}

export interface EdgeRoutingMeta {
  /** Index among edges sharing the exact same unordered node pair */
  parallelIndex: number;
  parallelCount: number;
  /** Signed offset for separating parallel edges and their badges */
  parallelOffset: number;
  /** Signed direction relative to canonical pair ordering (+1 or -1) */
  pairDirection: 1 | -1;
  /** Offset in px along the source node border to spread multiple edges */
  sourcePortOffset: number;
  /** Offset in px along the target node border to spread multiple edges */
  targetPortOffset: number;
  /** Offset in px for spreading orthogonal elbow bends so adjacent edges never share a spine */
  bendOffset: number;
  /** Base step distance from handles before turning */
  stepOffset: number;
  /** Whether this edge is a self-loop (source === target) */
  isSelfLoop: boolean;
}

function sideFromPosition(pos: Position | string | undefined, fallback: HandleSide): HandleSide {
  if (pos === 'top' || pos === 'right' || pos === 'bottom' || pos === 'left') {
    return pos;
  }
  return normalizeHandleId(pos) ?? fallback;
}

/**
 * Computes port-spreading offsets (so multiple edges attached to the same side of an entity
 * fan out cleanly instead of stacking on a single pixel) and parallel-edge offsets (so multiple
 * relationships between the same pair of entities have distinct curves/steps and labels).
 */
export function computeEdgeRoutingMeta(
  edgeId: string,
  sourceId: string,
  targetId: string,
  sourcePos: Position,
  targetPos: Position,
  nodes: EntityNode[],
  edges: Edge[],
  compactMode = false,
): EdgeRoutingMeta {
  const isSelfLoop = sourceId === targetId;

  const boxMap = new Map<string, NodeBox>();
  for (const n of nodes) {
    const dims = estimateNodeDimensions(n, compactMode);
    boxMap.set(n.id, {
      id: n.id,
      x: n.position.x,
      y: n.position.y,
      width: dims.width,
      height: dims.height,
    });
  }

  // 1. Parallel edges between the same unordered node pair
  const pairA = sourceId <= targetId ? sourceId : targetId;
  const pairB = sourceId <= targetId ? targetId : sourceId;
  const pairDirection: 1 | -1 = sourceId <= targetId ? 1 : -1;

  const samePairEdges = edges.filter(
    (e) =>
      (e.source === pairA && e.target === pairB) ||
      (e.source === pairB && e.target === pairA),
  );
  const parallelCount = Math.max(1, samePairEdges.length);
  const parallelIndex = Math.max(
    0,
    samePairEdges.findIndex((e) => e.id === edgeId),
  );
  const parallelOffset =
    parallelCount > 1 ? Math.round((parallelIndex - (parallelCount - 1) / 2) * 34) : 0;

  // 2. Port spreading on each node side (grouping both outgoing and incoming attachments)
  const computeSideSpread = (
    nodeId: string,
    side: HandleSide,
    end: 's' | 't',
  ): { offset: number; rank: number; count: number } => {
    const nodeBox = boxMap.get(nodeId);
    if (!nodeBox) return { offset: 0, rank: 0, count: 1 };

    const isVerticalSide = side === 'left' || side === 'right';

    type Attachment = {
      key: string;
      otherCoord: number;
      edgeId: string;
    };

    const attachments: Attachment[] = [];
    for (const e of edges) {
      const eSourceSide = normalizeHandleId(e.sourceHandle) ?? 'right';
      const eTargetSide = normalizeHandleId(e.targetHandle) ?? 'left';

      if (e.source === nodeId && eSourceSide === side) {
        const other = boxMap.get(e.target);
        const otherCoord = other
          ? isVerticalSide
            ? other.y + other.height / 2
            : other.x + other.width / 2
          : 0;
        attachments.push({ key: `${e.id}:s`, otherCoord, edgeId: e.id });
      }
      if (e.target === nodeId && eTargetSide === side) {
        const other = boxMap.get(e.source);
        const otherCoord = other
          ? isVerticalSide
            ? other.y + other.height / 2
            : other.x + other.width / 2
          : 0;
        attachments.push({ key: `${e.id}:t`, otherCoord, edgeId: e.id });
      }
    }

    if (attachments.length <= 1) return { offset: 0, rank: 0, count: 1 };

    attachments.sort((a, b) => {
      if (Math.abs(a.otherCoord - b.otherCoord) > 1) {
        return a.otherCoord - b.otherCoord;
      }
      return a.key.localeCompare(b.key);
    });

    const targetKey = `${edgeId}:${end}`;
    let idx = attachments.findIndex((a) => a.key === targetKey);
    if (idx === -1) {
      idx = attachments.findIndex((a) => a.edgeId === edgeId);
    }
    if (idx === -1) return { offset: 0, rank: 0, count: attachments.length };

    const spanLength = isVerticalSide ? nodeBox.height : nodeBox.width;
    const usableSpan = Math.max(28, spanLength - 76);
    const maxStep = 24;
    const step = Math.min(maxStep, usableSpan / Math.max(1, attachments.length - 1));
    const centeredIndex = idx - (attachments.length - 1) / 2;
    return {
      offset: Math.round(centeredIndex * step),
      rank: centeredIndex,
      count: attachments.length,
    };
  };

  const sSide = sideFromPosition(sourcePos, 'right');
  const tSide = sideFromPosition(targetPos, 'left');

  const sourceSpread = isSelfLoop
    ? { offset: 0, rank: 0, count: 1 }
    : computeSideSpread(sourceId, sSide, 's');
  const targetSpread = isSelfLoop
    ? { offset: 0, rank: 0, count: 1 }
    : computeSideSpread(targetId, tSide, 't');

  // Spread the shared channel spine so edges fanning from a hub don't draw on top of each other
  const channelRank =
    sourceSpread.count >= targetSpread.count ? sourceSpread.rank : targetSpread.rank;
  const bendOffset = parallelCount > 1 ? parallelOffset : Math.round(channelRank * 16);
  const stepOffset = Math.max(22, 26 + Math.round(Math.abs(channelRank) * 4));

  return {
    parallelIndex,
    parallelCount,
    parallelOffset,
    pairDirection,
    sourcePortOffset: sourceSpread.offset,
    targetPortOffset: targetSpread.offset,
    bendOffset,
    stepOffset,
    isSelfLoop,
  };
}
