import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import { applyEdgeChanges, applyNodeChanges, type Connection, type EdgeChange, type NodeChange } from '@xyflow/react';
import {
  newId,
  type NodeConfig,
  type NodeKind,
  type StateMachine,
  type WFEdge,
  type WFNode,
  type Workflow,
} from '../workflow/model';
import { getNodeDef, isTrigger } from '../workflow/nodeDefs';
import { layoutNodes, NODE_H, outgoing, reaches, type ErdEntity } from '../workflow/graph';
import {
  renameAttributeInStateMachines,
  renameAttributeInWorkflow,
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

interface WorkflowState {
  workflows: Workflow[];
  /** First-class project-level reusable entity state machines (accessible by any workflow). */
  stateMachines: StateMachine[];
  activeId: string | null;
  autoLayout: boolean;
  history: Record<string, History>;
  highlight: RunHighlight | null;

  setActive: (id: string | null) => void;
  createWorkflow: (name: string, trigger: NodeKind, initialConfig?: Partial<NodeConfig>) => string;
  addWorkflow: (wf: Workflow) => string;
  renameWorkflow: (id: string, name: string) => void;
  setDescription: (id: string, description: string) => void;
  setEnabled: (id: string, enabled: boolean) => void;
  duplicateWorkflow: (id: string) => string | null;
  deleteWorkflow: (id: string) => void;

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
      const mutate = (fn: (wf: Workflow) => Partial<Workflow> | null) => {
        const { workflows, activeId } = get();
        const wf = workflows.find((w) => w.id === activeId);
        if (!wf) return;
        const patch = fn(wf);
        if (!patch) return;
        set({ workflows: workflows.map((w) => (w.id === wf.id ? { ...w, ...patch, updatedAt: now() } : w)) });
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
        workflows: [],
        stateMachines: [],
        activeId: null,
        autoLayout: true,
        history: {},
        highlight: null,

        setActive: (id) => set({ activeId: id, highlight: null }),

        createWorkflow: (name, trigger, initialConfig) => {
          const t = makeNode(trigger, { x: 0, y: 0 });
          if (initialConfig) {
            t.data = { ...t.data, config: { ...t.data.config, ...initialConfig } };
          }
          const wf: Workflow = {
            id: newId('wf'),
            name,
            description: '',
            enabled: true,
            nodes: [t],
            edges: [],
            createdAt: now(),
            updatedAt: now(),
          };
          set((s) => ({ workflows: [...s.workflows, wf], activeId: wf.id, highlight: null }));
          return wf.id;
        },

        addWorkflow: (wf) => {
          const fresh = remapIds(wf);
          set((s) => {
            const existingIds = new Set(s.stateMachines.map((m) => m.id));
            const addedSMs = (fresh.stateMachines ?? []).filter((m) => !existingIds.has(m.id));
            return {
              workflows: [...s.workflows, fresh],
              stateMachines: addedSMs.length ? [...s.stateMachines, ...addedSMs] : s.stateMachines,
              activeId: fresh.id,
              highlight: null,
            };
          });
          return fresh.id;
        },

        renameWorkflow: (id, name) =>
          set((s) => ({ workflows: s.workflows.map((w) => (w.id === id ? { ...w, name, updatedAt: now() } : w)) })),
        setDescription: (id, description) =>
          set((s) => ({ workflows: s.workflows.map((w) => (w.id === id ? { ...w, description, updatedAt: now() } : w)) })),
        setEnabled: (id, enabled) =>
          set((s) => ({ workflows: s.workflows.map((w) => (w.id === id ? { ...w, enabled, updatedAt: now() } : w)) })),

        duplicateWorkflow: (id) => {
          const wf = get().workflows.find((w) => w.id === id);
          if (!wf) return null;
          return get().addWorkflow({ ...wf, name: `${wf.name} (copy)` });
        },

        deleteWorkflow: (id) =>
          set((s) => {
            const workflows = s.workflows.filter((w) => w.id !== id);
            const history = { ...s.history };
            delete history[id];
            return {
              workflows,
              history,
              activeId: s.activeId === id ? (workflows[0]?.id ?? null) : s.activeId,
              highlight: null,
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
              w.id === workflowId ? { ...w, backgroundJob: config, updatedAt: now() } : w,
            ),
          })),

        syncEntityRename: (oldName, newName) => {
          if (!oldName || !newName || oldName === newName) return 0;
          let totalChanges = 0;
          set((s) => {
            const nextWorkflows = s.workflows.map((wf) => {
              const res = renameEntityInWorkflow(wf, oldName, newName);
              totalChanges += res.changes;
              return res.workflow;
            });
            const smRes = renameEntityInStateMachines(s.stateMachines, oldName, newName);
            totalChanges += smRes.changes;
            if (totalChanges === 0) return {};
            return { workflows: nextWorkflows, stateMachines: smRes.stateMachines };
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
            const kept = s.workflows.filter((wf) => {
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
            if (removed === 0) return {};
            const nextActive = kept.some((w) => w.id === s.activeId) ? s.activeId : (kept[0]?.id ?? null);
            return {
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
            mutate((wf) => {
              let cur: Snapshot = { nodes: wf.nodes, edges: wf.edges };
              for (const r of removals) cur = removeNodeFrom({ ...wf, ...cur }, r.id);
              return cur;
            });
          }
          const rest = changes.filter((c) => c.type !== 'remove');
          if (rest.length) mutate((wf) => ({ nodes: applyNodeChanges(rest, wf.nodes as never) as unknown as WFNode[] }));
        },

        onEdgesChange: (changes) => {
          if (changes.some((c) => c.type === 'remove')) get().snapshot();
          mutate((wf) => ({ edges: applyEdgeChanges(changes, wf.edges as never) as unknown as WFEdge[] }));
        },

        connect: (c) => {
          const wf = active();
          if (!canConnect(wf, c) || !c.sourceHandle) return;
          get().snapshot();
          mutate((w) => {
            // One edge per output handle: reconnecting replaces the previous edge.
            const edges = w.edges.filter((e) => !(e.source === c.source && e.sourceHandle === c.sourceHandle));
            const next = [...edges, makeEdge(c.source!, c.sourceHandle!, c.target!)];
            return { edges: next, nodes: relayout(w.nodes, next) };
          });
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
              w.id === wf.id ? { ...w, nodes: connected ? relayout(nodes, edges) : nodes, edges, updatedAt: now() } : w,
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
              w.id === wf.id ? { ...w, nodes: connected ? relayout(nodes, edges) : nodes, edges, updatedAt: now() } : w,
            ),
          });
          return copy.id;
        },

        deleteNode: (nodeId) => {
          get().snapshot();
          mutate((wf) => removeNodeFrom(wf, nodeId));
        },

        selectNode: (nodeId) =>
          mutate((wf) => ({
            nodes: wf.nodes.map((n) => ({ ...n, selected: n.id === nodeId })),
            edges: wf.edges.map((e) => (e.selected ? { ...e, selected: false } : e)),
          })),

        updateConfig: (nodeId, patch) => {
          get().snapshot(`cfg:${nodeId}:${Object.keys(patch).join(',')}`);
          mutate((wf) => ({
            nodes: wf.nodes.map((n) =>
              n.id === nodeId ? { ...n, data: { ...n.data, config: { ...n.data.config, ...patch } } } : n,
            ),
          }));
        },

        updateTitle: (nodeId, title) => {
          get().snapshot(`title:${nodeId}`);
          mutate((wf) => ({ nodes: wf.nodes.map((n) => (n.id === nodeId ? { ...n, data: { ...n.data, title } } : n)) }));
        },

        changeTrigger: (kind) => {
          if (!isTrigger(kind)) return;
          get().snapshot();
          mutate((wf) => ({
            nodes: wf.nodes.map((n) =>
              isTrigger(n.data.kind)
                ? { ...n, data: { kind, title: getNodeDef(kind).label, config: getNodeDef(kind).defaults() } }
                : n,
            ),
          }));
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
      version: 4,
      storage: createJSONStorage(() => localStorage),
      skipHydration: true,
      partialize: (s) => ({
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
          return { workflows: [], stateMachines: [], activeId: null, autoLayout: true } as never;
        }
        const state = persisted as {
          workflows?: Partial<Workflow>[];
          stateMachines?: StateMachine[];
          activeId: string | null;
          autoLayout: boolean;
        };
        const workflows = (state.workflows ?? []).map((w) => ({
          ...w,
          stateMachines: w.stateMachines ?? [],
          backgroundJob: w.backgroundJob,
        })) as Workflow[];
        // v2 -> v3 -> v4: promote workflow-embedded state machines into the shared project-level list in place.
        const mergedStateMachines = collectStateMachines(workflows, state.stateMachines ?? []);
        return {
          ...state,
          workflows,
          stateMachines: mergedStateMachines,
        } as never;
      },
    },
  ),
);

export const useActiveWorkflow = () =>
  useWorkflowStore((s) => s.workflows.find((w) => w.id === s.activeId));

export default useWorkflowStore;
