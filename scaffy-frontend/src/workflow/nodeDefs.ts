import type { NodeConfig, NodeKind } from './model';

export type NodeCategory = 'trigger' | 'data' | 'logic' | 'control' | 'integration';

export type FieldType =
  | 'text'
  | 'textarea'
  | 'number'
  | 'select'
  | 'entity'
  | 'entityField'
  | 'filters'
  | 'assignments'
  | 'conditions'
  | 'headers'
  | 'stateMachine'
  | 'stateMachineState';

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
  // ───────────── Triggers ─────────────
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
    description: 'Look up records from the database',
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
          { value: 'first', label: 'First matching record' },
          { value: 'byId', label: 'One record by id' },
        ],
      },
      { key: 'id', label: 'Id', type: 'text', template: true, placeholder: '{{input.orderId}}', showIf: (c) => c.mode === 'byId', required: true },
      { key: 'filters', label: 'Where', type: 'filters', entityKey: 'entity', showIf: (c) => c.mode !== 'byId' },
      { key: 'sortField', label: 'Sort by', type: 'entityField', entityKey: 'entity', showIf: (c) => c.mode !== 'byId' },
      {
        key: 'sortDir',
        label: 'Direction',
        type: 'select',
        options: [
          { value: 'asc', label: 'Ascending' },
          { value: 'desc', label: 'Descending' },
        ],
        showIf: (c) => c.mode !== 'byId' && !!c.sortField,
      },
      { key: 'limit', label: 'Max records', type: 'number', placeholder: 'no limit', showIf: (c) => c.mode === 'list' },
      outputField('records'),
    ],
    defaults: () => ({ entity: '', mode: 'list', filters: [], sortField: '', sortDir: 'asc', output: 'records' }),
    summary: (c) =>
      c.mode === 'byId'
        ? `${c.entity || 'Record'} with id ${c.id || '?'}`
        : `${c.mode === 'first' ? 'First' : 'All'} ${c.entity || 'records'}${filtersText(c.filters)}`,
    produces: (c) => (c.mode === 'list' ? 'list' : 'record'),
  },
  {
    kind: 'data.create',
    category: 'data',
    label: 'Create record',
    description: 'Insert a new record',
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
    description: 'Change fields on an existing record',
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
    description: 'Remove a record',
    icon: 'Trash2',
    outputs: NEXT,
    fields: [
      { key: 'entity', label: 'Entity', type: 'entity', required: true },
      { key: 'target', label: 'Record to delete', type: 'text', template: true, placeholder: '{{record}}', required: true },
    ],
    defaults: () => ({ entity: '', target: '{{record}}' }),
    summary: (c) => `Delete ${stripBraces(c.target) || 'record'}`,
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

  // ───────────── Integrations ─────────────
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

export const isTrigger = (kind: NodeKind) => kind.startsWith('trigger.');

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
