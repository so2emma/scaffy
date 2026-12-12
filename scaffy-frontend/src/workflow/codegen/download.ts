import type { Edge } from '@xyflow/react';
import type { EntityNode, RelationshipConfig } from '../../store/useDiagramStore';
import { useDiagramStore } from '../../store/useDiagramStore';
import useWorkflowStore, { collectStateMachines } from '../../store/useWorkflowStore';
import type { ErdEntity, ErdRelation } from '../graph';
import {
  buildWorkflowIntegrationSpec,
  generateWorkflowsSpring,
  type GeneratedWorkflows,
  type WorkflowIntegrationSpec,
} from './springBoot';
import { buildDiagramPayloadWithServices } from './serviceSpec';
import { downloadBlob, mergeIntoProjectZip, projectFolder } from './package';

export const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8080';

/**
 * Converts ERD React Flow nodes and relationship edges into full workflow-ready ErdEntity context,
 * mirroring SpringBootCodeGenerator.prepareEntityModel() relationship perspectives.
 */
export function erdEntitiesFromGraph(nodes: EntityNode[], edges: Edge[] = []): ErdEntity[] {
  const byNodeId = new Map(nodes.map((n) => [n.id, n]));
  const relMap = new Map<string, ErdRelation[]>();
  const pushRel = (entityName: string, rel: ErdRelation) => {
    if (!rel.fieldName.trim()) return;
    const list = relMap.get(entityName) ?? [];
    if (!list.some((r) => r.fieldName === rel.fieldName)) {
      list.push(rel);
      relMap.set(entityName, list);
    }
  };

  for (const edge of edges) {
    const src = byNodeId.get(edge.source);
    const tgt = byNodeId.get(edge.target);
    if (!src || !tgt) continue;
    const cfg = (edge.data ?? {}) as Partial<RelationshipConfig>;
    const rawType = cfg.type ?? 'ONE_TO_MANY';
    const fromField = (cfg.fromField ?? '').trim();
    const toField = (cfg.toField ?? '').trim();
    const fromNullable = cfg.fromNullable !== false;
    const toNullable = cfg.toNullable !== false;

    if (fromField) {
      const isCollection = rawType === 'ONE_TO_MANY' || rawType === 'MANY_TO_MANY';
      const owner = rawType !== 'ONE_TO_MANY';
      pushRel(src.data.name, {
        fieldName: fromField,
        targetEntity: tgt.data.name,
        type: rawType,
        isCollection,
        owner,
        nullable: fromNullable,
      });
    }

    if (toField) {
      let invType: ErdRelation['type'] = rawType;
      let invOwner = false;
      if (rawType === 'MANY_TO_ONE') {
        invType = 'ONE_TO_MANY';
        invOwner = false;
      } else if (rawType === 'ONE_TO_MANY') {
        invType = 'MANY_TO_ONE';
        invOwner = true;
      } else {
        invOwner = false;
      }
      const isCollection = invType === 'ONE_TO_MANY' || invType === 'MANY_TO_MANY';
      pushRel(tgt.data.name, {
        fieldName: toField,
        targetEntity: src.data.name,
        type: invType,
        isCollection,
        owner: invOwner,
        nullable: toNullable,
      });
    }
  }

  return nodes.map((n) => ({
    name: n.data.name,
    tableName: n.data.tableName || undefined,
    softDelete: Boolean(n.data.softDelete),
    attributes: n.data.attributes.map((a) => ({
      name: a.name,
      type: a.type,
      primaryKey: a.primaryKey,
      enumValues: a.enumValues,
      nullable: a.nullable,
      unique: a.unique,
      defaultValue: a.defaultValue,
      validation: a.validation,
    })),
    relations: relMap.get(n.data.name) ?? [],
  }));
}

export function erdEntitiesFromNodes(nodes: EntityNode[], edges: Edge[] = []): ErdEntity[] {
  return erdEntitiesFromGraph(nodes, edges);
}

export function erdEntitiesFromStore(): ErdEntity[] {
  const { nodes, edges } = useDiagramStore.getState();
  return erdEntitiesFromGraph(nodes, edges);
}

export function generateAllWorkflows(): GeneratedWorkflows | null {
  const { targetFramework, basePackage, enabledFeatures } = useDiagramStore.getState();
  const { workflows, stateMachines } = useWorkflowStore.getState();
  if (targetFramework !== 'SPRING_BOOT' || workflows.length === 0) return null;
  const shared = collectStateMachines(workflows, stateMachines);
  return generateWorkflowsSpring(workflows, erdEntitiesFromStore(), {
    basePackage,
    features: enabledFeatures,
    sharedStateMachines: shared,
  });
}

export function buildCurrentWorkflowIntegration(frameworkOverride?: string): WorkflowIntegrationSpec | undefined {
  const { targetFramework, enabledFeatures, nodes, edges } = useDiagramStore.getState();
  const fw = frameworkOverride ?? targetFramework;
  const { workflows, stateMachines } = useWorkflowStore.getState();
  if (fw !== 'SPRING_BOOT' || workflows.length === 0) return undefined;
  const shared = collectStateMachines(workflows, stateMachines);
  const spec = buildWorkflowIntegrationSpec(workflows, erdEntitiesFromGraph(nodes, edges), {
    features: enabledFeatures,
    sharedStateMachines: shared,
  });
  return spec.hasWorkflows ? spec : undefined;
}

export interface DownloadOutcome {
  activeServices: number;
  workflowFiles: number;
  skipped: GeneratedWorkflows['skipped'];
}

/**
 * Downloads the generated project from the backend using `DiagramDto.services` as the single source of truth.
 * Throws with the backend's message when generation fails.
 */
export async function downloadProject(
  replacements?: { from: string; to: string }[],
): Promise<DownloadOutcome> {
  const diagram = useDiagramStore.getState();
  const { services, workflows, stateMachines } = useWorkflowStore.getState();
  const shared = collectStateMachines(workflows, stateMachines);
  const schema = diagram.getDiagramSchema();
  const payload = buildDiagramPayloadWithServices(schema, services, workflows, shared);

  const res = await fetch(`${API_BASE}/api/scaffold/generate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new Error((await res.text()) || `Code generation failed (HTTP ${res.status})`);
  let blob = await res.blob();
  if (replacements && replacements.length > 0) {
    blob = await mergeIntoProjectZip(
      blob,
      {},
      projectFolder(diagram.projectName),
      replacements,
    );
  }
  downloadBlob(blob, `${diagram.projectName.toLowerCase()}-scaffold.zip`);
  const activeServiceCount = services.filter((s) => s.enabled).length;
  return { activeServices: activeServiceCount, workflowFiles: activeServiceCount, skipped: [] };
}
