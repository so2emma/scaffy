import type { CSSProperties } from 'react';
import { create } from 'zustand';
import {
  Connection,
  Edge,
  EdgeChange,
  Node,
  NodeChange,
  addEdge,
  applyEdgeChanges,
  applyNodeChanges,
} from '@xyflow/react';
import { getDefaultFeaturesForFramework } from '../constants/frameworkFeatures';
import {
  EdgeRoutingStyle,
  LayoutDirection,
  assignOptimalHandles,
  findNextSpawnPosition,
  layoutDiagramGraph,
  normalizeHandleId,
} from '../utils/diagramLayout';
import useWorkflowStore from './useWorkflowStore';
import { useToastStore } from '../hooks/useToast';
import { erdEntitiesFromGraph } from '../workflow/codegen/download';

export interface ValidationError {
  type: string;
  target: string;
  property?: string;
  message: string;
}

// The API uses a display label for missing names. Keep it distinct from a real entity named Unknown.
export function entityErrorTarget(error: ValidationError) {
  return error.target === 'Unknown' && error.message === 'Entity name is missing' ? '' : error.target;
}

export interface ValidationConfig {
  required: boolean;
  minSize: number | null;
  maxSize: number | null;
  email: boolean;
}

export interface Attribute {
  id?: string;
  name: string;
  type: string;
  enumValues?: string[];
  primaryKey: boolean;
  nullable: boolean;
  unique: boolean;
  defaultValue: string | null;
  validation?: ValidationConfig;
}

export interface EntityData extends Record<string, unknown> {
  name: string;
  tableName: string;
  softDelete?: boolean;
  attributes: Attribute[];
}

export interface RelationshipConfig extends Record<string, unknown> {
  type: 'ONE_TO_ONE' | 'ONE_TO_MANY' | 'MANY_TO_ONE' | 'MANY_TO_MANY';
  fromField: string;
  toField: string;
  fromNullable: boolean;
  toNullable: boolean;
  cascade: string[];
  joinTable: string | null;
}

export interface DiagramSchemaExport {
  projectName: string;
  basePackage: string;
  targetFramework: string;
  enabledFeatures: Record<string, boolean>;
  openApiSupport: boolean;
  generateTestStubs: boolean;
  flywayMigration: boolean;
  entities: Array<{
    name: string;
    tableName: string | undefined;
    softDelete: boolean;
    attributes: Array<{
      name: string;
      type: string;
      enumValues: string[] | undefined;
      primaryKey: boolean;
      nullable: boolean;
      unique: boolean;
      defaultValue: string | null;
      validation: ValidationConfig | undefined;
    }>;
  }>;
  relationships: Array<{
    from: string;
    to: string;
    type: RelationshipConfig['type'];
    fromField: string;
    toField: string | null;
    fromNullable: boolean;
    toNullable: boolean;
    cascade: string[];
    joinTable: string | null;
  }>;
}

export type EntityNode = Node<EntityData>;
export type InspectorTab = 'entity' | 'relationship' | 'details';

type UnknownRecord = Record<string, unknown>;
const isRecord = (val: unknown): val is UnknownRecord =>
  Boolean(val) && typeof val === 'object' && !Array.isArray(val);

let attrIdCounter = 0;
export const createAttrId = (): string => {
  attrIdCounter += 1;
  return `attr_${Date.now().toString(36)}_${attrIdCounter}`;
};

// Coalesce rapid keystroke mutations in the same field into a single undo snapshot
const EDIT_COALESCE_WINDOW_MS = 1200;
let lastEditKey: string | null = null;
let lastEditTimestamp = 0;

// Track live ERD -> Workflow rename sync across keystrokes (survives clearing the input before typing)
const syncedEntityNameByNode = new Map<string, string>();
const syncedAttrNameByKey = new Map<string, string>();
let pendingSyncSummary: { label: string; count: number } | null = null;

const resetEditCoalescing = () => {
  lastEditKey = null;
  lastEditTimestamp = 0;
};

const normalizeAttribute = (raw: unknown): Attribute => {
  const attr = isRecord(raw) ? raw : {};
  const enumValues = Array.isArray(attr.enumValues)
    ? attr.enumValues.filter((v): v is string => typeof v === 'string')
    : undefined;
  const validation = isRecord(attr.validation)
    ? (attr.validation as unknown as ValidationConfig)
    : undefined;

  return {
    id: typeof attr.id === 'string' && attr.id.trim() ? attr.id : createAttrId(),
    name: typeof attr.name === 'string' ? attr.name : '',
    type: typeof attr.type === 'string' && attr.type ? attr.type : 'String',
    enumValues: attr.type === 'Enum' || enumValues ? enumValues : undefined,
    primaryKey: !!attr.primaryKey,
    nullable: attr.nullable !== false,
    unique: !!attr.unique,
    defaultValue: typeof attr.defaultValue === 'string' ? attr.defaultValue : null,
    validation,
  };
};

const buildGraphFromEntities = (
  entities: unknown[],
  relationships: unknown[],
): {
  nodes: EntityNode[];
  edges: Edge[];
  needsAutoLayout: boolean;
} => {
  const nodes: EntityNode[] = entities.map((rawEntity, index) => {
    const entity = isRecord(rawEntity) ? rawEntity : {};
    const x = 50 + (index % 3) * 440;
    const y = 50 + Math.floor(index / 3) * 380;
    const name =
      typeof entity.name === 'string' && entity.name.trim()
        ? entity.name
        : `Entity${index + 1}`;
    const attributes = Array.isArray(entity.attributes)
      ? entity.attributes.map(normalizeAttribute)
      : [];

    return {
      id: `entity_${name.toLowerCase()}`,
      type: 'entityNode',
      position: { x, y },
      data: {
        name,
        tableName: typeof entity.tableName === 'string' ? entity.tableName : '',
        softDelete: !!entity.softDelete,
        attributes,
      },
    };
  });

  const nodeIdSet = new Set(nodes.map((n) => n.id));
  const edges: Edge[] = (Array.isArray(relationships) ? relationships : [])
    .filter((rel): rel is UnknownRecord => isRecord(rel) && typeof rel.from === 'string' && typeof rel.to === 'string')
    .map((rel, index) => ({
      rel,
      index,
      sourceId: `entity_${String(rel.from).toLowerCase()}`,
      targetId: `entity_${String(rel.to).toLowerCase()}`,
    }))
    .filter(({ sourceId, targetId }) => nodeIdSet.has(sourceId) && nodeIdSet.has(targetId))
    .map(({ rel, index, sourceId, targetId }) => ({
      id: `edge_imported_${index}_${Date.now()}`,
      source: sourceId,
      target: targetId,
      type: 'relationship',
      animated: false,
      data: {
        type: (typeof rel.type === 'string' ? rel.type : 'MANY_TO_ONE') as RelationshipConfig['type'],
        fromField: typeof rel.fromField === 'string' ? rel.fromField : '',
        toField: typeof rel.toField === 'string' ? rel.toField : '',
        fromNullable: rel.fromNullable !== false,
        toNullable: rel.toNullable !== false,
        cascade: Array.isArray(rel.cascade)
          ? rel.cascade.filter((c): c is string => typeof c === 'string')
          : ['PERSIST', 'MERGE'],
        joinTable: typeof rel.joinTable === 'string' ? rel.joinTable : null,
      },
      style: { strokeWidth: 2 },
    }));

  return { nodes, edges, needsAutoLayout: true };
};

const buildGraphFromNodes = (
  rawNodes: unknown[],
  rawEdges: unknown[],
): {
  nodes: EntityNode[];
  edges: Edge[];
  needsAutoLayout: boolean;
} => {
  let missingPosition = false;
  const nodes: EntityNode[] = rawNodes.map((rawNode, index) => {
    const node = isRecord(rawNode) ? rawNode : {};
    const pos = isRecord(node.position) ? node.position : null;
    const fallbackX = 50 + (index % 3) * 440;
    const fallbackY = 50 + Math.floor(index / 3) * 380;
    const hasValidPos =
      pos !== null &&
      typeof pos.x === 'number' &&
      Number.isFinite(pos.x) &&
      typeof pos.y === 'number' &&
      Number.isFinite(pos.y);
    if (!hasValidPos) missingPosition = true;

    const data = isRecord(node.data) ? node.data : node;
    const name =
      typeof data.name === 'string' && data.name.trim() ? data.name : `Entity${index + 1}`;
    const id =
      typeof node.id === 'string' && node.id.trim()
        ? node.id
        : `entity_${name.toLowerCase()}_${index}`;
    const attributes = Array.isArray(data.attributes)
      ? data.attributes.map(normalizeAttribute)
      : [];

    return {
      id,
      type: 'entityNode',
      position: {
        x: hasValidPos && pos ? (pos.x as number) : fallbackX,
        y: hasValidPos && pos ? (pos.y as number) : fallbackY,
      },
      data: {
        name,
        tableName: typeof data.tableName === 'string' ? data.tableName : '',
        softDelete: !!data.softDelete,
        attributes,
      },
    };
  });

  const nodeIdSet = new Set(nodes.map((n) => n.id));
  const rawBuiltEdges: Edge[] = (Array.isArray(rawEdges) ? rawEdges : [])
    .filter(
      (edge): edge is UnknownRecord =>
        isRecord(edge) &&
        typeof edge.source === 'string' &&
        typeof edge.target === 'string' &&
        nodeIdSet.has(edge.source) &&
        nodeIdSet.has(edge.target),
    )
    .map((edge, index) => {
      const normalizedSourceHandle = normalizeHandleId(
        typeof edge.sourceHandle === 'string' ? edge.sourceHandle : undefined,
      );
      const normalizedTargetHandle = normalizeHandleId(
        typeof edge.targetHandle === 'string' ? edge.targetHandle : undefined,
      );
      const edgeData = isRecord(edge.data) ? edge.data : {};
      return {
        id:
          typeof edge.id === 'string' && edge.id.trim()
            ? edge.id
            : `edge_imported_${index}_${Date.now()}`,
        source: edge.source as string,
        target: edge.target as string,
        ...(normalizedSourceHandle ? { sourceHandle: normalizedSourceHandle } : {}),
        ...(normalizedTargetHandle ? { targetHandle: normalizedTargetHandle } : {}),
        type: edge.type === 'smoothstep' ? 'smoothstep' : 'relationship',
        animated: false,
        data: {
          type: (typeof edgeData.type === 'string'
            ? edgeData.type
            : 'ONE_TO_MANY') as RelationshipConfig['type'],
          fromField: typeof edgeData.fromField === 'string' ? edgeData.fromField : '',
          toField: typeof edgeData.toField === 'string' ? edgeData.toField : '',
          fromNullable: edgeData.fromNullable !== false,
          toNullable: edgeData.toNullable !== false,
          cascade: Array.isArray(edgeData.cascade)
            ? edgeData.cascade.filter((c): c is string => typeof c === 'string')
            : ['PERSIST', 'MERGE'],
          joinTable: typeof edgeData.joinTable === 'string' ? edgeData.joinTable : null,
        },
        style: isRecord(edge.style) ? (edge.style as CSSProperties) : { strokeWidth: 2 },
      };
    });

  // Assign optimal handles for edges that don't specify them yet
  const edgesNeedingHandles = rawBuiltEdges.some((e) => !e.sourceHandle || !e.targetHandle);
  const edges = edgesNeedingHandles
    ? assignOptimalHandles(nodes, rawBuiltEdges, false, undefined, true)
    : rawBuiltEdges;

  return { nodes, edges, needsAutoLayout: missingPosition };
};

const getUniqueEntityName = (nodes: EntityNode[], baseName: string): string => {
  const existing = new Set(nodes.map((n) => n.data.name.toLowerCase()));
  if (!existing.has(baseName.toLowerCase())) return baseName;
  let suffix = 2;
  while (existing.has(`${baseName}${suffix}`.toLowerCase())) {
    suffix += 1;
  }
  return `${baseName}${suffix}`;
};

interface DiagramState {
  projectName: string;
  basePackage: string;
  nodes: EntityNode[];
  edges: Edge[];
  selectedNodeId: string | null;
  selectedEdgeId: string | null;
  hoveredNodeId: string | null;
  hoveredEdgeId: string | null;
  inspectorOpen: boolean;
  inspectorTab: InspectorTab;
  edgeRoutingStyle: EdgeRoutingStyle;
  layoutDirection: LayoutDirection;
  compactMode: boolean;
  focusRequest: { nodeId: string; nonce: number } | null;
  importVersion: number;
  layoutVersion: number;
  theme: 'light' | 'dark';
  enabledFeatures: Record<string, boolean>;
  targetFramework: string;
  validationErrors: ValidationError[];
  setValidationErrors: (errors: ValidationError[]) => void;

  // History State
  past: Array<{ nodes: EntityNode[]; edges: Edge[] }>;
  future: Array<{ nodes: EntityNode[]; edges: Edge[] }>;

  setProjectName: (name: string) => void;
  setBasePackage: (pkg: string) => void;
  setTargetFramework: (framework: string) => void;
  toggleFeature: (featureId: string) => void;
  setFeature: (featureId: string, value: boolean) => void;
  isFeatureEnabled: (featureId: string) => boolean;

  addEntity: (name?: string, x?: number, y?: number) => void;
  duplicateEntity: (nodeId: string) => void;
  updateEntityName: (nodeId: string, name: string) => void;
  updateEntityTableName: (nodeId: string, tableName: string) => void;
  updateEntitySoftDelete: (nodeId: string, enabled: boolean) => void;
  removeEntity: (nodeId: string) => void;

  addAttribute: (nodeId: string) => void;
  addFieldToEntity: (entityName: string, attr: Partial<Attribute> & { name: string }) => boolean;
  markPrimaryKeyOnEntity: (entityName: string) => boolean;
  updateAttribute: (nodeId: string, attrIndex: number, updated: Partial<Attribute>) => void;
  updateAttributeValidation: (
    nodeId: string,
    attrIndex: number,
    validation: Partial<ValidationConfig>,
  ) => void;
  moveAttribute: (nodeId: string, fromIndex: number, toIndex: number) => void;
  removeAttribute: (nodeId: string, attrIndex: number) => void;

  onNodesChange: (changes: NodeChange[]) => void;
  onEdgesChange: (changes: EdgeChange[]) => void;
  onConnect: (connection: Connection) => void;
  addRelationship: (
    sourceId: string,
    targetId: string,
    type?: RelationshipConfig['type'],
  ) => void;

  setSelectedNodeId: (nodeId: string | null, openInspector?: boolean) => void;
  setSelectedEdgeId: (edgeId: string | null, openInspector?: boolean) => void;
  setHoveredNodeId: (nodeId: string | null) => void;
  setHoveredEdgeId: (edgeId: string | null) => void;
  setInspectorOpen: (open: boolean) => void;
  setInspectorTab: (tab: InspectorTab) => void;
  toggleDetailsInspector: () => void;
  focusEntity: (nodeId: string, openInspector?: boolean) => void;
  focusValidationTarget: (targetName: string) => void;
  setEdgeRoutingStyle: (style: EdgeRoutingStyle) => void;
  setLayoutDirection: (direction: LayoutDirection) => void;
  toggleCompactMode: () => void;
  recomputeEdgeHandles: (nodeIds?: string[]) => void;

  updateRelationship: (edgeId: string, config: Partial<RelationshipConfig>) => void;
  removeRelationship: (edgeId: string) => void;

  getDiagramSchema: () => DiagramSchemaExport;
  toggleTheme: () => void;

  // History & Layout Actions
  takeSnapshot: () => void;
  commitEditSession: () => void;
  undo: () => void;
  redo: () => void;
  autoLayout: (options?: {
    direction?: LayoutDirection;
    ignoreMeasured?: boolean;
    skipSnapshot?: boolean;
  }) => void;
  importDiagram: (schema: unknown) => void;
}

export const useDiagramStore = create<DiagramState>((set, get) => {
  const takeCoalescedSnapshot = (editKey: string) => {
    const now = Date.now();
    if (lastEditKey === editKey && now - lastEditTimestamp < EDIT_COALESCE_WINDOW_MS) {
      lastEditTimestamp = now;
      return;
    }
    get().takeSnapshot();
    lastEditKey = editKey;
    lastEditTimestamp = now;
  };

  const syncServicesWithCurrentErd = () => {
    const cur = get();
    useWorkflowStore.getState().syncEntitiesToServices(erdEntitiesFromGraph(cur.nodes, cur.edges));
  };

  return {
    projectName: 'MyProject',
    basePackage: 'com.example.project',
    nodes: [],
    edges: [],
    selectedNodeId: null,
    selectedEdgeId: null,
    hoveredNodeId: null,
    hoveredEdgeId: null,
    inspectorOpen: false,
    inspectorTab: 'details',
    edgeRoutingStyle: 'orthogonal',
    layoutDirection: 'LR',
    compactMode: false,
    focusRequest: null,
    importVersion: 0,
    layoutVersion: 0,
    theme: 'dark',
    enabledFeatures: getDefaultFeaturesForFramework('SPRING_BOOT'),
    targetFramework: 'SPRING_BOOT',
    validationErrors: [],
    setValidationErrors: (validationErrors) => set({ validationErrors }),

    past: [],
    future: [],

    setProjectName: (projectName) => set({ projectName }),
    setBasePackage: (basePackage) => set({ basePackage }),
    setTargetFramework: (targetFramework) =>
      set({
        targetFramework,
        enabledFeatures: getDefaultFeaturesForFramework(targetFramework),
      }),
    toggleFeature: (featureId) =>
      set((state) => ({
        enabledFeatures: {
          ...state.enabledFeatures,
          [featureId]: !state.enabledFeatures[featureId],
        },
      })),
    setFeature: (featureId, value) =>
      set((state) => ({
        enabledFeatures: {
          ...state.enabledFeatures,
          [featureId]: value,
        },
      })),
    isFeatureEnabled: (featureId) => {
      return !!get().enabledFeatures[featureId];
    },
    toggleTheme: () =>
      set((state) => ({ theme: state.theme === 'light' ? 'dark' : 'light' })),

    takeSnapshot: () => {
      resetEditCoalescing();
      const { nodes, edges, past } = get();
      const snapshot = {
        nodes: JSON.parse(JSON.stringify(nodes)),
        edges: JSON.parse(JSON.stringify(edges)),
      };
      const newPast = [...past, snapshot];
      if (newPast.length > 50) newPast.shift();
      set({ past: newPast, future: [] });
    },

    commitEditSession: () => {
      resetEditCoalescing();
      if (pendingSyncSummary && pendingSyncSummary.count > 0) {
        const { label, count } = pendingSyncSummary;
        pendingSyncSummary = null;
        useToastStore
          .getState()
          .showToast(`Synced ${count} service reference${count === 1 ? '' : 's'} to ${label}`, 'info');
      }
    },

    undo: () => {
      resetEditCoalescing();
      set((state) => {
        if (state.past.length === 0) return {};
        const previous = state.past[state.past.length - 1];
        const newPast = state.past.slice(0, state.past.length - 1);
        const keepEdge =
          state.selectedEdgeId && previous.edges.some((e) => e.id === state.selectedEdgeId)
            ? state.selectedEdgeId
            : null;
        const keepNode =
          state.selectedNodeId && previous.nodes.some((n) => n.id === state.selectedNodeId)
            ? state.selectedNodeId
            : null;
        return {
          past: newPast,
          future: [{ nodes: state.nodes, edges: state.edges }, ...state.future],
          nodes: previous.nodes,
          edges: previous.edges,
          selectedEdgeId: keepEdge,
          selectedNodeId: keepNode,
        };
      });
      syncServicesWithCurrentErd();
    },

    redo: () => {
      resetEditCoalescing();
      set((state) => {
        if (state.future.length === 0) return {};
        const next = state.future[0];
        const newFuture = state.future.slice(1);
        const keepEdge =
          state.selectedEdgeId && next.edges.some((e) => e.id === state.selectedEdgeId)
            ? state.selectedEdgeId
            : null;
        const keepNode =
          state.selectedNodeId && next.nodes.some((n) => n.id === state.selectedNodeId)
            ? state.selectedNodeId
            : null;
        return {
          past: [...state.past, { nodes: state.nodes, edges: state.edges }],
          future: newFuture,
          nodes: next.nodes,
          edges: next.edges,
          selectedEdgeId: keepEdge,
          selectedNodeId: keepNode,
        };
      });
      syncServicesWithCurrentErd();
    },

    autoLayout: (options) => {
      const state = get();
      if (state.nodes.length === 0) return;
      if (!options?.skipSnapshot) {
        get().takeSnapshot();
      }
      const direction = options?.direction ?? state.layoutDirection;
      const { nodes: layoutedNodes, edges: layoutedEdges } = layoutDiagramGraph(
        state.nodes,
        state.edges,
        {
          direction,
          compactMode: state.compactMode,
          ignoreMeasured: options?.ignoreMeasured ?? false,
        },
      );

      set((prev) => ({
        nodes: layoutedNodes,
        edges: layoutedEdges,
        layoutDirection: direction,
        layoutVersion: prev.layoutVersion + 1,
      }));
    },

    recomputeEdgeHandles: (nodeIds) => {
      const state = get();
      if (state.edges.length === 0) return;
      const filterSet = nodeIds && nodeIds.length > 0 ? new Set(nodeIds) : undefined;
      const updatedEdges = assignOptimalHandles(
        state.nodes,
        state.edges,
        state.compactMode,
        filterSet,
      );
      if (updatedEdges !== state.edges) {
        set({ edges: updatedEdges });
      }
    },

    importDiagram: (rawSchema) => {
      resetEditCoalescing();
      if (!isRecord(rawSchema)) {
        throw new Error('Invalid diagram file format.');
      }
      const schema = rawSchema;

      const hasNodes = Array.isArray(schema.nodes);
      const hasEntities = Array.isArray(schema.entities);
      if (!hasNodes && !hasEntities) {
        throw new Error('Invalid diagram file: expected an "entities" or "nodes" array.');
      }

      const rawNodes = hasNodes ? (schema.nodes as unknown[]) : [];
      const rawEdges = Array.isArray(schema.edges) ? (schema.edges as unknown[]) : [];
      const rawEntities = hasEntities ? (schema.entities as unknown[]) : [];
      const rawRels = Array.isArray(schema.relationships)
        ? (schema.relationships as unknown[])
        : [];

      const { nodes, edges, needsAutoLayout } =
        hasNodes && (rawNodes.length > 0 || !hasEntities)
          ? buildGraphFromNodes(rawNodes, rawEdges)
          : buildGraphFromEntities(rawEntities, rawRels);

      const framework =
        typeof schema.targetFramework === 'string' && schema.targetFramework
          ? schema.targetFramework
          : 'SPRING_BOOT';

      let enabledFeatures: Record<string, boolean>;
      if (isRecord(schema.enabledFeatures)) {
        const importedFeatures: Record<string, boolean> = {};
        for (const [k, v] of Object.entries(schema.enabledFeatures)) {
          importedFeatures[k] = Boolean(v);
        }
        enabledFeatures = {
          ...getDefaultFeaturesForFramework(framework),
          ...importedFeatures,
        };
      } else {
        enabledFeatures = getDefaultFeaturesForFramework(framework);
        if (schema.openApiSupport !== undefined)
          enabledFeatures['openApi'] = !!schema.openApiSupport;
        if (schema.generateTestStubs !== undefined)
          enabledFeatures['mockitoTests'] = !!schema.generateTestStubs;
        if (schema.flywayMigration !== undefined)
          enabledFeatures['flywayMigration'] = !!schema.flywayMigration;
      }

      set((state) => ({
        projectName:
          typeof schema.projectName === 'string' && schema.projectName
            ? schema.projectName
            : 'MyProject',
        basePackage:
          typeof schema.basePackage === 'string' && schema.basePackage
            ? schema.basePackage
            : 'com.example.project',
        targetFramework: framework,
        enabledFeatures,
        nodes,
        edges,
        selectedNodeId: null,
        selectedEdgeId: null,
        hoveredNodeId: null,
        hoveredEdgeId: null,
        importVersion: state.importVersion + 1,
        past: [],
        future: [],
      }));

      if (needsAutoLayout && nodes.length > 0) {
        get().autoLayout({ ignoreMeasured: true, skipSnapshot: true });
        set({ past: [], future: [] });
      }
      syncServicesWithCurrentErd();
    },

    addEntity: (name = 'NewEntity', x, y) => {
      get().takeSnapshot();
      const state = get();
      const uniqueName = getUniqueEntityName(state.nodes, name);

      let position: { x: number; y: number };
      if (typeof x === 'number' && typeof y === 'number') {
        // Avoid piling on top of an existing node at the exact same spot
        const collides = state.nodes.some(
          (n) => Math.abs(n.position.x - x) < 40 && Math.abs(n.position.y - y) < 40,
        );
        position = collides ? findNextSpawnPosition(state.nodes, state.compactMode) : { x, y };
      } else {
        position = findNextSpawnPosition(state.nodes, state.compactMode);
      }

      const id = `entity_${Date.now()}_${Math.floor(Math.random() * 1000)}`;
      const newEntity: EntityNode = {
        id,
        type: 'entityNode',
        position,
        selected: true,
        data: {
          name: uniqueName,
          tableName: '',
          attributes: [
            {
              id: createAttrId(),
              name: 'id',
              type: 'Long',
              primaryKey: true,
              nullable: false,
              unique: true,
              defaultValue: null,
            },
          ],
        },
      };
      set((prev) => ({
        nodes: [...prev.nodes.map((n) => ({ ...n, selected: false })), newEntity],
        selectedNodeId: id,
        selectedEdgeId: null,
        inspectorOpen: true,
        inspectorTab: 'entity',
        focusRequest: { nodeId: id, nonce: Date.now() },
      }));
      syncServicesWithCurrentErd();
    },

    duplicateEntity: (nodeId) => {
      const state = get();
      const source = state.nodes.find((n) => n.id === nodeId);
      if (!source) return;
      get().takeSnapshot();

      const uniqueName = getUniqueEntityName(state.nodes, `${source.data.name}Copy`);
      const position = findNextSpawnPosition(state.nodes, state.compactMode);
      const id = `entity_${Date.now()}_${Math.floor(Math.random() * 1000)}`;
      const clonedAttrs = source.data.attributes.map((a) => ({
        ...a,
        id: createAttrId(),
        enumValues: a.enumValues ? [...a.enumValues] : undefined,
        validation: a.validation ? { ...a.validation } : undefined,
      }));

      const duplicate: EntityNode = {
        id,
        type: 'entityNode',
        position,
        selected: true,
        data: {
          name: uniqueName,
          tableName: source.data.tableName ? `${source.data.tableName}_copy` : '',
          softDelete: !!source.data.softDelete,
          attributes: clonedAttrs,
        },
      };

      set((prev) => ({
        nodes: [...prev.nodes.map((n) => ({ ...n, selected: false })), duplicate],
        selectedNodeId: id,
        selectedEdgeId: null,
        inspectorOpen: true,
        inspectorTab: 'entity',
        focusRequest: { nodeId: id, nonce: Date.now() },
      }));
      syncServicesWithCurrentErd();
    },

    updateEntityName: (nodeId, name) => {
      const prevNode = get().nodes.find((n) => n.id === nodeId);
      const prevNonEmpty = syncedEntityNameByNode.get(nodeId) ?? prevNode?.data.name?.trim() ?? '';
      if (prevNonEmpty && !syncedEntityNameByNode.has(nodeId)) {
        syncedEntityNameByNode.set(nodeId, prevNonEmpty);
      }
      takeCoalescedSnapshot(`entityName:${nodeId}`);
      set((state) => ({
        nodes: state.nodes.map((node) =>
          node.id === nodeId ? { ...node, data: { ...node.data, name } } : node,
        ),
      }));
      const nextTrimmed = name.trim();
      if (nextTrimmed && prevNonEmpty && prevNonEmpty !== nextTrimmed) {
        const wfState = useWorkflowStore.getState();
        const hadCustomLogic =
          wfState.workflows.some((w) => w.customized || !w.crudRole) ||
          wfState.stateMachines.some((sm) => sm.entity === prevNonEmpty);
        const updated = wfState.syncEntityRename(prevNonEmpty, nextTrimmed);
        syncedEntityNameByNode.set(nodeId, nextTrimmed);
        if (updated > 0 && hadCustomLogic) {
          pendingSyncSummary = {
            label: nextTrimmed,
            count: (pendingSyncSummary?.label === nextTrimmed ? pendingSyncSummary.count : 0) + updated,
          };
        }
      }
    },

    updateEntityTableName: (nodeId, tableName) => {
      takeCoalescedSnapshot(`tableName:${nodeId}`);
      set((state) => ({
        nodes: state.nodes.map((node) =>
          node.id === nodeId ? { ...node, data: { ...node.data, tableName } } : node,
        ),
      }));
    },

    updateEntitySoftDelete: (nodeId, softDelete) => {
      get().takeSnapshot();
      set((state) => ({
        nodes: state.nodes.map((node) =>
          node.id === nodeId ? { ...node, data: { ...node.data, softDelete } } : node,
        ),
      }));
      syncServicesWithCurrentErd();
    },

    removeEntity: (nodeId) => {
      get().takeSnapshot();
      set((state) => {
        const remainingEdges = state.edges.filter(
          (edge) => edge.source !== nodeId && edge.target !== nodeId,
        );
        const removedSelectedEdge =
          state.selectedEdgeId !== null &&
          !remainingEdges.some((e) => e.id === state.selectedEdgeId);
        const removedSelectedNode = state.selectedNodeId === nodeId;
        return {
          nodes: state.nodes.filter((node) => node.id !== nodeId),
          edges: remainingEdges,
          selectedNodeId: removedSelectedNode ? null : state.selectedNodeId,
          selectedEdgeId: removedSelectedEdge ? null : state.selectedEdgeId,
          inspectorTab:
            removedSelectedNode && state.inspectorTab === 'entity'
              ? 'details'
              : removedSelectedEdge && state.inspectorTab === 'relationship'
                ? 'details'
                : state.inspectorTab,
        };
      });
      syncServicesWithCurrentErd();
    },

    addAttribute: (nodeId) => {
      get().takeSnapshot();
      set((state) => ({
        nodes: state.nodes.map((node) => {
          if (node.id === nodeId) {
            const defaultAttr: Attribute = {
              id: createAttrId(),
              name: `field${node.data.attributes.length}`,
              type: 'String',
              primaryKey: false,
              nullable: true,
              unique: false,
              defaultValue: null,
            };
            return {
              ...node,
              data: {
                ...node.data,
                attributes: [...node.data.attributes, defaultAttr],
              },
            };
          }
          return node;
        }),
      }));
    },

    addFieldToEntity: (entityName, attr) => {
      const target = get().nodes.find((n) => n.data.name === entityName);
      if (!target) return false;
      if (target.data.attributes.some((a) => a.name === attr.name)) return false;
      get().takeSnapshot();
      const newAttr: Attribute = {
        id: createAttrId(),
        name: attr.name,
        type: attr.type ?? 'String',
        enumValues: attr.type === 'Enum' ? attr.enumValues ?? ['PENDING', 'ACTIVE', 'COMPLETED'] : attr.enumValues,
        primaryKey: Boolean(attr.primaryKey),
        nullable: attr.primaryKey ? false : attr.nullable ?? true,
        unique: Boolean(attr.unique),
        defaultValue: attr.defaultValue ?? null,
        validation: attr.validation,
      };
      set((state) => ({
        nodes: state.nodes.map((n) =>
          n.id === target.id
            ? { ...n, data: { ...n.data, attributes: [...n.data.attributes, newAttr] } }
            : n,
        ),
      }));
      return true;
    },

    markPrimaryKeyOnEntity: (entityName) => {
      const target = get().nodes.find((n) => n.data.name === entityName);
      if (!target) return false;
      get().takeSnapshot();
      set((state) => ({
        nodes: state.nodes.map((n) => {
          if (n.id !== target.id) return n;
          if (n.data.attributes.length === 0) {
            return {
              ...n,
              data: {
                ...n.data,
                attributes: [
                  {
                    id: createAttrId(),
                    name: 'id',
                    type: 'Long',
                    primaryKey: true,
                    nullable: false,
                    unique: true,
                    defaultValue: null,
                  },
                ],
              },
            };
          }
          const idIdx = n.data.attributes.findIndex((a) => a.name.toLowerCase() === 'id');
          const pkIdx = idIdx >= 0 ? idIdx : 0;
          return {
            ...n,
            data: {
              ...n.data,
              attributes: n.data.attributes.map((a, idx) =>
                idx === pkIdx ? { ...a, primaryKey: true, nullable: false } : a,
              ),
            },
          };
        }),
      }));
      syncServicesWithCurrentErd();
      return true;
    },

    updateAttribute: (nodeId, attrIndex, updated) => {
      const prevState = get();
      const prevNode = prevState.nodes.find((n) => n.id === nodeId);
      const prevAttr = prevNode?.data.attributes[attrIndex];
      const attrSyncKey = prevAttr ? `${nodeId}:${prevAttr.id ?? attrIndex}` : null;
      const prevAttrName = attrSyncKey
        ? syncedAttrNameByKey.get(attrSyncKey) ?? prevAttr?.name?.trim() ?? ''
        : '';
      if (attrSyncKey && prevAttrName && !syncedAttrNameByKey.has(attrSyncKey)) {
        syncedAttrNameByKey.set(attrSyncKey, prevAttrName);
      }

      const isTextEdit =
        'name' in updated || 'enumValues' in updated || 'defaultValue' in updated;
      if (isTextEdit) {
        const fieldKey = Object.keys(updated).sort().join(',');
        takeCoalescedSnapshot(`attr:${nodeId}:${attrIndex}:${fieldKey}`);
      } else {
        get().takeSnapshot();
      }
      set((state) => ({
        nodes: state.nodes.map((node) => {
          if (node.id === nodeId) {
            const attributes = [...node.data.attributes];
            if (!attributes[attrIndex]) return node;
            attributes[attrIndex] = { ...attributes[attrIndex], ...updated };
            if (updated.type && updated.type !== 'Enum') {
              delete attributes[attrIndex].enumValues;
            } else if (updated.type === 'Enum' && !attributes[attrIndex].enumValues) {
              attributes[attrIndex].enumValues = ['PENDING', 'APPROVED', 'CANCELLED'];
            }
            return {
              ...node,
              data: { ...node.data, attributes },
            };
          }
          return node;
        }),
      }));

      if (attrSyncKey && typeof updated.name === 'string' && prevNode?.data.name) {
        const nextField = updated.name.trim();
        if (nextField && prevAttrName && prevAttrName !== nextField) {
          const curState = get();
          const erdEntities = erdEntitiesFromGraph(curState.nodes, curState.edges);
          const count = useWorkflowStore
            .getState()
            .syncAttributeRename(prevNode.data.name, prevAttrName, nextField, erdEntities);
          syncedAttrNameByKey.set(attrSyncKey, nextField);
          if (count > 0) {
            const label = `${prevNode.data.name}.${nextField}`;
            pendingSyncSummary = {
              label,
              count: (pendingSyncSummary?.label === label ? pendingSyncSummary.count : 0) + count,
            };
          }
        }
      }
      if ('primaryKey' in updated || 'type' in updated) {
        syncServicesWithCurrentErd();
      }
    },

    updateAttributeValidation: (nodeId, attrIndex, validation) => {
      const isNumericEdit = 'minSize' in validation || 'maxSize' in validation;
      if (isNumericEdit) {
        const fieldKey = Object.keys(validation).sort().join(',');
        takeCoalescedSnapshot(`attrVal:${nodeId}:${attrIndex}:${fieldKey}`);
      } else {
        get().takeSnapshot();
      }
      set((state) => ({
        nodes: state.nodes.map((node) => {
          if (node.id !== nodeId) return node;
          const attributes = [...node.data.attributes];
          const attr = attributes[attrIndex];
          if (!attr) return node;
          const currentValidation = attr.validation || {
            required: false,
            minSize: null,
            maxSize: null,
            email: false,
          };
          attributes[attrIndex] = {
            ...attr,
            validation: { ...currentValidation, ...validation },
          };
          return { ...node, data: { ...node.data, attributes } };
        }),
      }));
    },

    moveAttribute: (nodeId, fromIndex, toIndex) => {
      if (fromIndex === toIndex || fromIndex < 0 || toIndex < 0) return;
      get().takeSnapshot();
      set((state) => ({
        nodes: state.nodes.map((node) => {
          if (node.id !== nodeId) return node;
          const attributes = [...node.data.attributes];
          if (fromIndex >= attributes.length || toIndex >= attributes.length) return node;
          const [moved] = attributes.splice(fromIndex, 1);
          attributes.splice(toIndex, 0, moved);
          return { ...node, data: { ...node.data, attributes } };
        }),
      }));
    },

    removeAttribute: (nodeId, attrIndex) => {
      get().takeSnapshot();
      set((state) => ({
        nodes: state.nodes.map((node) => {
          if (node.id === nodeId) {
            return {
              ...node,
              data: {
                ...node.data,
                attributes: node.data.attributes.filter((_, idx) => idx !== attrIndex),
              },
            };
          }
          return node;
        }),
      }));
    },

    onNodesChange: (changes) => {
      const hasRemovals = changes.some((c) => c.type === 'remove');
      set((state) => {
        const nextNodes = applyNodeChanges(
          changes as NodeChange<EntityNode>[],
          state.nodes,
        );
        const selectChanges = changes.filter((c) => c.type === 'select');
        if (selectChanges.length === 0) {
          return { nodes: nextNodes };
        }

        const newlySelected = nextNodes.find((n) => n.selected);
        if (newlySelected) {
          const selectionChanged = newlySelected.id !== state.selectedNodeId;
          return {
            nodes: nextNodes,
            selectedNodeId: newlySelected.id,
            selectedEdgeId: null,
            ...(selectionChanged
              ? { inspectorOpen: true, inspectorTab: 'entity' as InspectorTab }
              : {}),
          };
        }

        // All nodes deselected
        if (state.selectedNodeId !== null) {
          return {
            nodes: nextNodes,
            selectedNodeId: null,
            inspectorTab:
              state.inspectorTab === 'entity' ? ('details' as InspectorTab) : state.inspectorTab,
          };
        }

        return { nodes: nextNodes };
      });
      if (hasRemovals) {
        syncServicesWithCurrentErd();
      }
    },

    onEdgesChange: (changes) =>
      set((state) => ({
        edges: applyEdgeChanges(changes, state.edges),
      })),

    onConnect: (connection) => {
      get().takeSnapshot();
      set((state) => {
        const sourceNode = state.nodes.find((n) => n.id === connection.source);
        const targetNode = state.nodes.find((n) => n.id === connection.target);

        if (!sourceNode || !targetNode) return state;

        const fromField = targetNode.data.name.toLowerCase();
        const toField = sourceNode.data.name.toLowerCase() + 's';

        const defaultRelationConfig: RelationshipConfig = {
          type: 'ONE_TO_MANY',
          fromField,
          toField,
          fromNullable: true,
          toNullable: true,
          cascade: ['PERSIST', 'MERGE'],
          joinTable: null,
        };

        const sourceHandle = normalizeHandleId(connection.sourceHandle) ?? 'right';
        const targetHandle = normalizeHandleId(connection.targetHandle) ?? 'left';

        const newEdge: Edge = {
          ...connection,
          sourceHandle,
          targetHandle,
          id: `edge_${Date.now()}_${Math.floor(Math.random() * 1000)}`,
          type: 'relationship',
          animated: false,
          selected: true,
          data: defaultRelationConfig,
          style: { strokeWidth: 2 },
        };

        const nextEdges = addEdge(
          newEdge,
          state.edges.map((e) => ({ ...e, selected: false })),
        );

        return {
          nodes: state.nodes.map((n) => (n.selected ? { ...n, selected: false } : n)),
          edges: nextEdges,
          selectedNodeId: null,
          selectedEdgeId: newEdge.id,
          inspectorOpen: true,
          inspectorTab: 'relationship',
        };
      });
    },

    addRelationship: (sourceId, targetId, type = 'ONE_TO_MANY') => {
      const state = get();
      const sourceNode = state.nodes.find((n) => n.id === sourceId);
      const targetNode = state.nodes.find((n) => n.id === targetId);
      if (!sourceNode || !targetNode) return;

      get().takeSnapshot();

      const fromField =
        type === 'ONE_TO_MANY' || type === 'MANY_TO_MANY'
          ? `${targetNode.data.name.toLowerCase()}s`
          : targetNode.data.name.toLowerCase();
      const toField =
        type === 'MANY_TO_ONE' || type === 'MANY_TO_MANY'
          ? `${sourceNode.data.name.toLowerCase()}s`
          : sourceNode.data.name.toLowerCase();

      const config: RelationshipConfig = {
        type,
        fromField,
        toField,
        fromNullable: true,
        toNullable: true,
        cascade: ['PERSIST', 'MERGE'],
        joinTable:
          type === 'MANY_TO_MANY'
            ? `${sourceNode.data.name.toLowerCase()}_${targetNode.data.name.toLowerCase()}`
            : null,
      };

      const edgeId = `edge_${Date.now()}_${Math.floor(Math.random() * 1000)}`;
      const draftEdge: Edge = {
        id: edgeId,
        source: sourceId,
        target: targetId,
        type: 'relationship',
        animated: false,
        selected: true,
        data: config,
        style: { strokeWidth: 2 },
      };

      const withOptimalHandles = assignOptimalHandles(
        state.nodes,
        [...state.edges.map((e) => ({ ...e, selected: false })), draftEdge],
        state.compactMode,
        new Set([sourceId, targetId]),
      );

      set({
        nodes: state.nodes.map((n) => (n.selected ? { ...n, selected: false } : n)),
        edges: withOptimalHandles,
        selectedNodeId: null,
        selectedEdgeId: edgeId,
        inspectorOpen: true,
        inspectorTab: 'relationship',
      });
    },

    setSelectedNodeId: (selectedNodeId, openInspector = true) =>
      set((state) => ({
        selectedNodeId,
        selectedEdgeId: selectedNodeId ? null : state.selectedEdgeId,
        nodes: state.nodes.map((n) => ({ ...n, selected: n.id === selectedNodeId })),
        edges: selectedNodeId
          ? state.edges.map((e) => (e.selected ? { ...e, selected: false } : e))
          : state.edges,
        ...(selectedNodeId && openInspector
          ? { inspectorOpen: true, inspectorTab: 'entity' as InspectorTab }
          : {}),
        ...(!selectedNodeId && state.inspectorTab === 'entity'
          ? { inspectorTab: 'details' as InspectorTab }
          : {}),
      })),

    setSelectedEdgeId: (selectedEdgeId, openInspector = true) =>
      set((state) => ({
        selectedEdgeId,
        selectedNodeId: selectedEdgeId ? null : state.selectedNodeId,
        edges: state.edges.map((e) => ({ ...e, selected: e.id === selectedEdgeId })),
        nodes: selectedEdgeId
          ? state.nodes.map((n) => (n.selected ? { ...n, selected: false } : n))
          : state.nodes,
        ...(selectedEdgeId && openInspector
          ? { inspectorOpen: true, inspectorTab: 'relationship' as InspectorTab }
          : {}),
        ...(!selectedEdgeId && state.inspectorTab === 'relationship'
          ? { inspectorTab: 'details' as InspectorTab }
          : {}),
      })),

    setHoveredNodeId: (hoveredNodeId) => set({ hoveredNodeId }),
    setHoveredEdgeId: (hoveredEdgeId) => set({ hoveredEdgeId }),
    setInspectorOpen: (inspectorOpen) => set({ inspectorOpen }),
    setInspectorTab: (inspectorTab) => set({ inspectorTab, inspectorOpen: true }),

    toggleDetailsInspector: () =>
      set((state) => {
        if (state.inspectorOpen && state.inspectorTab === 'details') {
          return { inspectorOpen: false };
        }
        return { inspectorOpen: true, inspectorTab: 'details' };
      }),

    focusEntity: (nodeId, openInspector = true) =>
      set((state) => {
        const exists = state.nodes.some((n) => n.id === nodeId);
        if (!exists) return {};
        return {
          selectedNodeId: nodeId,
          selectedEdgeId: null,
          nodes: state.nodes.map((n) => ({ ...n, selected: n.id === nodeId })),
          edges: state.edges.map((e) => (e.selected ? { ...e, selected: false } : e)),
          focusRequest: { nodeId, nonce: Date.now() },
          ...(openInspector ? { inspectorOpen: true, inspectorTab: 'entity' as InspectorTab } : {}),
        };
      }),

    focusValidationTarget: (targetName) => {
      const state = get();
      const normalized = targetName.trim().toLowerCase();

      // 1. Direct entity name match
      const exactNode = state.nodes.find((n) => n.data.name.trim().toLowerCase() === normalized);
      if (exactNode) {
        state.focusEntity(exactNode.id, true);
        return;
      }

      // 2. Unnamed entity reported as "Unknown" by backend validator
      if (normalized === 'unknown' || normalized === '') {
        const unnamedNode = state.nodes.find((n) => !n.data.name.trim());
        if (unnamedNode) {
          state.focusEntity(unnamedNode.id, true);
          return;
        }
      }

      // 3. Relationship index match (e.g. "Relationship #3 (User -> Order)")
      const relIndexMatch = targetName.match(/Relationship\s*#(\d+)/i);
      if (relIndexMatch) {
        const edgeIdx = parseInt(relIndexMatch[1], 10) - 1;
        const matchedEdge = state.edges[edgeIdx];
        if (matchedEdge) {
          state.setSelectedEdgeId(matchedEdge.id, true);
          return;
        }
      }

      // 4. Relationship endpoint name match
      const matchedEdge = state.edges.find((e) => {
        const src = state.nodes.find((n) => n.id === e.source)?.data.name ?? '';
        const tgt = state.nodes.find((n) => n.id === e.target)?.data.name ?? '';
        return Boolean(src && tgt && targetName.includes(src) && targetName.includes(tgt));
      });
      if (matchedEdge) {
        state.setSelectedEdgeId(matchedEdge.id, true);
        return;
      }

      state.setInspectorTab('details');
    },

    setEdgeRoutingStyle: (edgeRoutingStyle) => set({ edgeRoutingStyle }),

    setLayoutDirection: (layoutDirection) => {
      set({ layoutDirection });
      if (get().nodes.length > 0) {
        get().autoLayout({ direction: layoutDirection });
      }
    },

    toggleCompactMode: () => {
      set((state) => ({ compactMode: !state.compactMode }));
    },

    updateRelationship: (edgeId, config) => {
      const isTextEdit = 'fromField' in config || 'toField' in config || 'joinTable' in config;
      if (isTextEdit) {
        const fieldKey = Object.keys(config).sort().join(',');
        takeCoalescedSnapshot(`rel:${edgeId}:${fieldKey}`);
      } else {
        get().takeSnapshot();
      }
      set((state) => ({
        edges: state.edges.map((edge) => {
          if (edge.id === edgeId) {
            const updatedData = { ...edge.data, ...config };

            if (config.type && config.type !== 'MANY_TO_MANY') {
              updatedData.joinTable = null;
            } else if (config.type === 'MANY_TO_MANY' && !updatedData.joinTable) {
              const sourceNode = state.nodes.find((n) => n.id === edge.source);
              const targetNode = state.nodes.find((n) => n.id === edge.target);
              if (sourceNode && targetNode) {
                updatedData.joinTable = `${sourceNode.data.name.toLowerCase()}_${targetNode.data.name.toLowerCase()}`;
              }
            }

            return {
              ...edge,
              data: updatedData,
            };
          }
          return edge;
        }),
      }));
    },

    removeRelationship: (edgeId) => {
      get().takeSnapshot();
      set((state) => {
        const wasSelected = state.selectedEdgeId === edgeId;
        return {
          edges: state.edges.filter((edge) => edge.id !== edgeId),
          selectedEdgeId: wasSelected ? null : state.selectedEdgeId,
          inspectorTab:
            wasSelected && state.inspectorTab === 'relationship' ? 'details' : state.inspectorTab,
        };
      });
    },

    getDiagramSchema: () => {
      const state = get();

      const entities = state.nodes.map((node) => {
        return {
          name: node.data.name,
          tableName: node.data.tableName || undefined,
          softDelete: !!node.data.softDelete,
          attributes: node.data.attributes.map((attr) => ({
            name: attr.name,
            type: attr.type,
            enumValues: attr.type === 'Enum' ? attr.enumValues : undefined,
            primaryKey: attr.primaryKey,
            nullable: attr.nullable,
            unique: attr.unique,
            defaultValue: attr.defaultValue,
            validation: attr.validation || undefined,
          })),
        };
      });

      const relationships = state.edges.map((edge) => {
        const sourceNode = state.nodes.find((n) => n.id === edge.source);
        const targetNode = state.nodes.find((n) => n.id === edge.target);
        const config = edge.data as unknown as RelationshipConfig;

        return {
          from: sourceNode ? sourceNode.data.name : '',
          to: targetNode ? targetNode.data.name : '',
          type: config.type,
          fromField: config.fromField,
          toField: config.toField || null,
          fromNullable: config.fromNullable,
          toNullable: config.toNullable,
          cascade: config.cascade,
          joinTable: config.joinTable || null,
        };
      });

      return {
        projectName: state.projectName,
        basePackage: state.basePackage,
        targetFramework: state.targetFramework,
        enabledFeatures: state.enabledFeatures,
        // Backward-compat booleans for older backend versions
        openApiSupport: !!state.enabledFeatures['openApi'],
        generateTestStubs: !!state.enabledFeatures['mockitoTests'],
        flywayMigration: !!state.enabledFeatures['flywayMigration'],
        entities,
        relationships,
      };
    },
  };
});
