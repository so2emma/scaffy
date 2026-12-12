import { useDiagramStore, type Attribute, type EntityNode } from '../store/useDiagramStore';
import useWorkflowStore from '../store/useWorkflowStore';
import { erdEntitiesFromGraph } from './codegen/download';
import { renameEntityInWorkflow } from './schemaSync';
import type { WorkflowTemplate } from './templates';

export interface TemplateResult {
  workflowId: string;
  addedEntities: string[];
  addedFields: string[];
  mappedEntities: Record<string, string>;
}

/** Sentinel value meaning "create a brand new entity from the template definition". */
export const CREATE_NEW_ENTITY = '__CREATE_NEW__';

/**
 * Creates a workflow from a template and ensures the ERD contains the entities and fields it uses.
 * Optional `entityMapping` maps a template entity role (e.g. `PurchaseOrder`) to an existing ERD entity name
 * (e.g. `Order`) so users avoid duplicate entities.
 */
export function applyTemplate(
  tpl: WorkflowTemplate,
  entityMapping: Record<string, string> = {},
): TemplateResult {
  const diagram = useDiagramStore.getState();
  const addedEntities: string[] = [];
  const addedFields: string[] = [];
  const mappedEntities: Record<string, string> = {};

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
    const requestedTarget = entityMapping[ent.name];
    const targetName =
      requestedTarget && requestedTarget !== CREATE_NEW_ENTITY ? requestedTarget : ent.name;
    const existing = nodes.find((n) => n.data.name === targetName);

    if (targetName !== ent.name && existing) {
      mappedEntities[ent.name] = existing.data.name;
    }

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
          n.id === existing.id
            ? { ...n, data: { ...n.data, attributes: [...n.data.attributes, ...missing.map(toAttr)] } }
            : n,
        );
        missing.forEach((m) => addedFields.push(`${existing.data.name}.${m.name}`));
        changed = true;
      }
    }
  }

  if (changed) {
    diagram.takeSnapshot();
    useDiagramStore.setState({ nodes });
    useWorkflowStore.getState().syncEntitiesToServices(erdEntitiesFromGraph(nodes, diagram.edges));
  }

  let built = tpl.build();
  for (const [templateRole, targetEntity] of Object.entries(mappedEntities)) {
    built = renameEntityInWorkflow(built, templateRole, targetEntity).workflow;
  }

  const workflowId = useWorkflowStore.getState().addWorkflow(built);
  return { workflowId, addedEntities, addedFields, mappedEntities };
}
