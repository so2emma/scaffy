import {
  newId,
  type CrudRole,
  type CustomDtoField,
  type MethodParam,
  type NodeConfig,
  type NodeKind,
  type OperationExposure,
  type ServiceDefinition,
  type WFEdge,
  type WFNode,
  type Workflow,
} from './model';
import { getNodeDef } from './nodeDefs';
import { layoutNodes, type ErdEntity } from './graph';

export const ALL_CRUD_ROLES: CrudRole[] = ['getAll', 'getById', 'create', 'update', 'delete'];

const uncap = (s: string) => (s ? s.charAt(0).toLowerCase() + s.slice(1) : 'entity');

export function defaultServiceName(entityName: string): string {
  const clean = entityName.trim();
  if (!clean) return 'EntityService';
  return clean.endsWith('Service') ? clean : `${clean}Service`;
}

function pluralizeSegment(word: string): string {
  if (!word) return 'items';
  if (/(?:s|x|z|ch|sh)$/.test(word)) return `${word}es`;
  if (/[^aeiou]y$/.test(word)) return `${word.slice(0, -1)}ies`;
  return `${word}s`;
}

/** Builds clean REST base path for an entity service, e.g. Order -> /api/orders, Category -> /api/categories. */
export function defaultBasePath(entityName: string): string {
  const clean = entityName.trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '');
  return `/api/${pluralizeSegment(clean || 'item')}`;
}

export function standaloneBasePath(serviceName: string): string {
  const base = serviceName
    .replace(/Service$/i, '')
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .replace(/[^A-Za-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .toLowerCase();
  return `/api/${base || 'service'}`;
}

export function toMethodName(raw: string): string {
  const words = raw
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[^A-Za-z0-9]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (!words.length) return 'execute';
  const camel = words
    .map((w, i) => (i === 0 ? w.toLowerCase() : w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()))
    .join('');
  return /^\d/.test(camel) ? `op${camel}` : camel;
}

function pkTypeOf(entity: ErdEntity): string {
  const pk = entity.attributes.find((a) => a.primaryKey);
  if (!pk) return 'Long';
  if (pk.type === 'Enum') return `${entity.name}${pk.name.charAt(0).toUpperCase()}${pk.name.slice(1)}`;
  return pk.type || 'Long';
}

class OpFlowBuilder {
  nodes: WFNode[] = [];
  edges: WFEdge[] = [];

  step(kind: NodeKind, title: string, config: Partial<NodeConfig> = {}): string {
    const id = newId('n');
    this.nodes.push({
      id,
      type: 'wf',
      position: { x: 0, y: 0 },
      data: { kind, title, config: { ...getNodeDef(kind).defaults(), ...config } },
      ...(kind === 'entry.method' || kind.startsWith('trigger.') ? { deletable: false } : {}),
    });
    return id;
  }

  link(source: string, target: string, handle = 'next') {
    this.edges.push({ id: newId('e'), source, sourceHandle: handle, target, type: 'wf' });
    return this;
  }

  chain(...ids: string[]) {
    for (let i = 0; i < ids.length - 1; i++) this.link(ids[i], ids[i + 1]);
    return this;
  }
}

export function formatEntrySummary(
  exposure: OperationExposure | undefined,
  basePath: string | undefined,
  methodName: string,
): string {
  if (!exposure) return `${methodName}()`;
  const cleanBase = (basePath ?? '').replace(/\/+$/, '');
  switch (exposure.kind) {
    case 'rest': {
      const sub = exposure.subPath ? (exposure.subPath.startsWith('/') ? exposure.subPath : `/${exposure.subPath}`) : '';
      return `${exposure.httpMethod ?? 'POST'} ${cleanBase}${sub || ''}`;
    }
    case 'internal':
      return `Internal · ${methodName}()`;
    case 'schedule':
      return `Cron ${exposure.cron || '0 0 9 * * *'}`;
    case 'webhook':
      return `Webhook POST ${exposure.webhookPath || '/webhooks/hook'}`;
    case 'entityEvent':
      return `On ${exposure.eventEntity || 'Record'} ${exposure.eventType || 'created'}`;
  }
}

/** Builds one default visual CRUD operation flow for an ERD entity. */
export function buildCrudOperation(
  serviceId: string,
  entity: ErdEntity,
  role: CrudRole,
  basePath = defaultBasePath(entity.name),
  existingId?: string,
): Workflow {
  const E = entity.name;
  const v = uncap(E);
  const pkType = pkTypeOf(entity);
  const ts = new Date().toISOString();
  const f = new OpFlowBuilder();

  let params: MethodParam[] = [];
  let returnType = `${E}ResponseDto`;
  let readOnly = false;
  let description = '';
  let exposure: OperationExposure;

  switch (role) {
    case 'getAll': {
      readOnly = true;
      params = [{ name: 'pageable', type: 'Pageable', source: 'pageable', required: true }];
      returnType = `Page<${E}ResponseDto>`;
      description = `Retrieve a paginated list of ${E} records.`;
      exposure = {
        kind: 'rest',
        httpMethod: 'GET',
        subPath: '',
        statusCode: 200,
        openApiSummary: `Get all ${E} records with pagination`,
      };
      const entry = f.step('entry.method', `GET ${basePath}`, {
        path: formatEntrySummary(exposure, basePath, 'getAll'),
      });
      const find = f.step('data.find', `Find all ${E}s (paged)`, {
        entity: E,
        mode: 'page',
        output: 'page',
      });
      const ret = f.step('control.return', `Return Page<${E}ResponseDto>`, {
        returnExpr: '{{page}}',
        mapWithMapper: true,
      });
      f.chain(entry, find, ret);
      break;
    }
    case 'getById': {
      readOnly = true;
      params = [{ name: 'id', type: pkType, source: 'path', required: true }];
      returnType = `${E}ResponseDto`;
      description = `Retrieve a single ${E} record by primary key.`;
      exposure = {
        kind: 'rest',
        httpMethod: 'GET',
        subPath: '/{id}',
        statusCode: 200,
        openApiSummary: `Get ${E} by ID`,
      };
      const entry = f.step('entry.method', `GET ${basePath}/{id}`, {
        path: formatEntrySummary(exposure, basePath, 'getById'),
      });
      const find = f.step('data.find', `Find ${E} by ID`, {
        entity: E,
        mode: 'byId',
        id: '{{id}}',
        orThrowNotFound: true,
        output: v,
      });
      const ret = f.step('control.return', `Return ${E}ResponseDto`, {
        returnExpr: `{{${v}}}`,
        mapWithMapper: true,
      });
      f.chain(entry, find, ret);
      break;
    }
    case 'create': {
      params = [{ name: 'dto', type: `${E}RequestDto`, source: 'body', required: true }];
      returnType = `${E}ResponseDto`;
      description = `Validate, map, and persist a new ${E} record.`;
      exposure = {
        kind: 'rest',
        httpMethod: 'POST',
        subPath: '',
        statusCode: 201,
        openApiSummary: `Create a new ${E}`,
      };
      const entry = f.step('entry.method', `POST ${basePath}`, {
        path: formatEntrySummary(exposure, basePath, 'create'),
      });
      const map = f.step('map.toEntity', `Map DTO → ${E}`, {
        entity: E,
        dtoVar: '{{dto}}',
        resolveRelations: true,
        output: v,
      });
      const save = f.step('data.save', `Save ${E}`, {
        entity: E,
        target: `{{${v}}}`,
        output: 'saved',
      });
      const ret = f.step('control.return', `Return ${E}ResponseDto`, {
        returnExpr: '{{saved}}',
        mapWithMapper: true,
      });
      f.chain(entry, map, save, ret);
      break;
    }
    case 'update': {
      params = [
        { name: 'id', type: pkType, source: 'path', required: true },
        { name: 'dto', type: `${E}RequestDto`, source: 'body', required: true },
      ];
      returnType = `${E}ResponseDto`;
      description = `Load an existing ${E}, apply DTO updates, and save.`;
      exposure = {
        kind: 'rest',
        httpMethod: 'PUT',
        subPath: '/{id}',
        statusCode: 200,
        openApiSummary: `Update an existing ${E}`,
      };
      const entry = f.step('entry.method', `PUT ${basePath}/{id}`, {
        path: formatEntrySummary(exposure, basePath, 'update'),
      });
      const find = f.step('data.find', `Find ${E} by ID`, {
        entity: E,
        mode: 'byId',
        id: '{{id}}',
        orThrowNotFound: true,
        output: v,
      });
      const patch = f.step('map.updateFromDto', `Update ${E} from DTO`, {
        entity: E,
        target: `{{${v}}}`,
        dtoVar: '{{dto}}',
        resolveRelations: true,
      });
      const save = f.step('data.save', `Save ${E}`, {
        entity: E,
        target: `{{${v}}}`,
        output: 'saved',
      });
      const ret = f.step('control.return', `Return ${E}ResponseDto`, {
        returnExpr: '{{saved}}',
        mapWithMapper: true,
      });
      f.chain(entry, find, patch, save, ret);
      break;
    }
    case 'delete': {
      params = [{ name: 'id', type: pkType, source: 'path', required: true }];
      returnType = 'void';
      description = entity.softDelete
        ? `Soft-delete ${E} by primary key (sets deletedAt).`
        : `Delete ${E} by primary key.`;
      exposure = {
        kind: 'rest',
        httpMethod: 'DELETE',
        subPath: '/{id}',
        statusCode: 204,
        openApiSummary: `Delete ${E} by ID`,
      };
      const entry = f.step('entry.method', `DELETE ${basePath}/{id}`, {
        path: formatEntrySummary(exposure, basePath, 'delete'),
      });
      const del = f.step('data.delete', entity.softDelete ? `Soft-delete ${E}` : `Delete ${E}`, {
        entity: E,
        deleteById: true,
        id: '{{id}}',
        target: '',
        orThrowNotFound: true,
      });
      const ret = f.step('control.return', 'Return 204 No Content', {
        returnExpr: '',
        mapWithMapper: false,
      });
      f.chain(entry, del, ret);
      break;
    }
  }

  return {
    id: existingId ?? newId('op'),
    serviceId,
    methodName: role,
    name: role,
    description,
    enabled: true,
    crudRole: role,
    customized: false,
    params,
    returnType,
    readOnly,
    exposure,
    nodes: layoutNodes(f.nodes, f.edges),
    edges: f.edges,
    createdAt: ts,
    updatedAt: ts,
  };
}

/** Auto-scaffolds a complete entity ServiceDefinition + its 5 default CRUD operations. */
export function buildDefaultEntityService(entity: ErdEntity): {
  service: ServiceDefinition;
  operations: Workflow[];
} {
  const ts = new Date().toISOString();
  const basePath = defaultBasePath(entity.name);
  const service: ServiceDefinition = {
    id: newId('svc'),
    name: defaultServiceName(entity.name),
    kind: 'entity',
    entityName: entity.name,
    basePath,
    enabled: true,
    deletedCrudRoles: [],
    createdAt: ts,
    updatedAt: ts,
  };
  const operations = ALL_CRUD_ROLES.map((role) => buildCrudOperation(service.id, entity, role, basePath));
  return { service, operations };
}

/** Refreshes an untouched default CRUD operation when PK type, entity name, or softDelete changes. */
export function refreshDefaultCrudOperation(op: Workflow, entity: ErdEntity, basePath: string): Workflow {
  if (!op.crudRole || op.customized) return op;
  const rebuilt = buildCrudOperation(op.serviceId ?? '', entity, op.crudRole, basePath, op.id);
  return {
    ...rebuilt,
    enabled: op.enabled,
    createdAt: op.createdAt,
    backgroundJob: op.backgroundJob,
  };
}

export interface CustomOperationSpec {
  service: ServiceDefinition;
  name: string;
  methodName?: string;
  description?: string;
  exposure: OperationExposure;
  params?: MethodParam[];
  customInputFields?: CustomDtoField[];
  returnType?: string;
  readOnly?: boolean;
  entity?: ErdEntity;
}

/** Builds a clean starter flow for a custom method inside an entity or standalone service. */
export function buildCustomOperation(spec: CustomOperationSpec): Workflow {
  const methodName = spec.methodName?.trim() || toMethodName(spec.name);
  const ts = new Date().toISOString();
  const f = new OpFlowBuilder();

  const summary = formatEntrySummary(spec.exposure, spec.service.basePath, methodName);
  const entry = f.step('entry.method', summary, { path: summary });

  // Seed sensible starter step(s) if bound to an entity with a path `{id}`
  const hasIdParam = (spec.params ?? []).some((p) => p.name === 'id');
  const ent = spec.entity;
  if (ent && hasIdParam) {
    const v = uncap(ent.name);
    const find = f.step('data.find', `Find ${ent.name} by ID`, {
      entity: ent.name,
      mode: 'byId',
      id: '{{id}}',
      orThrowNotFound: true,
      output: v,
    });
    const isVoid = !spec.returnType || spec.returnType === 'void';
    const ret = f.step('control.return', isVoid ? 'Return void' : `Return ${spec.returnType}`, {
      returnExpr: isVoid ? '' : `{{${v}}}`,
      mapWithMapper: !isVoid && Boolean(spec.returnType?.includes('ResponseDto')),
    });
    f.chain(entry, find, ret);
  } else {
    const isVoid = !spec.returnType || spec.returnType === 'void';
    const ret = f.step('control.return', isVoid ? 'Return void' : `Return ${spec.returnType}`, {
      returnExpr: '',
      mapWithMapper: false,
    });
    f.chain(entry, ret);
  }

  return {
    id: newId('op'),
    serviceId: spec.service.id,
    methodName,
    name: spec.name.trim() || methodName,
    description: spec.description ?? '',
    enabled: true,
    customized: true,
    params: spec.params ?? [],
    ...(spec.customInputFields?.length ? { customInputFields: spec.customInputFields } : {}),
    returnType: spec.returnType ?? 'void',
    readOnly: Boolean(spec.readOnly),
    exposure: spec.exposure,
    nodes: layoutNodes(f.nodes, f.edges),
    edges: f.edges,
    createdAt: ts,
    updatedAt: ts,
  };
}
