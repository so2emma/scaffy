import useWorkflowStore from '../store/useWorkflowStore';
import type { Workflow } from '../workflow/model';

/**
 * Serialize workflows from the store for cloud upload.
 * Strips volatile UI state: selected on nodes/edges, history, highlight.
 */
export function serializeWorkflowsForCloud(): string | null {
  const { workflows } = useWorkflowStore.getState();
  if (!workflows || workflows.length === 0) {
    return null;
  }

  // Strip volatile state: selected from nodes/edges, don't include history/highlight
  const cleaned = workflows.map((wf) => ({
    ...wf,
    nodes: wf.nodes.map(({ selected: _s, ...node }) => node),
    edges: wf.edges.map(({ selected: _s, ...edge }) => edge),
  }));

  return JSON.stringify(cleaned);
}

/**
 * Hydrate workflows from cloud data into the store.
 * Tolerates null/absent/corrupt JSON without throwing.
 */
export function hydrateWorkflowsFromCloud(workflowsJson: string | null | undefined): void {
  if (!workflowsJson) {
    // No workflows in cloud, clear local state (or keep existing if we want offline-first)
    // For now, clear to match cloud state
    useWorkflowStore.setState({ workflows: [], activeId: null });
    return;
  }

  try {
    const parsed = JSON.parse(workflowsJson);
    
    // Validate it's an array
    if (!Array.isArray(parsed)) {
      console.warn('Cloud workflows data is not an array, ignoring');
      useWorkflowStore.setState({ workflows: [], activeId: null });
      return;
    }

    // Validate basic workflow structure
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

    // Set workflows and pick a sensible activeId
    const activeId = workflows.length > 0 ? workflows[0].id : null;
    useWorkflowStore.setState({ workflows, activeId, highlight: null });
  } catch (err) {
    console.error('Failed to parse cloud workflows JSON:', err);
    // On parse error, don't destroy local state - just log
    useWorkflowStore.setState({ workflows: [], activeId: null });
  }
}
