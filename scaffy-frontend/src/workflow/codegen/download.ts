import type { EntityNode } from '../../store/useDiagramStore';
import { useDiagramStore } from '../../store/useDiagramStore';
import useWorkflowStore from '../../store/useWorkflowStore';
import type { ErdEntity } from '../graph';
import { generateWorkflowsSpring, type GeneratedWorkflows } from './springBoot';
import { downloadBlob, mergeIntoProjectZip, projectFolder } from './package';

export const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8080';

export function erdEntitiesFromNodes(nodes: EntityNode[]): ErdEntity[] {
  return nodes.map((n) => ({
    name: n.data.name,
    attributes: n.data.attributes.map((a) => ({
      name: a.name,
      type: a.type,
      primaryKey: a.primaryKey,
      enumValues: a.enumValues,
    })),
  }));
}

export function erdEntitiesFromStore(): ErdEntity[] {
  return erdEntitiesFromNodes(useDiagramStore.getState().nodes);
}

export function generateAllWorkflows(): GeneratedWorkflows | null {
  const { targetFramework, basePackage, enabledFeatures } = useDiagramStore.getState();
  const { workflows } = useWorkflowStore.getState();
  if (targetFramework !== 'SPRING_BOOT' || workflows.length === 0) return null;
  return generateWorkflowsSpring(workflows, erdEntitiesFromStore(), { basePackage, features: enabledFeatures });
}

export interface DownloadOutcome {
  workflowFiles: number;
  skipped: GeneratedWorkflows['skipped'];
}

/**
 * Downloads the generated project from the backend and adds workflow code (Spring Boot only).
 * Throws with the backend's message when generation fails.
 */
export async function downloadProject(
  replacements?: { from: string; to: string }[],
): Promise<DownloadOutcome> {
  const diagram = useDiagramStore.getState();
  const schema = diagram.getDiagramSchema();
  const res = await fetch(`${API_BASE}/api/scaffold/generate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    body: JSON.stringify(schema),
  });
  if (!res.ok) throw new Error((await res.text()) || `Code generation failed (HTTP ${res.status})`);
  let blob = await res.blob();
  const gen = generateAllWorkflows();
  const count = gen ? Object.keys(gen.files).length : 0;
  if ((gen && count) || (replacements && replacements.length > 0)) {
    blob = await mergeIntoProjectZip(
      blob,
      gen?.files ?? {},
      projectFolder(diagram.projectName),
      replacements,
    );
  }
  downloadBlob(blob, `${diagram.projectName.toLowerCase()}-scaffold.zip`);
  return { workflowFiles: count, skipped: gen?.skipped ?? [] };
}
