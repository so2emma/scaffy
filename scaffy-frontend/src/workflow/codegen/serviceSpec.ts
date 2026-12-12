import type { DiagramSchemaExport } from '../../store/useDiagramStore';
import type { ServiceDefinition, StateMachine, Workflow } from '../model';

export interface BackendServiceSpec {
  id: string;
  name: string;
  kind: 'entity' | 'standalone';
  entityName?: string;
  basePath?: string;
  enabled: boolean;
  operations: BackendServiceOperationSpec[];
}

export interface BackendServiceOperationSpec {
  id: string;
  methodName: string;
  name: string;
  description: string;
  enabled: boolean;
  crudRole?: string;
  customized: boolean;
  params: Workflow['params'];
  customInputFields?: Workflow['customInputFields'];
  returnType?: string;
  readOnly?: boolean;
  exposure?: Workflow['exposure'];
  nodes: {
    id: string;
    kind: string;
    title: string;
    config: Record<string, unknown>;
  }[];
  edges: {
    id: string;
    source: string;
    sourceHandle: string;
    target: string;
  }[];
  backgroundJob?: Workflow['backgroundJob'];
}

export interface BackendStateMachineSpec {
  id: string;
  name: string;
  entity: string;
  field: string;
  initialState?: string;
  transitions: { from: string; to: string }[];
}

/**
 * Serializes frontend ServiceDefinitions, operations (Workflows), and shared StateMachines
 * into the exact DTO shape accepted by Spring Boot's `DiagramDto.services` & `DiagramDto.stateMachines`.
 */
export function serializeServicesForBackend(
  services: ServiceDefinition[],
  workflows: Workflow[],
  stateMachines: StateMachine[],
): {
  services: BackendServiceSpec[];
  stateMachines: BackendStateMachineSpec[];
} {
  const opsBySvc = new Map<string, Workflow[]>();
  for (const wf of workflows) {
    if (!wf.serviceId) continue;
    const list = opsBySvc.get(wf.serviceId) ?? [];
    list.push(wf);
    opsBySvc.set(wf.serviceId, list);
  }

  const serializedServices: BackendServiceSpec[] = services.map((svc) => {
    const ops = opsBySvc.get(svc.id) ?? [];
    return {
      id: svc.id,
      name: svc.name,
      kind: svc.kind,
      ...(svc.entityName ? { entityName: svc.entityName } : {}),
      ...(svc.basePath ? { basePath: svc.basePath } : {}),
      enabled: svc.enabled,
      operations: ops.map((op) => ({
        id: op.id,
        methodName: op.methodName || op.name,
        name: op.name,
        description: op.description || '',
        enabled: op.enabled,
        ...(op.crudRole ? { crudRole: op.crudRole } : {}),
        customized: Boolean(op.customized),
        params: op.params ?? [],
        ...(op.customInputFields?.length ? { customInputFields: op.customInputFields } : {}),
        ...(op.returnType ? { returnType: op.returnType } : {}),
        readOnly: Boolean(op.readOnly),
        ...(op.exposure ? { exposure: op.exposure } : {}),
        nodes: op.nodes.map((n) => ({
          id: n.id,
          kind: n.data.kind,
          title: n.data.title,
          config: (n.data.config ?? {}) as Record<string, unknown>,
        })),
        edges: op.edges.map((e) => ({
          id: e.id,
          source: e.source,
          sourceHandle: e.sourceHandle,
          target: e.target,
        })),
        ...(op.backgroundJob ? { backgroundJob: op.backgroundJob } : {}),
      })),
    };
  });

  const serializedSMs: BackendStateMachineSpec[] = stateMachines.map((sm) => ({
    id: sm.id,
    name: sm.name,
    entity: sm.entity,
    field: sm.field,
    ...(sm.initialState ? { initialState: sm.initialState } : {}),
    transitions: sm.transitions ?? [],
  }));

  return { services: serializedServices, stateMachines: serializedSMs };
}

/**
 * Builds the unified `DiagramDto` payload sent to `/api/scaffold/generate` and `/api/scaffold/preview/all`.
 * Only attaches `services` when targeting Spring Boot and at least one service exists.
 */
export function buildDiagramPayloadWithServices(
  schema: DiagramSchemaExport,
  services: ServiceDefinition[],
  workflows: Workflow[],
  stateMachines: StateMachine[],
  frameworkOverride?: string,
): DiagramSchemaExport & {
  services?: BackendServiceSpec[];
  stateMachines?: BackendStateMachineSpec[];
} {
  const fw = frameworkOverride ?? schema.targetFramework;
  if (fw !== 'SPRING_BOOT' || services.length === 0) {
    return frameworkOverride ? { ...schema, targetFramework: frameworkOverride } : schema;
  }
  const { services: serializedServices, stateMachines: serializedSMs } = serializeServicesForBackend(
    services,
    workflows,
    stateMachines,
  );
  return {
    ...schema,
    ...(frameworkOverride ? { targetFramework: frameworkOverride } : {}),
    services: serializedServices,
    ...(serializedSMs.length > 0 ? { stateMachines: serializedSMs } : {}),
  };
}
