import useWorkflowStore, { collectStateMachines, migrateLegacyWorkflows } from '../store/useWorkflowStore';
import { useDiagramStore } from '../store/useDiagramStore';
import { erdEntitiesFromGraph } from '../workflow/codegen/download';
import type { ServiceDefinition, StateMachine, Workflow } from '../workflow/model';

interface CloudServicesEnvelope {
  version: 5;
  services: ServiceDefinition[];
  workflows: Workflow[];
  stateMachines: StateMachine[];
}

function cleanWorkflowForCloud(wf: Workflow, allSMs: StateMachine[], attachAllSMs: boolean): Workflow {
  const ownedMap = new Map<string, StateMachine>();
  for (const sm of wf.stateMachines ?? []) ownedMap.set(sm.id, sm);
  for (const n of wf.nodes) {
    if (n.data.kind === 'state.transition' && n.data.config.stateMachineId) {
      const found = allSMs.find((m) => m.id === n.data.config.stateMachineId);
      if (found) ownedMap.set(found.id, found);
    }
  }
  if (attachAllSMs) {
    for (const sm of allSMs) ownedMap.set(sm.id, sm);
  }
  return {
    ...wf,
    stateMachines: Array.from(ownedMap.values()),
    nodes: wf.nodes.map((node) => {
      const copy = { ...node };
      delete copy.selected;
      return copy;
    }),
    edges: wf.edges.map((edge) => {
      const copy = { ...edge };
      delete copy.selected;
      return copy;
    }),
  };
}

/**
 * Serialize services, operations, and shared state machines from the store for cloud upload.
 * Strips volatile UI state (node/edge selection, history, run highlights).
 */
export function serializeWorkflowsForCloud(): string | null {
  const { services, workflows, stateMachines } = useWorkflowStore.getState();
  if ((!services || services.length === 0) && (!workflows || workflows.length === 0)) {
    return null;
  }

  const allSMs = collectStateMachines(workflows, stateMachines);
  const cleaned = workflows.map((wf, idx) => cleanWorkflowForCloud(wf, allSMs, idx === 0));

  const payload: CloudServicesEnvelope = {
    version: 5,
    services,
    workflows: cleaned,
    stateMachines: allSMs,
  };
  return JSON.stringify(payload);
}

function isWorkflowLike(wf: unknown): wf is Workflow {
  return (
    typeof wf === 'object' &&
    wf !== null &&
    'id' in wf &&
    'name' in wf &&
    'nodes' in wf &&
    'edges' in wf &&
    Array.isArray((wf as Workflow).nodes) &&
    Array.isArray((wf as Workflow).edges)
  );
}

function syncHydratedWithErd() {
  const diag = useDiagramStore.getState();
  if (diag.nodes.length > 0) {
    useWorkflowStore.getState().syncEntitiesToServices(erdEntitiesFromGraph(diag.nodes, diag.edges));
  }
}

/**
 * Hydrate services & workflows from cloud data into the store.
 * Supports both v5 `{ version: 5, services, workflows, stateMachines }` envelopes and legacy `Workflow[]` arrays.
 * Tolerates null/absent/corrupt JSON without throwing.
 */
export function hydrateWorkflowsFromCloud(workflowsJson: string | null | undefined): void {
  if (!workflowsJson) {
    useWorkflowStore.setState({ services: [], workflows: [], stateMachines: [], activeId: null, highlight: null });
    syncHydratedWithErd();
    return;
  }

  try {
    const parsed = JSON.parse(workflowsJson);

    // v5 envelope format
    if (
      parsed &&
      typeof parsed === 'object' &&
      !Array.isArray(parsed) &&
      Array.isArray((parsed as Partial<CloudServicesEnvelope>).workflows)
    ) {
      const env = parsed as Partial<CloudServicesEnvelope>;
      const rawWorkflows = (env.workflows ?? []).filter(isWorkflowLike);
      const rawServices = Array.isArray(env.services) ? env.services : [];
      const { services, workflows } = migrateLegacyWorkflows(rawWorkflows, rawServices);
      const stateMachines = collectStateMachines(workflows, Array.isArray(env.stateMachines) ? env.stateMachines : []);
      const activeId = workflows.length > 0 ? workflows[0].id : null;
      useWorkflowStore.setState({ services, workflows, stateMachines, activeId, highlight: null });
      syncHydratedWithErd();
      return;
    }

    // Legacy v2-v4 array format
    if (!Array.isArray(parsed)) {
      console.warn('Cloud workflows data is not an array or v5 envelope, ignoring');
      useWorkflowStore.setState({ services: [], workflows: [], stateMachines: [], activeId: null, highlight: null });
      syncHydratedWithErd();
      return;
    }

    const rawWorkflows = parsed.filter(isWorkflowLike);
    const { services, workflows } = migrateLegacyWorkflows(rawWorkflows, []);
    const stateMachines = collectStateMachines(workflows, []);
    const activeId = workflows.length > 0 ? workflows[0].id : null;
    useWorkflowStore.setState({ services, workflows, stateMachines, activeId, highlight: null });
    syncHydratedWithErd();
  } catch (err) {
    console.error('Failed to parse cloud workflows JSON:', err);
    useWorkflowStore.setState({ services: [], workflows: [], stateMachines: [], activeId: null, highlight: null });
    syncHydratedWithErd();
  }
}
