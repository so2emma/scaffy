import useWorkflowStore, { collectStateMachines } from '../store/useWorkflowStore';
import type { StateMachine, Workflow } from '../workflow/model';

/**
 * Serialize workflows from the store for cloud upload.
 * Strips volatile UI state: selected on nodes/edges, history, highlight.
 * Preserves project-level shared state machines by attaching any referenced/shared machines so cloud payloads stay self-contained.
 */
export function serializeWorkflowsForCloud(): string | null {
  const { workflows, stateMachines } = useWorkflowStore.getState();
  if (!workflows || workflows.length === 0) {
    return null;
  }

  const allSMs = collectStateMachines(workflows, stateMachines);

  // Strip volatile state: selected from nodes/edges, don't include history/highlight
  const cleaned = workflows.map((wf, idx) => {
    const ownedMap = new Map<string, StateMachine>();
    for (const sm of wf.stateMachines ?? []) ownedMap.set(sm.id, sm);
    // Attach any shared state machine referenced by this workflow (and unreferenced project machines on first workflow)
    for (const n of wf.nodes) {
      if (n.data.kind === 'state.transition' && n.data.config.stateMachineId) {
        const found = allSMs.find((m) => m.id === n.data.config.stateMachineId);
        if (found) ownedMap.set(found.id, found);
      }
    }
    if (idx === 0) {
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
  });

  return JSON.stringify(cleaned);
}

/**
 * Hydrate workflows from cloud data into the store.
 * Tolerates null/absent/corrupt JSON without throwing.
 */
export function hydrateWorkflowsFromCloud(workflowsJson: string | null | undefined): void {
  if (!workflowsJson) {
    useWorkflowStore.setState({ workflows: [], stateMachines: [], activeId: null });
    return;
  }

  try {
    const parsed = JSON.parse(workflowsJson);

    if (!Array.isArray(parsed)) {
      console.warn('Cloud workflows data is not an array, ignoring');
      useWorkflowStore.setState({ workflows: [], stateMachines: [], activeId: null });
      return;
    }

    const workflows = parsed.filter((wf: unknown): wf is Workflow => {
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
    });

    const stateMachines = collectStateMachines(workflows, []);
    const activeId = workflows.length > 0 ? workflows[0].id : null;
    useWorkflowStore.setState({ workflows, stateMachines, activeId, highlight: null });
  } catch (err) {
    console.error('Failed to parse cloud workflows JSON:', err);
    useWorkflowStore.setState({ workflows: [], stateMachines: [], activeId: null });
  }
}
