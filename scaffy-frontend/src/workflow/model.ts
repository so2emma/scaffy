/**
 * Unified Service & Workflow data model.
 *
 * Every ERD entity automatically maps to an editable {@link ServiceDefinition} whose operations
 * ({@link ServiceOperation}, aliased as {@link Workflow}) start as standard CRUD flows and can be
 * customized, pruned, or extended with custom REST/internal/scheduled/webhook/event methods.
 * Standalone application services (cross-entity orchestrators) follow the exact same model.
 */

export type TriggerKind = 'manual' | 'schedule' | 'entity' | 'webhook' | 'method';

export type ServiceKind = 'entity' | 'standalone';

export type CrudRole = 'getAll' | 'getById' | 'create' | 'update' | 'delete';

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export type ExposureKind = 'rest' | 'internal' | 'schedule' | 'webhook' | 'entityEvent';

export interface MethodParam {
  name: string;
  /** Java type name, e.g. Long, UUID, String, OrderRequestDto, Pageable, OrderStatus. */
  type: string;
  /** Where the controller binds this parameter when exposed over REST. */
  source?: 'path' | 'query' | 'body' | 'pageable' | 'internal';
  required?: boolean;
}

export interface CustomDtoField {
  name: string;
  type: string;
  required?: boolean;
}

export interface OperationExposure {
  kind: ExposureKind;
  httpMethod?: HttpMethod;
  /** Sub-path relative to ServiceDefinition.basePath, e.g. "", "/{id}", "/{id}/cancel". */
  subPath?: string;
  /** HTTP status code on success (200, 201, 204, 202). */
  statusCode?: number;
  openApiSummary?: string;
  cron?: string;
  webhookPath?: string;
  webhookSecret?: string;
  eventEntity?: string;
  eventType?: 'created' | 'updated' | 'deleted';
}

export interface ServiceDefinition {
  id: string;
  /** Service class name, e.g. "OrderService" or "CheckoutService". */
  name: string;
  kind: ServiceKind;
  /** Bound ERD entity name when kind === 'entity'. */
  entityName?: string;
  /** Base REST path for the controller, e.g. "/api/orders". */
  basePath?: string;
  /** When false on an entity service, Scaffy skips generating its Service, ServiceImpl, Controller, and tests. */
  enabled: boolean;
  /** CRUD roles explicitly removed by the user so ERD sync never recreates them unless restored. */
  deletedCrudRoles?: CrudRole[];
  createdAt: string;
  updatedAt: string;
}

export type NodeKind =
  | 'entry.method'
  | 'trigger.manual'
  | 'trigger.schedule'
  | 'trigger.entity'
  | 'trigger.webhook'
  | 'data.find'
  | 'data.create'
  | 'data.update'
  | 'data.save'
  | 'data.delete'
  | 'map.toEntity'
  | 'map.updateFromDto'
  | 'map.toDto'
  | 'logic.if'
  | 'logic.set'
  | 'logic.math'
  | 'logic.aggregate'
  | 'control.forEach'
  | 'control.stop'
  | 'control.throw'
  | 'control.return'
  | 'service.call'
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
  // triggers / method entry
  path?: string; // manual: slug, webhook: path
  secret?: string; // webhook shared secret (header X-Webhook-Secret)
  cron?: string;
  entity?: string;
  event?: 'created' | 'updated' | 'deleted';
  // data
  mode?: 'list' | 'first' | 'byId' | 'page';
  id?: string;
  orThrowNotFound?: boolean;
  deleteById?: boolean;
  filters?: Filter[];
  sortField?: string;
  sortDir?: 'asc' | 'desc';
  limit?: number;
  target?: string; // variable holding the record to update/delete/save
  fields?: Assignment[];
  // DTO mapping
  dtoVar?: string; // e.g. "{{dto}}"
  resolveRelations?: boolean;
  // service composition
  targetServiceId?: string;
  targetOperationId?: string;
  callArgs?: Assignment[];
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
  httpStatus?: number; // e.g. 400, 404, 409, 403, 422
  errorType?: 'business' | 'notFound';
  returnExpr?: string;
  mapWithMapper?: boolean;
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
  /** Owning ServiceDefinition id. */
  serviceId?: string;
  /** Java method name emitted on the service interface & implementation (e.g. "create", "cancelOrder"). */
  methodName?: string;
  name: string;
  description: string;
  enabled: boolean;
  /** Present when this operation originated as one of an entity's 5 standard CRUD methods. */
  crudRole?: CrudRole;
  /** False while untouched default CRUD; flips to true once the user modifies the flow or signature. */
  customized?: boolean;
  /** Typed method parameters. */
  params?: MethodParam[];
  /** Optional custom input fields (emits a dedicated `<Method>RequestDto` when non-empty). */
  customInputFields?: CustomDtoField[];
  /** Java return type (e.g. "OrderResponseDto", "Page<OrderResponseDto>", "void"). */
  returnType?: string;
  /** Marks @Transactional(readOnly = true). */
  readOnly?: boolean;
  /** How this method is exposed (REST controller route, internal, schedule, webhook, or entity event). */
  exposure?: OperationExposure;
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

/** Semantic alias emphasizing that every workflow flow is an executable method inside a ServiceDefinition. */
export type ServiceOperation = Workflow;

export const newId = (prefix: string) =>
  `${prefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
