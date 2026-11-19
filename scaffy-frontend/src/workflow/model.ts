/**
 * Workflow data model.
 *
 * Execution model (shared by the in-browser simulator and the generated Java code):
 *  - Every workflow has exactly one trigger node, which is the entry point.
 *  - Control flows along edges. Each output handle has at most one outgoing edge.
 *  - Data is passed through a shared "context": the trigger exposes variables
 *    (e.g. `input`, `record`) and each step can store its result under a variable name.
 *  - Values in configs are templates: `{{path.to.value}}`. A value that is exactly
 *    one `{{...}}` keeps its original type; otherwise placeholders are interpolated as text.
 */

export type TriggerKind = 'manual' | 'schedule' | 'entity' | 'webhook';

export type NodeKind =
  | 'trigger.manual'
  | 'trigger.schedule'
  | 'trigger.entity'
  | 'trigger.webhook'
  | 'data.find'
  | 'data.create'
  | 'data.update'
  | 'data.delete'
  | 'logic.if'
  | 'logic.set'
  | 'logic.math'
  | 'logic.aggregate'
  | 'control.forEach'
  | 'control.stop'
  | 'http.request'
  | 'notify.email'
  | 'state.transition';

export type FilterOp = 'eq' | 'neq' | 'gt' | 'gte' | 'lt' | 'lte' | 'contains' | 'isNull' | 'isNotNull';

export interface Filter {
  field: string;
  op: FilterOp;
  value: string;
}

export interface Assignment {
  name: string;
  value: string;
}

export interface Condition {
  left: string;
  op: FilterOp;
  right: string;
}

export interface Header {
  name: string;
  value: string;
}

export interface StateMachineTransition {
  from: string;
  to: string;
}

export interface StateMachine {
  id: string;
  name: string;
  entity: string;
  field: string;
  states: string[];
  transitions: StateMachineTransition[];
  initialState?: string;
}

/** Config shapes per node kind. Every field is optional so partially filled nodes are representable. */
export interface NodeConfig {
  // triggers
  path?: string; // manual: slug, webhook: path
  secret?: string; // webhook shared secret (header X-Webhook-Secret)
  cron?: string;
  entity?: string;
  event?: 'created' | 'updated' | 'deleted';
  // data
  mode?: 'list' | 'first' | 'byId';
  id?: string;
  filters?: Filter[];
  sortField?: string;
  sortDir?: 'asc' | 'desc';
  limit?: number;
  target?: string; // variable holding the record to update/delete
  fields?: Assignment[];
  // logic
  match?: 'all' | 'any';
  conditions?: Condition[];
  assignments?: Assignment[];
  left?: string;
  op?: '+' | '-' | '*' | '/' | '%';
  right?: string;
  source?: string;
  aggOp?: 'count' | 'sum' | 'avg' | 'min' | 'max';
  field?: string;
  // control
  list?: string;
  itemVar?: string;
  outcome?: 'success' | 'error';
  message?: string;
  result?: string;
  // http
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  url?: string;
  headers?: Header[];
  body?: string;
  // notify
  to?: string;
  subject?: string;
  // state machine
  stateMachineId?: string;
  fromState?: string;
  toState?: string;
  // common
  output?: string; // variable name that receives the step result
}

export interface WorkflowNodeData {
  kind: NodeKind;
  title: string;
  config: NodeConfig;
  [key: string]: unknown;
}

export interface WFNode {
  id: string;
  type: 'wf';
  position: { x: number; y: number };
  data: WorkflowNodeData;
  selected?: boolean;
  deletable?: boolean;
}

export interface WFEdge {
  id: string;
  source: string;
  sourceHandle: string;
  target: string;
  targetHandle?: string | null;
  type: 'wf';
  selected?: boolean;
}

export interface Workflow {
  id: string;
  name: string;
  description: string;
  enabled: boolean;
  nodes: WFNode[];
  edges: WFEdge[];
  createdAt: string;
  updatedAt: string;
  stateMachines?: StateMachine[];
  backgroundJob?: {
    enabled: boolean;
    maxRetries?: number;
  };
}

export const newId = (prefix: string) =>
  `${prefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
