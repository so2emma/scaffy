import { useDiagramStore, type Attribute, type EntityNode } from '../store/useDiagramStore';
import useWorkflowStore from '../store/useWorkflowStore';
import type { WorkflowTemplate } from './templates';

export interface TemplateResult {
  workflowId: string;
  addedEntities: string[];
  addedFields: string[];
}

/**
 * Creates a workflow from a template and makes sure the ERD contains the entities and fields it uses.
 * Existing entities are never modified except to append missing fields.
 */
export function applyTemplate(tpl: WorkflowTemplate): TemplateResult {
  const diagram = useDiagramStore.getState();
  const addedEntities: string[] = [];
  const addedFields: string[] = [];
  const toAttr = (a: WorkflowTemplate['entities'][number]['attributes'][number]): Attribute => ({
    name: a.name,
    type: a.type,
    enumValues: a.enumValues,
    primaryKey: !!a.primaryKey,
    nullable: a.primaryKey ? false : a.nullable ?? true,
    unique: !!a.unique,
    defaultValue: null,
  });

  let nodes = diagram.nodes;
  let changed = false;
  const maxX = nodes.reduce((m, n) => Math.max(m, n.position.x), -400);
  let offset = 0;
  for (const ent of tpl.entities) {
    const existing = nodes.find((n) => n.data.name === ent.name);
    if (!existing) {
      const node: EntityNode = {
        id: `entity_${Date.now()}_${ent.name}`,
        type: 'entityNode',
        position: { x: maxX + 420 + offset * 380, y: 60 },
        data: { name: ent.name, tableName: ent.tableName, attributes: ent.attributes.map(toAttr) },
      };
      offset++;
      nodes = [...nodes, node];
      addedEntities.push(ent.name);
      changed = true;
    } else {
      const have = new Set(existing.data.attributes.map((a) => a.name));
      const missing = ent.attributes.filter((a) => !have.has(a.name) && !a.primaryKey);
      if (missing.length) {
        nodes = nodes.map((n) =>
          n.id === existing.id ? { ...n, data: { ...n.data, attributes: [...n.data.attributes, ...missing.map(toAttr)] } } : n,
        );
        missing.forEach((m) => addedFields.push(`${ent.name}.${m.name}`));
        changed = true;
      }
    }
  }
  if (changed) {
    diagram.takeSnapshot();
    useDiagramStore.setState({ nodes });
  }
  const workflowId = useWorkflowStore.getState().addWorkflow(tpl.build());
  return { workflowId, addedEntities, addedFields };
}
