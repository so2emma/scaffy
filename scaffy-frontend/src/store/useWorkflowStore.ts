import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import { applyEdgeChanges, applyNodeChanges, type Connection, type EdgeChange, type NodeChange } from '@xyflow/react';
import {
  newId,
  type CrudRole,
  type CustomDtoField,
  type MethodParam,
  type NodeConfig,
  type NodeKind,
  type OperationExposure,
  type ServiceDefinition,
  type StateMachine,
  type WFEdge,
  type WFNode,
  type Workflow,
} from '../workflow/model';
import { getNodeDef, isTrigger } from '../workflow/nodeDefs';
import { layoutNodes, NODE_H, outgoing, reaches, type ErdEntity } from '../workflow/graph';
import {
  ALL_CRUD_ROLES,
  buildCrudOperation,
  buildDefaultEntityService,
  defaultBasePath,
  formatEntrySummary,
  refreshDefaultCrudOperation,
  standaloneBasePath,
  toMethodName,
} from '../workflow/defaultCrudService';
import {
  renameAttributeInStateMachines,
  renameAttributeInWorkflow,
  renameEntityInServices,
  renameEntityInStateMachines,
  renameEntityInWorkflow,
} from '../workflow/schemaSync';

type Snapshot = { nodes: WFNode[]; edges: WFEdge[] };
type History = { past: Snapshot[]; future: Snapshot[]; lastKey?: string; lastAt?: number };

export interface RunHighlight {
  visited: string[];
  edges: string[];
  failedNodeId?: string | null;
}

export interface AddStepTarget {
  /** Connect the new step after this node/handle. If the handle already leads somewhere, the step is inserted in between. */
  after?: { nodeId: string; handle: string };
  /** Insert the new step on an existing edge. */
  edgeId?: string;
  /** Drop position (flow coordinates) when no connection target is given. */
  position?: { x: number; y: number };
}

/** Merges project-level reusable state machines with any workflow-embedded ones (deduped by id). */
export function collectStateMachines(workflows: Workflow[], projectStateMachines: StateMachine[] = []): StateMachine[] {
  const map = new Map<string, StateMachine>();
  for (const sm of projectStateMachines) map.set(sm.id, sm);
  for (const wf of workflows) {
    for (const sm of wf.stateMachines ?? []) {
      if (!map.has(sm.id)) map.set(sm.id, sm);
    }
  }
  return Array.from(map.values());
}

export interface OperationSignaturePatch {
  name?: string;
  methodName?: string;
  description?: string;
  params?: MethodParam[];
  customInputFields?: CustomDtoField[];
  returnType?: string;
  readOnly?: boolean;
  exposure?: OperationExposure;
}

function toServiceClassName(raw: string): string {
  const words = raw
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[^A-Za-z0-9]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  const pascal = words.map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join('') || 'Custom';
  return pascal.endsWith('Service') ? pascal : `${pascal}Service`;
}

/** Infers a service OperationExposure from a legacy trigger node so v4 workflows migrate cleanly. */
export function inferExposureFromWorkflow(wf: Workflow): OperationExposure {
  if (wf.exposure) return wf.exposure;
  const trigger = wf.nodes.find((n) => isTrigger(n.data.kind));
  if (!trigger) return { kind: 'internal' };
  const c = trigger.data.config;
  switch (trigger.data.kind) {
    case 'trigger.manual':
      return {
        kind: 'rest',
        httpMethod: c.method ?? 'POST',
        subPath: c.path ? (c.path.startsWith('/') ? c.path : `/${c.path}`) : `/${toMethodName(wf.name)}`,
        statusCode: 200,
      };
    case 'trigger.webhook':
      return {
        kind: 'webhook',
        webhookPath: c.path ?? '/webhooks/hook',
        webhookSecret: c.secret ?? '',
      };
    case 'trigger.schedule':
      return {
        kind: 'schedule',
        cron: c.cron ?? '0 0 9 * * *',
      };
    case 'trigger.entity':
      return {
        kind: 'entityEvent',
        eventEntity: c.entity ?? '',
        eventType: c.event ?? 'created',
      };
    default:
      return { kind: 'internal' };
  }
}

/** Wraps any legacy v2-v4 workflows without a `serviceId` into standalone ServiceDefinitions. */
export function migrateLegacyWorkflows(
  workflows: Workflow[],
  existingServices: ServiceDefinition[] = [],
): { services: ServiceDefinition[]; workflows: Workflow[] } {
  const services = [...existingServices];
  const serviceIdSet = new Set(services.map((s) => s.id));
  const ts = now();

  const migrated = workflows.map((wf) => {
    if (wf.serviceId && serviceIdSet.has(wf.serviceId)) {
      return {
        ...wf,
        methodName: wf.methodName ?? toMethodName(wf.name),
        exposure: wf.exposure ?? inferExposureFromWorkflow(wf),
      };
    }
    const svcName = toServiceClassName(wf.name);
    const svcId = newId('svc');
    const svc: ServiceDefinition = {
      id: svcId,
      name: svcName,
      kind: 'standalone',
      basePath: standaloneBasePath(svcName),
      enabled: wf.enabled,
      createdAt: wf.createdAt || ts,
      updatedAt: wf.updatedAt || ts,
    };
    services.push(svc);
    serviceIdSet.add(svcId);
    return {
      ...wf,
      serviceId: svcId,
      methodName: wf.methodName ?? toMethodName(wf.name),
      customized: wf.customized ?? true,
      exposure: wf.exposure ?? inferExposureFromWorkflow(wf),
    };
  });

  return { services, workflows: migrated };
}

function crudSignatureChanged(a: Workflow, b: Workflow): boolean {
  if (a.description !== b.description || a.returnType !== b.returnType || a.readOnly !== b.readOnly) return true;
  if (JSON.stringify(a.params ?? []) !== JSON.stringify(b.params ?? [])) return true;
  if (JSON.stringify(a.exposure ?? null) !== JSON.stringify(b.exposure ?? null)) return true;
  if (a.nodes.length !== b.nodes.length) return true;
  for (let i = 0; i < a.nodes.length; i++) {
    if (a.nodes[i].data.kind !== b.nodes[i].data.kind || a.nodes[i].data.title !== b.nodes[i].data.title) return true;
    if (JSON.stringify(a.nodes[i].data.config) !== JSON.stringify(b.nodes[i].data.config)) return true;
  }
  return false;
}

interface WorkflowState {
  /** Entity-backed and standalone application services. */
  services: ServiceDefinition[];
  /** All service operations (CRUD flows & custom methods), linked to services via `serviceId`. */
  workflows: Workflow[];
  /** First-class project-level reusable entity state machines (accessible by any workflow). */
  stateMachines: StateMachine[];
  activeId: string | null;
  autoLayout: boolean;
  history: Record<string, History>;
  highlight: RunHighlight | null;

  setActive: (id: string | null) => void;
  createWorkflow: (name: string, trigger: NodeKind, initialConfig?: Partial<NodeConfig>, serviceId?: string) => string;
  addWorkflow: (wf: Workflow) => string;
  renameWorkflow: (id: string, name: string) => void;
  setDescription: (id: string, description: string) => void;
  setEnabled: (id: string, enabled: boolean) => void;
  duplicateWorkflow: (id: string) => string | null;
  deleteWorkflow: (id: string) => void;

  // Service-centric management & ERD auto-scaffolding
  syncEntitiesToServices: (entities: ErdEntity[]) => void;
  createStandaloneService: (name: string, basePath?: string) => string;
  renameService: (serviceId: string, name: string, basePath?: string) => void;
  setServiceEnabled: (serviceId: string, enabled: boolean, entity?: ErdEntity) => void;
  deleteService: (serviceId: string) => void;
  enableEntityService: (entity: ErdEntity) => string;
  addOperationToService: (serviceId: string, op: Workflow) => string;
  restoreCrudOperation: (serviceId: string, role: CrudRole, entity: ErdEntity) => string | null;
  resetOperationToDefault: (operationId: string, entity: ErdEntity) => void;
  updateOperationSignature: (operationId: string, patch: OperationSignaturePatch) => void;

  // State machine management (first-class project-level & workflow-synced)
  addStateMachine: (workflowId: string | null, sm: Omit<StateMachine, 'id'> & { id?: string }) => string;
  updateStateMachine: (workflowId: string | null, smId: string, patch: Partial<StateMachine>) => void;
  deleteStateMachine: (workflowId: string | null, smId: string) => void;
  setBackgroundJob: (workflowId: string, config: { enabled: boolean; maxRetries?: number }) => void;

  // Live ERD <-> Workflow schema sync & quick fixes
  syncEntityRename: (oldName: string, newName: string) => number;
  syncAttributeRename: (entityName: string, oldField: string, newField: string, entities: ErdEntity[]) => number;
  rebindEntityInWorkflow: (workflowId: string, oldEntityName: string, newEntityName: string, nodeId?: string | null) => number;
  pruneOrphanedOnEmptyErd: () => number;

  onNodesChange: (changes: NodeChange[]) => void;
  onEdgesChange: (changes: EdgeChange[]) => void;
  connect: (c: Connection) => void;
  addStep: (kind: NodeKind, target: AddStepTarget, initialConfig?: Partial<NodeConfig>) => string | null;
  duplicateNode: (nodeId: string) => string | null;
  deleteNode: (nodeId: string) => void;
  selectNode: (nodeId: string | null) => void;
  updateConfig: (nodeId: string, patch: Partial<NodeConfig>) => void;
  updateTitle: (nodeId: string, title: string) => void;
  changeTrigger: (kind: NodeKind) => void;

  snapshot: (coalesceKey?: string) => void;
  undo: () => void;
  redo: () => void;
  tidy: () => void;
  setAutoLayout: (v: boolean) => void;
  setHighlight: (h: RunHighlight | null) => void;
}

const now = () => new Date().toISOString();
const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v));

export function makeNode(kind: NodeKind, position = { x: 0, y: 0 }): WFNode {
  const def = getNodeDef(kind);
  return {
    id: newId('n'),
    type: 'wf',
    position,
    data: { kind, title: def.label, config: def.defaults() },
    ...(isTrigger(kind) ? { deletable: false } : {}),
  };
}

export function makeEdge(source: string, sourceHandle: string, target: string): WFEdge {
  return { id: newId('e'), source, sourceHandle, target, type: 'wf' };
}

/** Pure connection rule check used by React Flow's isValidConnection and by connect(). */
export function canConnect(wf: Workflow | undefined, c: { source: string | null; target: string | null }): boolean {
  if (!wf || !c.source || !c.target || c.source === c.target) return false;
  const target = wf.nodes.find((n) => n.id === c.target);
  if (!target || isTrigger(target.data.kind)) return false;
  // No cycles: the target must not already lead back to the source.
  return !reaches(wf.edges, c.target, c.source);
}

/** Give a workflow fresh node/edge ids (used for templates and duplicates). */
export function remapIds(wf: Workflow): Workflow {
  const map = new Map<string, string>();
  const nodes = wf.nodes.map((n) => {
    const id = newId('n');
    map.set(n.id, id);
    return { ...clone(n), id, selected: false };
  });
  const edges = wf.edges
    .filter((e) => map.has(e.source) && map.has(e.target))
    .map((e) => ({ ...e, id: newId('e'), source: map.get(e.source)!, target: map.get(e.target)!, selected: false }));
  return { ...wf, id: newId('wf'), nodes, edges, createdAt: now(), updatedAt: now() };
}

const useWorkflowStore = create<WorkflowState>()(
  persist(
    (set, get) => {
      /** Apply a change to the active workflow's graph. */
      const mutate = (
        fn: (wf: Workflow) => Partial<Workflow> | null,
        opts?: { markCustomized?: boolean },
      ) => {
        const { workflows, activeId } = get();
        const wf = workflows.find((w) => w.id === activeId);
        if (!wf) return;
        const patch = fn(wf);
        if (!patch) return;
        const customPatch = opts?.markCustomized ? { customized: true } : {};
        set({
          workflows: workflows.map((w) =>
            w.id === wf.id ? { ...w, ...patch, ...customPatch, updatedAt: now() } : w,
          ),
        });
      };
      const active = () => get().workflows.find((w) => w.id === get().activeId);
      const relayout = (nodes: WFNode[], edges: WFEdge[]) => (get().autoLayout ? layoutNodes(nodes, edges) : nodes);

      const removeNodeFrom = (wf: Workflow, nodeId: string): Snapshot => {
        const node = wf.nodes.find((n) => n.id === nodeId);
        if (!node || isTrigger(node.data.kind)) return { nodes: wf.nodes, edges: wf.edges };
        const incoming = wf.edges.filter((e) => e.target === nodeId);
        const out = outgoing(wf.edges, nodeId);
        let edges = wf.edges.filter((e) => e.source !== nodeId && e.target !== nodeId);
        // Keep the chain intact: A → X → B becomes A → B when X has a single continuation.
        if (out.length === 1) {
          for (const inc of incoming) edges = [...edges, makeEdge(inc.source, inc.sourceHandle, out[0].target)];
        }
        const nodes = wf.nodes.filter((n) => n.id !== nodeId);
        return { nodes: relayout(nodes, edges), edges };
      };

      return {
        services: [],
        workflows: [],
        stateMachines: [],
        activeId: null,
        autoLayout: true,
        history: {},
        highlight: null,

        setActive: (id) => set({ activeId: id, highlight: null }),

        createWorkflow: (name, trigger, initialConfig, explicitServiceId) => {
          const t = makeNode(trigger, { x: 0, y: 0 });
          if (initialConfig) {
            t.data = { ...t.data, config: { ...t.data.config, ...initialConfig } };
          }
          const ts = now();
          let serviceId = explicitServiceId;
          let createdService: ServiceDefinition | null = null;
          if (!serviceId) {
            const svcName = toServiceClassName(name);
            createdService = {
              id: newId('svc'),
              name: svcName,
              kind: 'standalone',
              basePath: standaloneBasePath(svcName),
              enabled: true,
              createdAt: ts,
              updatedAt: ts,
            };
            serviceId = createdService.id;
          }
          const draft: Workflow = {
            id: newId('wf'),
            serviceId,
            methodName: toMethodName(name),
            name,
            description: '',
            enabled: true,
            customized: true,
            nodes: [t],
            edges: [],
            createdAt: ts,
            updatedAt: ts,
          };
          draft.exposure = inferExposureFromWorkflow(draft);
          set((s) => ({
            services: createdService ? [...s.services, createdService] : s.services,
            workflows: [...s.workflows, draft],
            activeId: draft.id,
            highlight: null,
          }));
          return draft.id;
        },

        addWorkflow: (wf) => {
          const fresh = remapIds(wf);
          const ts = now();
          set((s) => {
            const existingIds = new Set(s.stateMachines.map((m) => m.id));
            const addedSMs = (fresh.stateMachines ?? []).filter((m) => !existingIds.has(m.id));
            let nextServices = s.services;
            let serviceId = fresh.serviceId;
            if (!serviceId || !s.services.some((svc) => svc.id === serviceId)) {
              const svcName = toServiceClassName(fresh.name);
              const newSvc: ServiceDefinition = {
                id: newId('svc'),
                name: svcName,
                kind: 'standalone',
                basePath: standaloneBasePath(svcName),
                enabled: true,
                createdAt: ts,
                updatedAt: ts,
              };
              nextServices = [...s.services, newSvc];
              serviceId = newSvc.id;
            }
            const attached: Workflow = {
              ...fresh,
              serviceId,
              methodName: fresh.methodName ?? toMethodName(fresh.name),
              customized: fresh.customized ?? !fresh.crudRole,
              exposure: fresh.exposure ?? inferExposureFromWorkflow(fresh),
            };
            return {
              services: nextServices,
              workflows: [...s.workflows, attached],
              stateMachines: addedSMs.length ? [...s.stateMachines, ...addedSMs] : s.stateMachines,
              activeId: attached.id,
              highlight: null,
            };
          });
          return fresh.id;
        },

        renameWorkflow: (id, name) =>
          set((s) => ({
            workflows: s.workflows.map((w) =>
              w.id === id
                ? {
                    ...w,
                    name,
                    ...(w.crudRole ? {} : { methodName: toMethodName(name) }),
                    updatedAt: now(),
                  }
                : w,
            ),
          })),
        setDescription: (id, description) =>
          set((s) => ({ workflows: s.workflows.map((w) => (w.id === id ? { ...w, description, updatedAt: now() } : w)) })),
        setEnabled: (id, enabled) =>
          set((s) => ({ workflows: s.workflows.map((w) => (w.id === id ? { ...w, enabled, updatedAt: now() } : w)) })),

        duplicateWorkflow: (id) => {
          const wf = get().workflows.find((w) => w.id === id);
          if (!wf) return null;
          const baseMethod = wf.methodName ?? toMethodName(wf.name);
          const copyMethod = `${baseMethod}Copy`;
          const exposure = wf.exposure
            ? wf.exposure.kind === 'rest'
              ? { ...wf.exposure, subPath: `${wf.exposure.subPath ?? ''}-copy` }
              : { ...wf.exposure }
            : undefined;
          const dup: Workflow = {
            ...wf,
            name: `${wf.name} (copy)`,
            methodName: copyMethod,
            crudRole: undefined,
            customized: true,
            exposure,
          };
          return get().addWorkflow(dup);
        },

        deleteWorkflow: (id) =>
          set((s) => {
            const removed = s.workflows.find((w) => w.id === id);
            const workflows = s.workflows.filter((w) => w.id !== id);
            const history = { ...s.history };
            delete history[id];
            // Record deleted CRUD role on its parent entity service so ERD sync won't resurrect it.
            let services = s.services;
            if (removed?.crudRole && removed.serviceId) {
              const role = removed.crudRole;
              services = s.services.map((svc) => {
                if (svc.id !== removed.serviceId) return svc;
                const deleted = new Set(svc.deletedCrudRoles ?? []);
                deleted.add(role);
                return { ...svc, deletedCrudRoles: Array.from(deleted), updatedAt: now() };
              });
            }
            const nextActive =
              s.activeId === id
                ? (workflows.find((w) => w.serviceId === removed?.serviceId)?.id ?? workflows[0]?.id ?? null)
                : s.activeId;
            return {
              services,
              workflows,
              history,
              activeId: nextActive,
              highlight: null,
            };
          }),

        syncEntitiesToServices: (entities) => {
          const validEntities = entities.filter((e) => e.name.trim() !== '');
          const entityMap = new Map(validEntities.map((e) => [e.name, e]));

          set((s) => {
            let changed = false;
            const nextServices: ServiceDefinition[] = [];
            let nextWorkflows = [...s.workflows];
            const removedServiceIds = new Set<string>();

            // 1. Keep standalone services and entity services whose entity still exists.
            const existingEntityServices = new Map<string, ServiceDefinition>();
            for (const svc of s.services) {
              if (svc.kind === 'entity') {
                if (!svc.entityName || !entityMap.has(svc.entityName)) {
                  removedServiceIds.add(svc.id);
                  changed = true;
                  continue;
                }
                existingEntityServices.set(svc.entityName, svc);
              }
              nextServices.push(svc);
            }

            if (removedServiceIds.size > 0) {
              const before = nextWorkflows.length;
              nextWorkflows = nextWorkflows.filter((w) => !w.serviceId || !removedServiceIds.has(w.serviceId));
              if (nextWorkflows.length !== before) changed = true;
            }

            // 2. Ensure every ERD entity has a ServiceDefinition + active non-deleted CRUD operations.
            for (const ent of validEntities) {
              const existingSvc = existingEntityServices.get(ent.name);
              if (!existingSvc) {
                const { service, operations } = buildDefaultEntityService(ent);
                nextServices.push(service);
                nextWorkflows.push(...operations);
                changed = true;
                continue;
              }
              if (!existingSvc.enabled) continue;

              const deletedRoles = new Set(existingSvc.deletedCrudRoles ?? []);
              for (const role of ALL_CRUD_ROLES) {
                if (deletedRoles.has(role)) continue;
                const opIdx = nextWorkflows.findIndex(
                  (w) => w.serviceId === existingSvc.id && w.crudRole === role,
                );
                if (opIdx === -1) {
                  nextWorkflows.push(buildCrudOperation(existingSvc.id, ent, role, existingSvc.basePath));
                  changed = true;
                } else {
                  const existingOp = nextWorkflows[opIdx];
                  if (!existingOp.customized) {
                    const refreshed = refreshDefaultCrudOperation(
                      existingOp,
                      ent,
                      existingSvc.basePath ?? defaultBasePath(ent.name),
                    );
                    if (crudSignatureChanged(existingOp, refreshed)) {
                      nextWorkflows[opIdx] = refreshed;
                      changed = true;
                    }
                  }
                }
              }
            }

            if (!changed) return {};
            const nextActive =
              s.activeId && nextWorkflows.some((w) => w.id === s.activeId)
                ? s.activeId
                : (nextWorkflows[0]?.id ?? null);
            return {
              services: nextServices,
              workflows: nextWorkflows,
              activeId: nextActive,
              ...(nextActive !== s.activeId ? { highlight: null } : {}),
            };
          });
        },

        createStandaloneService: (name, basePath) => {
          const cleanName = toServiceClassName(name);
          const ts = now();
          const svc: ServiceDefinition = {
            id: newId('svc'),
            name: cleanName,
            kind: 'standalone',
            basePath: basePath?.trim() || standaloneBasePath(cleanName),
            enabled: true,
            createdAt: ts,
            updatedAt: ts,
          };
          set((s) => ({ services: [...s.services, svc] }));
          return svc.id;
        },

        renameService: (serviceId, name, basePath) =>
          set((s) => {
            const prev = s.services.find((svc) => svc.id === serviceId);
            if (!prev) return {};
            const nextName = name.trim() || prev.name;
            const nextBase = basePath !== undefined ? basePath.trim() : prev.basePath;
            const baseChanged = nextBase !== prev.basePath;
            const services = s.services.map((svc) =>
              svc.id === serviceId ? { ...svc, name: nextName, basePath: nextBase, updatedAt: now() } : svc,
            );
            const workflows = baseChanged
              ? s.workflows.map((w) => {
                  if (w.serviceId !== serviceId || !w.exposure) return w;
                  const summary = formatEntrySummary(w.exposure, nextBase, w.methodName ?? w.name);
                  return {
                    ...w,
                    nodes: w.nodes.map((n) =>
                      n.data.kind === 'entry.method'
                        ? { ...n, data: { ...n.data, title: summary, config: { ...n.data.config, path: summary } } }
                        : n,
                    ),
                    updatedAt: now(),
                  };
                })
              : s.workflows;
            return { services, workflows };
          }),

        setServiceEnabled: (serviceId, enabled, entity) =>
          set((s) => {
            const target = s.services.find((svc) => svc.id === serviceId);
            if (!target) return {};
            const services = s.services.map((svc) =>
              svc.id === serviceId ? { ...svc, enabled, updatedAt: now() } : svc,
            );
            let workflows = s.workflows;
            if (enabled && target.kind === 'entity' && entity) {
              const hasOps = s.workflows.some((w) => w.serviceId === serviceId);
              if (!hasOps) {
                const deleted = new Set(target.deletedCrudRoles ?? []);
                const rolesToBuild = ALL_CRUD_ROLES.filter((r) => !deleted.has(r));
                const roles = rolesToBuild.length ? rolesToBuild : ALL_CRUD_ROLES;
                const built = roles.map((role) => buildCrudOperation(serviceId, entity, role, target.basePath));
                workflows = [...s.workflows, ...built];
              }
            }
            return { services, workflows };
          }),

        deleteService: (serviceId) =>
          set((s) => {
            const target = s.services.find((svc) => svc.id === serviceId);
            if (!target) return {};
            if (target.kind === 'entity') {
              // Disabling an entity service skips Service & Controller codegen while preserving the Entity & Repository.
              const services = s.services.map((svc) =>
                svc.id === serviceId ? { ...svc, enabled: false, updatedAt: now() } : svc,
              );
              const nextActive =
                s.workflows.find((w) => w.id === s.activeId)?.serviceId === serviceId
                  ? (s.workflows.find((w) => w.serviceId !== serviceId)?.id ?? null)
                  : s.activeId;
              return { services, activeId: nextActive, highlight: null };
            }
            // Standalone application service: permanently remove service and its operations.
            const services = s.services.filter((svc) => svc.id !== serviceId);
            const workflows = s.workflows.filter((w) => w.serviceId !== serviceId);
            const nextActive =
              s.activeId && workflows.some((w) => w.id === s.activeId)
                ? s.activeId
                : (workflows[0]?.id ?? null);
            return { services, workflows, activeId: nextActive, highlight: null };
          }),

        enableEntityService: (entity) => {
          const existing = get().services.find(
            (svc) => svc.kind === 'entity' && svc.entityName === entity.name,
          );
          if (existing) {
            get().setServiceEnabled(existing.id, true, entity);
            const firstOp = get().workflows.find((w) => w.serviceId === existing.id);
            if (firstOp) set({ activeId: firstOp.id, highlight: null });
            return existing.id;
          }
          const { service, operations } = buildDefaultEntityService(entity);
          set((s) => ({
            services: [...s.services, service],
            workflows: [...s.workflows, ...operations],
            activeId: operations[0]?.id ?? s.activeId,
            highlight: null,
          }));
          return service.id;
        },

        addOperationToService: (serviceId, op) => {
          return get().addWorkflow({ ...op, serviceId });
        },

        restoreCrudOperation: (serviceId, role, entity) => {
          const svc = get().services.find((item) => item.id === serviceId);
          if (!svc) return null;
          const already = get().workflows.find((w) => w.serviceId === serviceId && w.crudRole === role);
          if (already) {
            set({ activeId: already.id, highlight: null });
            return already.id;
          }
          const built = buildCrudOperation(serviceId, entity, role, svc.basePath);
          set((s) => ({
            services: s.services.map((item) =>
              item.id === serviceId
                ? {
                    ...item,
                    enabled: true,
                    deletedCrudRoles: (item.deletedCrudRoles ?? []).filter((r) => r !== role),
                    updatedAt: now(),
                  }
                : item,
            ),
            workflows: [...s.workflows, built],
            activeId: built.id,
            highlight: null,
          }));
          return built.id;
        },

        resetOperationToDefault: (operationId, entity) => {
          const op = get().workflows.find((w) => w.id === operationId);
          if (!op?.crudRole || !op.serviceId) return;
          const svc = get().services.find((item) => item.id === op.serviceId);
          if (!svc) return;
          if (get().activeId === operationId) get().snapshot();
          const rebuilt = buildCrudOperation(op.serviceId, entity, op.crudRole, svc.basePath, op.id);
          set((s) => ({
            workflows: s.workflows.map((w) =>
              w.id === operationId
                ? { ...rebuilt, enabled: w.enabled, createdAt: w.createdAt, backgroundJob: undefined }
                : w,
            ),
            highlight: null,
          }));
        },

        updateOperationSignature: (operationId, patch) =>
          set((s) => {
            const wf = s.workflows.find((w) => w.id === operationId);
            if (!wf) return {};
            const svc = s.services.find((item) => item.id === wf.serviceId);
            const nextMethodName = patch.methodName !== undefined ? patch.methodName : wf.methodName;
            const nextName = patch.name !== undefined ? patch.name : wf.name;
            const nextExposure = patch.exposure !== undefined ? patch.exposure : wf.exposure;
            const summary = formatEntrySummary(
              nextExposure,
              svc?.basePath,
              nextMethodName ?? nextName,
            );
            const nextNodes = wf.nodes.map((n) =>
              n.data.kind === 'entry.method'
                ? { ...n, data: { ...n.data, title: summary, config: { ...n.data.config, path: summary } } }
                : n,
            );
            return {
              workflows: s.workflows.map((w) =>
                w.id === operationId
                  ? {
                      ...w,
                      ...patch,
                      nodes: nextNodes,
                      customized: true,
                      updatedAt: now(),
                    }
                  : w,
              ),
            };
          }),

        addStateMachine: (workflowId, sm) => {
          const id = sm.id ?? newId('sm');
          const created: StateMachine = { ...sm, id };
          set((s) => ({
            stateMachines: [...s.stateMachines.filter((m) => m.id !== id), created],
            workflows: workflowId
              ? s.workflows.map((w) =>
                  w.id === workflowId
                    ? { ...w, stateMachines: [...(w.stateMachines || []).filter((m) => m.id !== id), created], updatedAt: now() }
                    : w,
                )
              : s.workflows,
          }));
          return id;
        },

        updateStateMachine: (_workflowId, smId, patch) =>
          set((s) => {
            const inProject = s.stateMachines.some((m) => m.id === smId);
            const existingFromWf = s.workflows.flatMap((w) => w.stateMachines ?? []).find((m) => m.id === smId);
            const nextProjectSMs = inProject
              ? s.stateMachines.map((sm) => (sm.id === smId ? { ...sm, ...patch } : sm))
              : existingFromWf
                ? [...s.stateMachines, { ...existingFromWf, ...patch }]
                : s.stateMachines;
            return {
              stateMachines: nextProjectSMs,
              workflows: s.workflows.map((w) =>
                (w.stateMachines || []).some((sm) => sm.id === smId)
                  ? {
                      ...w,
                      stateMachines: (w.stateMachines || []).map((sm) => (sm.id === smId ? { ...sm, ...patch } : sm)),
                      updatedAt: now(),
                    }
                  : w,
              ),
            };
          }),

        deleteStateMachine: (_workflowId, smId) =>
          set((s) => ({
            stateMachines: s.stateMachines.filter((sm) => sm.id !== smId),
            workflows: s.workflows.map((w) =>
              (w.stateMachines || []).some((sm) => sm.id === smId)
                ? { ...w, stateMachines: (w.stateMachines || []).filter((sm) => sm.id !== smId), updatedAt: now() }
                : w,
            ),
          })),

        setBackgroundJob: (workflowId, config) =>
          set((s) => ({
            workflows: s.workflows.map((w) =>
              w.id === workflowId
                ? { ...w, backgroundJob: config, customized: config.enabled ? true : w.customized, updatedAt: now() }
                : w,
            ),
          })),

        syncEntityRename: (oldName, newName) => {
          if (!oldName || !newName || oldName === newName) return 0;
          let totalChanges = 0;
          set((s) => {
            const svcRes = renameEntityInServices(s.services, oldName, newName);
            totalChanges += svcRes.changes;
            const svcById = new Map(svcRes.services.map((svc) => [svc.id, svc]));
            const nextWorkflows = s.workflows.map((wf) => {
              const svcBasePath = wf.serviceId ? svcById.get(wf.serviceId)?.basePath : undefined;
              const res = renameEntityInWorkflow(wf, oldName, newName, undefined, svcBasePath);
              totalChanges += res.changes;
              return res.workflow;
            });
            const smRes = renameEntityInStateMachines(s.stateMachines, oldName, newName);
            totalChanges += smRes.changes;
            if (totalChanges === 0) return {};
            return { services: svcRes.services, workflows: nextWorkflows, stateMachines: smRes.stateMachines };
          });
          return totalChanges;
        },

        syncAttributeRename: (entityName, oldField, newField, entities) => {
          if (!entityName || !oldField || !newField || oldField === newField) return 0;
          let totalChanges = 0;
          set((s) => {
            const nextWorkflows = s.workflows.map((wf) => {
              const res = renameAttributeInWorkflow(wf, entityName, oldField, newField, entities);
              totalChanges += res.changes;
              return res.workflow;
            });
            const smRes = renameAttributeInStateMachines(s.stateMachines, entityName, oldField, newField);
            totalChanges += smRes.changes;
            if (totalChanges === 0) return {};
            return { workflows: nextWorkflows, stateMachines: smRes.stateMachines };
          });
          return totalChanges;
        },

        rebindEntityInWorkflow: (workflowId, oldEntityName, newEntityName, nodeId) => {
          if (!oldEntityName || !newEntityName || oldEntityName === newEntityName) return 0;
          let totalChanges = 0;
          set((s) => {
            const nextWorkflows = s.workflows.map((wf) => {
              if (wf.id !== workflowId) return wf;
              const res = renameEntityInWorkflow(wf, oldEntityName, newEntityName, nodeId);
              totalChanges += res.changes;
              return res.workflow;
            });
            if (totalChanges === 0) return {};
            return { workflows: nextWorkflows };
          });
          return totalChanges;
        },

        pruneOrphanedOnEmptyErd: () => {
          let removed = 0;
          set((s) => {
            const allSMs = collectStateMachines(s.workflows, s.stateMachines);
            const entityServiceIds = new Set(s.services.filter((svc) => svc.kind === 'entity').map((svc) => svc.id));
            const keptServices = s.services.filter((svc) => svc.kind !== 'entity');
            const removedSvcCount = s.services.length - keptServices.length;

            const kept = s.workflows.filter((wf) => {
              if (wf.serviceId && entityServiceIds.has(wf.serviceId)) {
                removed++;
                return false;
              }
              const refsEntity =
                wf.nodes.some((n) => {
                  if (n.data.config.entity && n.data.config.entity.trim() !== '') return true;
                  if (n.data.kind === 'state.transition' && n.data.config.stateMachineId) {
                    const sm = allSMs.find((m) => m.id === n.data.config.stateMachineId);
                    if (sm?.entity) return true;
                  }
                  return false;
                }) || (wf.stateMachines ?? []).some((sm) => Boolean(sm.entity));
              if (refsEntity) {
                removed++;
                return false;
              }
              return true;
            });
            if (removed === 0 && removedSvcCount === 0) return {};
            const nextActive = kept.some((w) => w.id === s.activeId) ? s.activeId : (kept[0]?.id ?? null);
            return {
              services: keptServices,
              workflows: kept,
              stateMachines: s.stateMachines.filter((sm) => !sm.entity),
              activeId: nextActive,
              highlight: null,
            };
          });
          return removed;
        },

        onNodesChange: (changes) => {
          const removals = changes.filter((c) => c.type === 'remove');
          if (removals.length) {
            get().snapshot();
            mutate(
              (wf) => {
                let cur: Snapshot = { nodes: wf.nodes, edges: wf.edges };
                for (const r of removals) cur = removeNodeFrom({ ...wf, ...cur }, r.id);
                return cur;
              },
              { markCustomized: true },
            );
          }
          const rest = changes.filter((c) => c.type !== 'remove');
          if (rest.length) mutate((wf) => ({ nodes: applyNodeChanges(rest, wf.nodes as never) as unknown as WFNode[] }));
        },

        onEdgesChange: (changes) => {
          const hasRemove = changes.some((c) => c.type === 'remove');
          if (hasRemove) get().snapshot();
          mutate(
            (wf) => ({ edges: applyEdgeChanges(changes, wf.edges as never) as unknown as WFEdge[] }),
            { markCustomized: hasRemove },
          );
        },

        connect: (c) => {
          const wf = active();
          if (!canConnect(wf, c) || !c.sourceHandle) return;
          get().snapshot();
          mutate(
            (w) => {
              // One edge per output handle: reconnecting replaces the previous edge.
              const edges = w.edges.filter((e) => !(e.source === c.source && e.sourceHandle === c.sourceHandle));
              const next = [...edges, makeEdge(c.source!, c.sourceHandle!, c.target!)];
              return { edges: next, nodes: relayout(w.nodes, next) };
            },
            { markCustomized: true },
          );
        },

        addStep: (kind, target, initialConfig) => {
          const wf = active();
          if (!wf || isTrigger(kind)) return null;
          get().snapshot();
          const def = getNodeDef(kind);
          const firstOut = def.outputs[0]?.id;
          let nodes = wf.nodes.map((n) => (n.selected ? { ...n, selected: false } : n));
          let edges = [...wf.edges];
          const node = makeNode(kind);
          if (initialConfig) {
            node.data = { ...node.data, config: { ...node.data.config, ...initialConfig } };
          }
          node.selected = true;

          let after = target.after;
          let continueTo: string | undefined;
          if (target.edgeId) {
            const e = edges.find((x) => x.id === target.edgeId);
            if (e) {
              after = { nodeId: e.source, handle: e.sourceHandle };
              continueTo = e.target;
              edges = edges.filter((x) => x.id !== e.id);
            }
          }
          if (after) {
            const existing = outgoing(edges, after.nodeId, after.handle)[0];
            if (existing) {
              continueTo = existing.target;
              edges = edges.filter((x) => x.id !== existing.id);
            }
            const parent = nodes.find((n) => n.id === after!.nodeId);
            const parentDef = parent && getNodeDef(parent.data.kind);
            const idx = parentDef ? parentDef.outputs.findIndex((o) => o.id === after!.handle) : 0;
            const spread = parentDef && parentDef.outputs.length > 1 ? (idx === 0 ? -170 : 170) : 0;
            node.position = parent ? { x: parent.position.x + spread, y: parent.position.y + NODE_H + 72 } : { x: 0, y: 0 };
            edges.push(makeEdge(after.nodeId, after.handle, node.id));
            if (continueTo && firstOut) edges.push(makeEdge(node.id, firstOut, continueTo));
          } else if (target.position) {
            node.position = target.position;
          }
          nodes = [...nodes, node];
          const connected = !!after;
          set({
            workflows: get().workflows.map((w) =>
              w.id === wf.id
                ? {
                    ...w,
                    nodes: connected ? relayout(nodes, edges) : nodes,
                    edges,
                    customized: true,
                    updatedAt: now(),
                  }
                : w,
            ),
          });
          return node.id;
        },

        duplicateNode: (nodeId) => {
          const wf = active();
          if (!wf) return null;
          const orig = wf.nodes.find((n) => n.id === nodeId);
          if (!orig || isTrigger(orig.data.kind)) return null;
          get().snapshot();
          const def = getNodeDef(orig.data.kind);
          const copy: WFNode = {
            id: newId('n'),
            type: 'wf',
            position: { x: orig.position.x + 56, y: orig.position.y + 44 },
            data: {
              kind: orig.data.kind,
              title: `${orig.data.title} (copy)`,
              config: clone(orig.data.config),
            },
            selected: true,
          };
          const nodes = [...wf.nodes.map((n) => (n.selected ? { ...n, selected: false } : n)), copy];
          let edges = [...wf.edges];
          let connected = false;
          // For single-output steps, splice the duplicate right after the original in the chain.
          if (def.outputs.length === 1) {
            const handle = def.outputs[0].id;
            const existing = outgoing(edges, orig.id, handle)[0];
            if (existing) {
              edges = edges.filter((e) => e.id !== existing.id);
              edges.push(makeEdge(orig.id, handle, copy.id));
              edges.push(makeEdge(copy.id, handle, existing.target));
            } else {
              edges.push(makeEdge(orig.id, handle, copy.id));
            }
            connected = true;
          }
          set({
            workflows: get().workflows.map((w) =>
              w.id === wf.id
                ? {
                    ...w,
                    nodes: connected ? relayout(nodes, edges) : nodes,
                    edges,
                    customized: true,
                    updatedAt: now(),
                  }
                : w,
            ),
          });
          return copy.id;
        },

        deleteNode: (nodeId) => {
          get().snapshot();
          mutate((wf) => removeNodeFrom(wf, nodeId), { markCustomized: true });
        },

        selectNode: (nodeId) =>
          mutate((wf) => ({
            nodes: wf.nodes.map((n) => ({ ...n, selected: n.id === nodeId })),
            edges: wf.edges.map((e) => (e.selected ? { ...e, selected: false } : e)),
          })),

        updateConfig: (nodeId, patch) => {
          get().snapshot(`cfg:${nodeId}:${Object.keys(patch).join(',')}`);
          mutate(
            (wf) => ({
              nodes: wf.nodes.map((n) =>
                n.id === nodeId ? { ...n, data: { ...n.data, config: { ...n.data.config, ...patch } } } : n,
              ),
            }),
            { markCustomized: true },
          );
        },

        updateTitle: (nodeId, title) => {
          get().snapshot(`title:${nodeId}`);
          mutate(
            (wf) => ({ nodes: wf.nodes.map((n) => (n.id === nodeId ? { ...n, data: { ...n.data, title } } : n)) }),
            { markCustomized: true },
          );
        },

        changeTrigger: (kind) => {
          if (!isTrigger(kind)) return;
          get().snapshot();
          mutate(
            (wf) => ({
              nodes: wf.nodes.map((n) =>
                isTrigger(n.data.kind)
                  ? { ...n, data: { kind, title: getNodeDef(kind).label, config: getNodeDef(kind).defaults() } }
                  : n,
              ),
            }),
            { markCustomized: true },
          );
        },

        snapshot: (coalesceKey) => {
          const wf = active();
          if (!wf) return;
          const h = get().history[wf.id] ?? { past: [], future: [] };
          const t = Date.now();
          // Typing in one field creates a single undo step instead of one per keystroke.
          if (coalesceKey && h.lastKey === coalesceKey && h.lastAt && t - h.lastAt < 1200) {
            set({ history: { ...get().history, [wf.id]: { ...h, lastAt: t } } });
            return;
          }
          const past = [...h.past, clone({ nodes: wf.nodes, edges: wf.edges })].slice(-50);
          set({ history: { ...get().history, [wf.id]: { past, future: [], lastKey: coalesceKey, lastAt: t } } });
        },

        undo: () => {
          const wf = active();
          if (!wf) return;
          const h = get().history[wf.id];
          if (!h?.past.length) return;
          const prev = h.past[h.past.length - 1];
          set({
            history: {
              ...get().history,
              [wf.id]: { past: h.past.slice(0, -1), future: [clone({ nodes: wf.nodes, edges: wf.edges }), ...h.future] },
            },
          });
          mutate(() => prev);
        },

        redo: () => {
          const wf = active();
          if (!wf) return;
          const h = get().history[wf.id];
          if (!h?.future.length) return;
          const next = h.future[0];
          set({
            history: {
              ...get().history,
              [wf.id]: { past: [...h.past, clone({ nodes: wf.nodes, edges: wf.edges })], future: h.future.slice(1) },
            },
          });
          mutate(() => next);
        },

        tidy: () => {
          get().snapshot();
          mutate((wf) => ({ nodes: layoutNodes(wf.nodes, wf.edges) }));
        },

        setAutoLayout: (v) => set({ autoLayout: v }),
        setHighlight: (h) => set({ highlight: h }),
      };
    },
    {
      name: 'scaffy-workflows',
      version: 5,
      storage: createJSONStorage(() => localStorage),
      skipHydration: true,
      partialize: (s) => ({
        services: s.services,
        workflows: s.workflows.map((w) => ({
          ...w,
          nodes: w.nodes.map((node) => {
            const copy = { ...node };
            delete copy.selected;
            return copy as WFNode;
          }),
          edges: w.edges.map((edge) => {
            const copy = { ...edge };
            delete copy.selected;
            return copy as WFEdge;
          }),
        })),
        stateMachines: s.stateMachines,
        activeId: s.activeId,
        autoLayout: s.autoLayout,
      }),
      migrate: (persisted: unknown, version: number) => {
        // v1 builds never persisted anything, so there is nothing to carry forward.
        if (version === 0 || version === 1) {
          return { services: [], workflows: [], stateMachines: [], activeId: null, autoLayout: true } as never;
        }
        const state = persisted as {
          services?: ServiceDefinition[];
          workflows?: Partial<Workflow>[];
          stateMachines?: StateMachine[];
          activeId: string | null;
          autoLayout: boolean;
        };
        const rawWorkflows = (state.workflows ?? []).map((w) => ({
          ...w,
          stateMachines: w.stateMachines ?? [],
          backgroundJob: w.backgroundJob,
        })) as Workflow[];
        // v2 -> v3 -> v4: promote workflow-embedded state machines into the shared project-level list in place.
        const mergedStateMachines = collectStateMachines(rawWorkflows, state.stateMachines ?? []);
        // v4 -> v5: ensure every persisted workflow belongs to a ServiceDefinition.
        const { services, workflows } = migrateLegacyWorkflows(rawWorkflows, state.services ?? []);
        return {
          ...state,
          services,
          workflows,
          stateMachines: mergedStateMachines,
        } as never;
      },
    },
  ),
);

export const useActiveWorkflow = () =>
  useWorkflowStore((s) => s.workflows.find((w) => w.id === s.activeId));

export const useActiveService = () =>
  useWorkflowStore((s) => {
    const wf = s.workflows.find((w) => w.id === s.activeId);
    if (!wf?.serviceId) return undefined;
    return s.services.find((svc) => svc.id === wf.serviceId);
  });

export default useWorkflowStore;
