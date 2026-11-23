import type { NodeConfig, NodeKind } from './model';

export type NodeCategory = 'trigger' | 'data' | 'logic' | 'control' | 'integration';

export type FieldType =
  | 'text'
  | 'textarea'
  | 'number'
  | 'checkbox'
  | 'select'
  | 'entity'
  | 'entityField'
  | 'filters'
  | 'assignments'
  | 'conditions'
  | 'headers'
  | 'stateMachine'
  | 'stateMachineState'
  | 'serviceCall';

export interface FieldDef {
  key: keyof NodeConfig;
  label: string;
  type: FieldType;
  options?: { value: string; label: string }[];
  placeholder?: string;
  help?: string;
  required?: boolean;
  /** Values may contain {{variable}} placeholders. */
  template?: boolean;
  /** For entityField / filters / assignments: which config key holds the entity name. */
  entityKey?: keyof NodeConfig;
  /** For stateMachineState: which config key holds the state machine id. */
  stateMachineKey?: keyof NodeConfig;
  showIf?: (c: NodeConfig) => boolean;
}

export interface OutputDef {
  id: string;
  label: string;
}

/** Describes what a step stores in its output variable, used for variable suggestions. */
export type ProducedShape = 'record' | 'list' | 'value' | 'response' | 'none';

export interface NodeDef {
  kind: NodeKind;
  category: NodeCategory;
  label: string;
  description: string;
  icon: string;
  outputs: OutputDef[];
  fields: FieldDef[];
  defaults: () => NodeConfig;
  summary: (c: NodeConfig) => string;
  produces?: (c: NodeConfig) => ProducedShape;
}

export const CATEGORY_META: Record<NodeCategory, { label: string; color: string }> = {
  trigger: { label: 'Triggers', color: '#8b5cf6' },
  data: { label: 'Data', color: '#3b82f6' },
  logic: { label: 'Logic', color: '#f59e0b' },
  control: { label: 'Flow control', color: '#6366f1' },
  integration: { label: 'Integrations', color: '#10b981' },
};

const NEXT: OutputDef[] = [{ id: 'next', label: 'Next' }];

export const FILTER_OPS: { value: string; label: string }[] = [
  { value: 'eq', label: '=' },
  { value: 'neq', label: '≠' },
  { value: 'gt', label: '>' },
  { value: 'gte', label: '≥' },
  { value: 'lt', label: '<' },
  { value: 'lte', label: '≤' },
  { value: 'contains', label: 'contains' },
  { value: 'isNull', label: 'is empty' },
  { value: 'isNotNull', label: 'is not empty' },
];

export const opLabel = (op: string) => FILTER_OPS.find((o) => o.value === op)?.label ?? op;
export const opTakesValue = (op: string) => op !== 'isNull' && op !== 'isNotNull';

const outputField = (placeholder: string): FieldDef => ({
  key: 'output',
  label: 'Save result as',
  type: 'text',
  placeholder,
  help: 'Variable name later steps can reference, e.g. {{' + placeholder + '}}',
  required: true,
});

const filtersText = (filters?: { field: string; op: string; value: string }[]) =>
  filters && filters.length
    ? ' where ' +
      filters
        .map((f) => `${f.field || '?'} ${opLabel(f.op)}${opTakesValue(f.op) ? ' ' + (f.value || '?') : ''}`)
        .join(' and ')
    : '';

export const NODE_DEFS: NodeDef[] = [
  // ───────────── Triggers / Service Method Entry ─────────────
  {
    kind: 'entry.method',
    category: 'trigger',
    label: 'Service method',
    description: 'Entry point for a service operation (REST endpoint, internal method, cron, webhook, or event)',
    icon: 'Terminal',
    outputs: NEXT,
    fields: [],
    defaults: () => ({}),
    summary: (c) => c.path || 'Service method entry',
  },
  {
    kind: 'trigger.manual',
    category: 'trigger',
    label: 'API call',
    description: 'Runs when your app calls POST /api/workflows/{path}',
    icon: 'Play',
    outputs: NEXT,
    fields: [
      {
        key: 'path',
        label: 'Endpoint path',
        type: 'text',
        placeholder: 'process-order',
        help: 'The request body is available as {{input}}.',
        required: true,
      },
    ],
    defaults: () => ({ path: 'my-workflow' }),
    summary: (c) => `POST /api/workflows/${c.path || '…'}`,
  },
  {
    kind: 'trigger.schedule',
    category: 'trigger',
    label: 'Schedule',
    description: 'Runs on a cron schedule',
    icon: 'Clock',
    outputs: NEXT,
    fields: [
      {
        key: 'cron',
        label: 'Cron expression',
        type: 'text',
        placeholder: '0 0 9 * * *',
        help: 'Spring cron format with seconds: sec min hour day month weekday. "0 0 9 * * *" = every day at 09:00.',
        required: true,
      },
    ],
    defaults: () => ({ cron: '0 0 9 * * *' }),
    summary: (c) => describeCron(c.cron),
  },
  {
    kind: 'trigger.entity',
    category: 'trigger',
    label: 'Record event',
    description: 'Runs when a record is created, updated or deleted',
    icon: 'Database',
    outputs: NEXT,
    fields: [
      { key: 'entity', label: 'Entity', type: 'entity', required: true },
      {
        key: 'event',
        label: 'Event',
        type: 'select',
        options: [
          { value: 'created', label: 'Created' },
          { value: 'updated', label: 'Updated' },
          { value: 'deleted', label: 'Deleted' },
        ],
        help: 'The affected record is available as {{record}}. Runs after the transaction commits.',
      },
    ],
    defaults: () => ({ entity: '', event: 'created' }),
    summary: (c) => `When ${c.entity || 'a record'} is ${c.event || 'created'}`,
  },
  {
    kind: 'trigger.webhook',
    category: 'trigger',
    label: 'Webhook',
    description: 'Receives calls from external systems',
    icon: 'Webhook',
    outputs: NEXT,
    fields: [
      { key: 'path', label: 'Path', type: 'text', placeholder: '/webhooks/payments', required: true },
      {
        key: 'secret',
        label: 'Shared secret (optional)',
        type: 'text',
        placeholder: 'leave empty to accept any caller',
        help: 'If set, callers must send it in the X-Webhook-Secret header. The body is available as {{input}}.',
      },
    ],
    defaults: () => ({ path: '/webhooks/incoming', secret: '' }),
    summary: (c) => `POST ${c.path || '…'}${c.secret ? ' · secret' : ''}`,
  },

  // ───────────── Data ─────────────
  {
    kind: 'data.find',
    category: 'data',
    label: 'Find records',
    description: 'Look up records via Spring Data repository',
    icon: 'Search',
    outputs: NEXT,
    fields: [
      { key: 'entity', label: 'Entity', type: 'entity', required: true },
      {
        key: 'mode',
        label: 'Return',
        type: 'select',
        options: [
          { value: 'list', label: 'All matching records (list)' },
          { value: 'page', label: 'Paginated records (Page<T>)' },
          { value: 'first', label: 'First matching record' },
          { value: 'byId', label: 'One record by id' },
        ],
      },
      { key: 'id', label: 'Id', type: 'text', template: true, placeholder: '{{id}}', showIf: (c) => c.mode === 'byId', required: true },
      {
        key: 'orThrowNotFound',
        label: 'Throw 404 Not Found if missing',
        type: 'checkbox',
        help: 'Emits .orElseThrow(() -> new ResourceNotFoundException(...)) so later steps get a guaranteed non-null entity.',
        showIf: (c) => c.mode === 'byId' || c.mode === 'first',
      },
      { key: 'filters', label: 'Where', type: 'filters', entityKey: 'entity', showIf: (c) => c.mode !== 'byId' && c.mode !== 'page' },
      { key: 'sortField', label: 'Sort by', type: 'entityField', entityKey: 'entity', showIf: (c) => c.mode !== 'byId' && c.mode !== 'page' },
      {
        key: 'sortDir',
        label: 'Direction',
        type: 'select',
        options: [
          { value: 'asc', label: 'Ascending' },
          { value: 'desc', label: 'Descending' },
        ],
        showIf: (c) => c.mode !== 'byId' && c.mode !== 'page' && !!c.sortField,
      },
      { key: 'limit', label: 'Max records', type: 'number', placeholder: 'no limit', showIf: (c) => c.mode === 'list' },
      outputField('records'),
    ],
    defaults: () => ({ entity: '', mode: 'list', filters: [], sortField: '', sortDir: 'asc', orThrowNotFound: false, output: 'records' }),
    summary: (c) =>
      c.mode === 'byId'
        ? `${c.entity || 'Record'} by id ${c.id || '?'}${c.orThrowNotFound ? ' (or 404)' : ''}`
        : c.mode === 'page'
          ? `Page of ${c.entity || 'records'} (pageable)`
          : `${c.mode === 'first' ? 'First' : 'All'} ${c.entity || 'records'}${filtersText(c.filters)}`,
    produces: (c) => (c.mode === 'list' || c.mode === 'page' ? 'list' : 'record'),
  },
  {
    kind: 'map.toEntity',
    category: 'data',
    label: 'Map DTO → Entity',
    description: 'Convert a RequestDto into a JPA entity using MapStruct and resolve relationships',
    icon: 'ArrowRightLeft',
    outputs: NEXT,
    fields: [
      { key: 'entity', label: 'Entity', type: 'entity', required: true },
      { key: 'dtoVar', label: 'Request DTO variable', type: 'text', template: true, placeholder: '{{dto}}', required: true },
      {
        key: 'resolveRelations',
        label: 'Resolve relationship IDs from DTO',
        type: 'checkbox',
        help: 'Calls resolveRelationships(dto, entity) to attach related entities by ID.',
      },
      outputField('entity'),
    ],
    defaults: () => ({ entity: '', dtoVar: '{{dto}}', resolveRelations: true, output: 'entity' }),
    summary: (c) => `Map ${stripBraces(c.dtoVar) || 'dto'} → ${c.entity || 'Entity'}${c.resolveRelations ? ' + relations' : ''}`,
    produces: () => 'record',
  },
  {
    kind: 'map.updateFromDto',
    category: 'data',
    label: 'Update Entity from DTO',
    description: 'Patch an existing entity from a RequestDto using MapStruct',
    icon: 'ArrowRightLeft',
    outputs: NEXT,
    fields: [
      { key: 'entity', label: 'Entity', type: 'entity', required: true },
      { key: 'target', label: 'Target entity', type: 'text', template: true, placeholder: '{{entity}}', required: true },
      { key: 'dtoVar', label: 'Request DTO variable', type: 'text', template: true, placeholder: '{{dto}}', required: true },
      {
        key: 'resolveRelations',
        label: 'Resolve relationship IDs from DTO',
        type: 'checkbox',
      },
    ],
    defaults: () => ({ entity: '', target: '{{entity}}', dtoVar: '{{dto}}', resolveRelations: true }),
    summary: (c) => `Patch ${stripBraces(c.target) || 'entity'} from ${stripBraces(c.dtoVar) || 'dto'}`,
  },
  {
    kind: 'map.toDto',
    category: 'data',
    label: 'Map Entity → DTO',
    description: 'Convert an entity, list, or page into ResponseDto via MapStruct',
    icon: 'ArrowRightLeft',
    outputs: NEXT,
    fields: [
      { key: 'entity', label: 'Entity', type: 'entity', required: true },
      { key: 'target', label: 'Source entity / list / page', type: 'text', template: true, placeholder: '{{saved}}', required: true },
      outputField('responseDto'),
    ],
    defaults: () => ({ entity: '', target: '{{saved}}', output: 'responseDto' }),
    summary: (c) => `Map ${stripBraces(c.target) || 'entity'} → ${c.entity || 'Entity'}ResponseDto`,
    produces: () => 'value',
  },
  {
    kind: 'data.save',
    category: 'data',
    label: 'Save record',
    description: 'Persist an entity using its Spring Data repository',
    icon: 'Save',
    outputs: NEXT,
    fields: [
      { key: 'entity', label: 'Entity', type: 'entity', required: true },
      { key: 'target', label: 'Entity to save', type: 'text', template: true, placeholder: '{{entity}}', required: true },
      outputField('saved'),
    ],
    defaults: () => ({ entity: '', target: '{{entity}}', output: 'saved' }),
    summary: (c) => `Save ${stripBraces(c.target) || c.entity || 'record'} via repository`,
    produces: () => 'record',
  },
  {
    kind: 'data.create',
    category: 'data',
    label: 'Create record',
    description: 'Build and save a new record with explicit fields',
    icon: 'FilePlus',
    outputs: NEXT,
    fields: [
      { key: 'entity', label: 'Entity', type: 'entity', required: true },
      { key: 'fields', label: 'Field values', type: 'assignments', entityKey: 'entity' },
      outputField('created'),
    ],
    defaults: () => ({ entity: '', fields: [], output: 'created' }),
    summary: (c) => `New ${c.entity || 'record'}${c.fields?.length ? ` · ${c.fields.length} field(s)` : ''}`,
    produces: () => 'record',
  },
  {
    kind: 'data.update',
    category: 'data',
    label: 'Update record',
    description: 'Change specific fields on an existing record and save',
    icon: 'Pencil',
    outputs: NEXT,
    fields: [
      { key: 'entity', label: 'Entity', type: 'entity', required: true },
      { key: 'target', label: 'Record to update', type: 'text', template: true, placeholder: '{{record}}', required: true },
      { key: 'fields', label: 'New values', type: 'assignments', entityKey: 'entity' },
    ],
    defaults: () => ({ entity: '', target: '{{record}}', fields: [] }),
    summary: (c) =>
      `Set ${c.fields?.map((f) => f.name || '?').join(', ') || 'fields'} on ${stripBraces(c.target) || 'record'}`,
  },
  {
    kind: 'data.delete',
    category: 'data',
    label: 'Delete record',
    description: 'Remove (or soft-delete) a record by ID or reference',
    icon: 'Trash2',
    outputs: NEXT,
    fields: [
      { key: 'entity', label: 'Entity', type: 'entity', required: true },
      {
        key: 'deleteById',
        label: 'Delete directly by ID',
        type: 'checkbox',
        help: 'Uses repository.existsById(id) + repository.deleteById(id) instead of passing a loaded entity variable.',
      },
      {
        key: 'id',
        label: 'Record ID',
        type: 'text',
        template: true,
        placeholder: '{{id}}',
        showIf: (c) => Boolean(c.deleteById),
        required: true,
      },
      {
        key: 'orThrowNotFound',
        label: 'Throw 404 Not Found if missing',
        type: 'checkbox',
        showIf: (c) => Boolean(c.deleteById),
      },
      {
        key: 'target',
        label: 'Record to delete',
        type: 'text',
        template: true,
        placeholder: '{{record}}',
        showIf: (c) => !c.deleteById,
        required: true,
      },
    ],
    defaults: () => ({ entity: '', deleteById: false, id: '{{id}}', orThrowNotFound: true, target: '{{record}}' }),
    summary: (c) =>
      c.deleteById
        ? `Delete ${c.entity || 'record'} #${stripBraces(c.id) || '?'}${c.orThrowNotFound ? ' (or 404)' : ''}`
        : `Delete ${stripBraces(c.target) || 'record'}`,
  },

  // ───────────── Logic ─────────────
  {
    kind: 'logic.if',
    category: 'logic',
    label: 'If / else',
    description: 'Branch based on conditions',
    icon: 'GitBranch',
    outputs: [
      { id: 'true', label: 'Yes' },
      { id: 'false', label: 'No' },
    ],
    fields: [
      {
        key: 'match',
        label: 'Continue on "Yes" when',
        type: 'select',
        options: [
          { value: 'all', label: 'all conditions are true' },
          { value: 'any', label: 'any condition is true' },
        ],
      },
      { key: 'conditions', label: 'Conditions', type: 'conditions' },
    ],
    defaults: () => ({ match: 'all', conditions: [{ left: '', op: 'eq', right: '' }] }),
    summary: (c) =>
      (c.conditions || [])
        .map((x) => `${stripBraces(x.left) || '?'} ${opLabel(x.op)}${opTakesValue(x.op) ? ' ' + (stripBraces(x.right) || '?') : ''}`)
        .join(c.match === 'any' ? ' or ' : ' and ') || 'No conditions',
  },
  {
    kind: 'logic.set',
    category: 'logic',
    label: 'Set variables',
    description: 'Store or reshape values for later steps',
    icon: 'Braces',
    outputs: NEXT,
    fields: [{ key: 'assignments', label: 'Variables', type: 'assignments' }],
    defaults: () => ({ assignments: [{ name: '', value: '' }] }),
    summary: (c) => (c.assignments || []).map((a) => a.name || '?').join(', ') || 'No variables',
  },
  {
    kind: 'logic.math',
    category: 'logic',
    label: 'Calculate',
    description: 'Arithmetic on two values',
    icon: 'Calculator',
    outputs: NEXT,
    fields: [
      { key: 'left', label: 'Value', type: 'text', template: true, placeholder: '{{order.totalAmount}}', required: true },
      {
        key: 'op',
        label: 'Operation',
        type: 'select',
        options: [
          { value: '+', label: '+ add' },
          { value: '-', label: '− subtract' },
          { value: '*', label: '× multiply' },
          { value: '/', label: '÷ divide' },
          { value: '%', label: '% remainder' },
        ],
      },
      { key: 'right', label: 'By', type: 'text', template: true, placeholder: '0.2', required: true },
      outputField('result'),
    ],
    defaults: () => ({ left: '', op: '*', right: '', output: 'result' }),
    summary: (c) => `${c.output || 'result'} = ${stripBraces(c.left) || '?'} ${c.op || '*'} ${stripBraces(c.right) || '?'}`,
    produces: () => 'value',
  },
  {
    kind: 'logic.aggregate',
    category: 'logic',
    label: 'Summarize list',
    description: 'Count, sum, average, min or max over a list',
    icon: 'Sigma',
    outputs: NEXT,
    fields: [
      { key: 'source', label: 'List', type: 'text', template: true, placeholder: '{{records}}', required: true },
      {
        key: 'aggOp',
        label: 'Operation',
        type: 'select',
        options: [
          { value: 'count', label: 'Count items' },
          { value: 'sum', label: 'Sum of field' },
          { value: 'avg', label: 'Average of field' },
          { value: 'min', label: 'Minimum of field' },
          { value: 'max', label: 'Maximum of field' },
        ],
      },
      {
        key: 'field',
        label: 'Field',
        type: 'text',
        placeholder: 'totalAmount',
        showIf: (c) => c.aggOp !== 'count',
        required: true,
      },
      outputField('total'),
    ],
    defaults: () => ({ source: '', aggOp: 'count', field: '', output: 'total' }),
    summary: (c) =>
      `${c.output || 'total'} = ${c.aggOp || 'count'}(${stripBraces(c.source) || '?'}${c.aggOp !== 'count' && c.field ? '.' + c.field : ''})`,
    produces: () => 'value',
  },

  // ───────────── Flow control ─────────────
  {
    kind: 'control.forEach',
    category: 'control',
    label: 'For each',
    description: 'Repeat steps for every item in a list',
    icon: 'Repeat',
    outputs: [
      { id: 'each', label: 'Each item' },
      { id: 'done', label: 'After all' },
    ],
    fields: [
      { key: 'list', label: 'List', type: 'text', template: true, placeholder: '{{records}}', required: true },
      { key: 'itemVar', label: 'Call each item', type: 'text', placeholder: 'item', required: true },
    ],
    defaults: () => ({ list: '', itemVar: 'item' }),
    summary: (c) => `For each ${c.itemVar || 'item'} in ${stripBraces(c.list) || '?'}`,
  },
  {
    kind: 'control.stop',
    category: 'control',
    label: 'Stop',
    description: 'End the workflow with a success or error result',
    icon: 'OctagonX',
    outputs: [],
    fields: [
      {
        key: 'outcome',
        label: 'Outcome',
        type: 'select',
        options: [
          { value: 'success', label: 'Success' },
          { value: 'error', label: 'Error (HTTP 400 for API/webhook triggers)' },
        ],
      },
      { key: 'message', label: 'Message', type: 'text', template: true, placeholder: 'Order {{input.orderId}} rejected' },
      {
        key: 'result',
        label: 'Response body (optional)',
        type: 'text',
        template: true,
        placeholder: '{{created}}',
        showIf: (c) => c.outcome !== 'error',
      },
    ],
    defaults: () => ({ outcome: 'success', message: '', result: '' }),
    summary: (c) => `${c.outcome === 'error' ? 'Fail' : 'Finish'}${c.message ? ': ' + c.message : ''}`,
  },
  {
    kind: 'control.throw',
    category: 'control',
    label: 'Throw HTTP error',
    description: 'Abort transaction and return a typed HTTP error response',
    icon: 'ShieldAlert',
    outputs: [],
    fields: [
      {
        key: 'errorType',
        label: 'Exception type',
        type: 'select',
        options: [
          { value: 'business', label: 'BusinessException (custom HTTP status)' },
          { value: 'notFound', label: 'ResourceNotFoundException (404)' },
        ],
      },
      {
        key: 'httpStatus',
        label: 'HTTP status',
        type: 'select',
        options: [
          { value: '400', label: '400 Bad Request' },
          { value: '403', label: '403 Forbidden' },
          { value: '404', label: '404 Not Found' },
          { value: '409', label: '409 Conflict' },
          { value: '422', label: '422 Unprocessable Entity' },
        ],
        showIf: (c) => c.errorType !== 'notFound',
      },
      { key: 'message', label: 'Error message', type: 'text', template: true, placeholder: 'Insufficient stock for {{product.name}}', required: true },
    ],
    defaults: () => ({ errorType: 'business', httpStatus: 400, message: '' }),
    summary: (c) =>
      c.errorType === 'notFound'
        ? `Throw 404: ${c.message || 'Not found'}`
        : `Throw ${c.httpStatus || 400}: ${c.message || 'Error'}`,
  },
  {
    kind: 'control.return',
    category: 'control',
    label: 'Return response',
    description: 'Return the final typed result from this service method',
    icon: 'CornerDownLeft',
    outputs: [],
    fields: [
      {
        key: 'returnExpr',
        label: 'Return value (leave empty for void)',
        type: 'text',
        template: true,
        placeholder: '{{saved}}',
      },
      {
        key: 'mapWithMapper',
        label: 'Auto-map entity to ResponseDto',
        type: 'checkbox',
        help: 'Applies <Entity>Mapper::toDto when returning an entity, list, or page.',
        showIf: (c) => Boolean(c.returnExpr?.trim()),
      },
    ],
    defaults: () => ({ returnExpr: '{{saved}}', mapWithMapper: true }),
    summary: (c) =>
      c.returnExpr?.trim()
        ? `Return ${stripBraces(c.returnExpr)}${c.mapWithMapper ? ' (as DTO)' : ''}`
        : 'Return void (204)',
  },

  // ───────────── Integrations & Service Composition ─────────────
  {
    kind: 'service.call',
    category: 'integration',
    label: 'Call service',
    description: 'Invoke a method on another service in your application',
    icon: 'PhoneCall',
    outputs: NEXT,
    fields: [
      { key: 'targetServiceId', label: 'Target service & method', type: 'serviceCall', required: true },
      {
        key: 'output',
        label: 'Save return value as (optional)',
        type: 'text',
        placeholder: 'result',
        help: 'Leave empty if calling a void method.',
      },
    ],
    defaults: () => ({ targetServiceId: '', targetOperationId: '', callArgs: [], output: '' }),
    summary: (c) =>
      c.targetOperationId
        ? `Call service method${c.output ? ` → ${c.output}` : ''}`
        : 'Select service method to call',
    produces: (c) => (c.output ? 'value' : 'none'),
  },
  {
    kind: 'http.request',
    category: 'integration',
    label: 'HTTP request',
    description: 'Call an external API',
    icon: 'Globe',
    outputs: [
      { id: 'ok', label: 'Success' },
      { id: 'failed', label: 'Failed' },
    ],
    fields: [
      {
        key: 'method',
        label: 'Method',
        type: 'select',
        options: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].map((m) => ({ value: m, label: m })),
      },
      { key: 'url', label: 'URL', type: 'text', template: true, placeholder: 'https://api.example.com/items/{{input.id}}', required: true },
      { key: 'headers', label: 'Headers', type: 'headers' },
      {
        key: 'body',
        label: 'JSON body',
        type: 'textarea',
        template: true,
        placeholder: '{ "amount": {{order.totalAmount}}, "email": {{order.customerEmail}} }',
        help: 'Placeholders are inserted as JSON values (text is quoted automatically), so do not wrap them in quotes.',
        showIf: (c) => c.method !== 'GET' && c.method !== 'DELETE',
      },
      {
        ...outputField('response'),
        help: 'Stores { status, body }. "Failed" is taken for non-2xx responses and network errors.',
      },
    ],
    defaults: () => ({ method: 'POST', url: '', headers: [], body: '', output: 'response' }),
    summary: (c) => `${c.method || 'GET'} ${c.url || '…'}`,
    produces: () => 'response',
  },
  {
    kind: 'notify.email',
    category: 'integration',
    label: 'Send email',
    description: 'Send an email notification',
    icon: 'Mail',
    outputs: NEXT,
    fields: [
      { key: 'to', label: 'To', type: 'text', template: true, placeholder: '{{record.email}}', required: true },
      { key: 'subject', label: 'Subject', type: 'text', template: true, required: true },
      { key: 'body', label: 'Message', type: 'textarea', template: true },
    ],
    defaults: () => ({ to: '', subject: '', body: '' }),
    summary: (c) => `To ${c.to || '?'}${c.subject ? ' · ' + c.subject : ''}`,
  },

  // ───────────── State Machines ─────────────
  {
    kind: 'state.transition',
    category: 'control',
    label: 'State transition',
    description: 'Move a record through a state machine',
    icon: 'GitCommit',
    outputs: [
      { id: 'ok', label: 'Success' },
      { id: 'failed', label: 'Not allowed' },
    ],
    fields: [
      { key: 'stateMachineId', label: 'State machine', type: 'stateMachine', placeholder: 'Select a state machine', required: true },
      { key: 'target', label: 'Record', type: 'text', template: true, placeholder: '{{record}}', required: true },
      { key: 'toState', label: 'To state', type: 'stateMachineState', stateMachineKey: 'stateMachineId', placeholder: 'Select a state', required: true },
    ],
    defaults: () => ({ stateMachineId: '', target: '{{record}}', toState: '' }),
    summary: (c) => `Transition ${stripBraces(c.target) || 'record'} → ${c.toState || '?'}`,
  },
];

export const NODE_DEF_MAP: Record<NodeKind, NodeDef> = Object.fromEntries(
  NODE_DEFS.map((d) => [d.kind, d]),
) as Record<NodeKind, NodeDef>;

export const getNodeDef = (kind: NodeKind): NodeDef => NODE_DEF_MAP[kind];

export const isTrigger = (kind: NodeKind) => kind.startsWith('trigger.') || kind === 'entry.method';

export function stripBraces(v?: string): string {
  if (!v) return '';
  const m = /^\{\{\s*([^}]+?)\s*\}\}$/.exec(v.trim());
  return m ? m[1] : v;
}

export function describeCron(cron?: string): string {
  if (!cron) return 'No schedule';
  const p = cron.trim().split(/\s+/);
  if (p.length !== 6) return cron;
  const [sec, min, hour, dom, mon, dow] = p;
  const time = /^\d+$/.test(hour) && /^\d+$/.test(min) ? `${hour.padStart(2, '0')}:${min.padStart(2, '0')}` : null;
  const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  if (sec === '0' && time && dom === '*' && mon === '*' && dow === '*') return `Every day at ${time}`;
  if (sec === '0' && time && dom === '*' && mon === '*' && /^[0-6]$/.test(dow)) return `Every ${days[+dow]} at ${time}`;
  if (sec === '0' && time && /^\d+$/.test(dom) && mon === '*' && dow === '*') return `Day ${dom} of each month at ${time}`;
  if (sec === '0' && /^\*\/\d+$/.test(min) && hour === '*') return `Every ${min.slice(2)} minutes`;
  return cron;
}
