import type {
  MethodParam,
  NodeConfig,
  ServiceDefinition,
  StateMachine,
  WFNode,
  Workflow,
} from '../model';
import { outgoing, triggerOf, type ErdEntity } from '../graph';
import { ALL_CRUD_ROLES } from '../defaultCrudService';

export interface ServiceFileMeta {
  serviceId?: string;
  serviceName?: string;
  scope: 'service' | 'other-service' | 'support';
  purpose: string;
}

export interface ServiceNodeLocation {
  workflowId: string;
  filePath: string;
  methodName: string;
  startLine: number;
  endLine: number;
}

export interface ServiceEndpointInfo {
  serviceId: string;
  serviceName: string;
  workflowId: string;
  methodName: string;
  kind: 'rest' | 'webhook' | 'schedule' | 'entityEvent' | 'internal';
  label: string;
  hasSecret?: boolean;
}

export interface GeneratedServicePreview {
  files: Record<string, string>;
  fileMeta: Record<string, ServiceFileMeta>;
  nodeLocations: Record<string, ServiceNodeLocation>;
  endpoints: ServiceEndpointInfo[];
  serviceCount: number;
  operationCount: number;
}

export interface ServiceStepSnippet {
  methodName: string;
  code: string;
  filePath: string;
  lineRange?: { startLine: number; endLine: number };
}

const cap = (s: string) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : '');
const uncap = (s: string) => (s ? s.charAt(0).toLowerCase() + s.slice(1) : '');
const jstr = (s: string | undefined | null) => JSON.stringify(s ?? '');
const PLACEHOLDER_RE = /\{\{\s*([^{}]+?)\s*\}\}/g;
const SINGLE_PLACEHOLDER_RE = /^\{\{\s*([^{}]+?)\s*\}\}$/;

function sanitizeClass(raw: string, fallback: string): string {
  const words = (raw || '')
    .replace(/[^A-Za-z0-9]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  const res = words.map((w) => cap(w)).join('');
  return res || fallback;
}

function resolveServiceClass(svc: ServiceDefinition): string {
  const base = sanitizeClass(svc.name, svc.entityName ? `${svc.entityName}Service` : 'AppService');
  return base.endsWith('Service') ? base : `${base}Service`;
}

function resolveControllerBase(svc: ServiceDefinition, serviceClass: string): string {
  if (svc.kind === 'entity' && svc.entityName) return svc.entityName;
  return serviceClass.endsWith('Service') ? serviceClass.slice(0, -'Service'.length) : serviceClass;
}

function exprToJava(raw: string | undefined, entities: ErdEntity[], dtoEntity?: string): string {
  if (!raw) return '""';
  const trimmed = raw.trim();
  const single = SINGLE_PLACEHOLDER_RE.exec(trimmed);
  if (single) return pathToJava(single[1].trim(), entities, dtoEntity);
  if (PLACEHOLDER_RE.test(raw)) {
    PLACEHOLDER_RE.lastIndex = 0;
    const parts: string[] = [];
    let last = 0;
    let m: RegExpExecArray | null;
    while ((m = PLACEHOLDER_RE.exec(raw)) !== null) {
      if (m.index > last) parts.push(jstr(raw.slice(last, m.index)));
      parts.push(pathToJava(m[1].trim(), entities, dtoEntity));
      last = m.index + m[0].length;
    }
    if (last < raw.length) parts.push(jstr(raw.slice(last)));
    return parts.join(' + ');
  }
  if (trimmed === 'true' || trimmed === 'false' || /^-?\d+$/.test(trimmed)) return trimmed;
  if (/^-?\d+\.\d+$/.test(trimmed)) return `new BigDecimal(${jstr(trimmed)})`;
  return jstr(raw);
}

function pathToJava(path: string, entities: ErdEntity[], dtoEntity?: string): string {
  if (path === 'now') return 'LocalDateTime.now()';
  if (path === 'today') return 'LocalDate.now()';
  const segs = path.split('.').map((s) => s.trim());
  if (segs.length === 1) return segs[0];
  let out = segs[0];
  for (let i = 1; i < segs.length; i++) {
    const seg = segs[i];
    if (segs[0] === 'dto' && dtoEntity) {
      const ent = entities.find((e) => e.name === dtoEntity);
      const rel = ent?.relations?.find((r) => r.fieldName === seg && !r.isCollection);
      if (rel) {
        out += `.get${cap(seg)}Id()`;
        continue;
      }
    }
    out += `.get${cap(seg)}()`;
  }
  return out;
}

function statusToEnum(code: number): string {
  switch (code) {
    case 400: return 'HttpStatus.BAD_REQUEST';
    case 401: return 'HttpStatus.UNAUTHORIZED';
    case 403: return 'HttpStatus.FORBIDDEN';
    case 404: return 'HttpStatus.NOT_FOUND';
    case 409: return 'HttpStatus.CONFLICT';
    case 422: return 'HttpStatus.UNPROCESSABLE_ENTITY';
    default: return `HttpStatus.valueOf(${code})`;
  }
}

interface CompileStepContext {
  wf: Workflow;
  svc: ServiceDefinition;
  entities: ErdEntity[];
  stateMachines: StateMachine[];
  allServices: ServiceDefinition[];
  allWorkflows: Workflow[];
  repos: Set<string>;
  mappers: Set<string>;
  peerServices: Set<string>;
  smBeans: Set<string>;
  usesHttp: boolean;
  usesMail: boolean;
  usesBizEx: boolean;
  needsResolveRels: boolean;
}

function renderStepLines(
  node: WFNode,
  ctx: CompileStepContext,
  indent = '        ',
): string[] {
  const c: NodeConfig = node.data.config;
  const ent = c.entity ? ctx.entities.find((e) => e.name === c.entity) : undefined;
  const dtoEntity = ctx.svc.entityName;
  const ev = (s?: string) => exprToJava(s, ctx.entities, dtoEntity);

  switch (node.data.kind) {
    case 'entry.method':
    case 'trigger.manual':
    case 'trigger.webhook':
    case 'trigger.schedule':
    case 'trigger.entity':
      return [`${indent}// Entry: ${node.data.title}`];
    case 'data.find': {
      if (!ent) return [`${indent}// Select an entity to query`];
      ctx.repos.add(ent.name);
      const repo = `${uncap(ent.name)}Repository`;
      const outVar = c.output || uncap(ent.name);
      if (c.mode === 'page') {
        return [`${indent}Page<${ent.name}> ${outVar} = ${repo}.findAll(pageable);`];
      }
      if (c.mode === 'byId') {
        const idExpr = ev(c.id || '{{id}}');
        if (c.orThrowNotFound) {
          return [
            `${indent}${ent.name} ${outVar} = ${repo}.findById(${idExpr})`,
            `${indent}        .orElseThrow(() -> new ResourceNotFoundException(${jstr(ent.name)}, ${idExpr}));`,
          ];
        }
        return [`${indent}${ent.name} ${outVar} = ${repo}.findById(${idExpr}).orElse(null);`];
      }
      const filterDesc = (c.filters ?? []).filter((f) => f.field).map((f) => `${f.field} ${f.op} ${f.value}`).join(' && ');
      if (c.mode === 'first') {
        return [
          `${indent}${ent.name} ${outVar} = ${repo}.findAll(${filterDesc ? '/* spec: ' + filterDesc + ' */' : ''}).stream().findFirst().orElse(null);`,
        ];
      }
      return [
        `${indent}List<${ent.name}> ${outVar} = ${repo}.findAll(${filterDesc ? '/* spec: ' + filterDesc + ' */' : ''});`,
      ];
    }
    case 'map.toEntity': {
      if (!ent) return [`${indent}// Select an entity to map`];
      ctx.mappers.add(ent.name);
      const outVar = c.output || uncap(ent.name);
      const dto = ev(c.dtoVar || '{{dto}}');
      const lines = [`${indent}${ent.name} ${outVar} = ${uncap(ent.name)}Mapper.toEntity(${dto});`];
      if (c.resolveRelations !== false && ctx.svc.entityName === ent.name) {
        ctx.needsResolveRels = true;
        lines.push(`${indent}resolveRelationships(${dto}, ${outVar});`);
      }
      return lines;
    }
    case 'map.updateFromDto': {
      if (!ent) return [`${indent}// Select an entity to update from DTO`];
      ctx.mappers.add(ent.name);
      const target = ev(c.target);
      const dto = ev(c.dtoVar || '{{dto}}');
      const lines = [`${indent}${uncap(ent.name)}Mapper.updateEntityFromDto(${dto}, ${target});`];
      if (c.resolveRelations !== false && ctx.svc.entityName === ent.name) {
        ctx.needsResolveRels = true;
        lines.push(`${indent}resolveRelationships(${dto}, ${target});`);
      }
      return lines;
    }
    case 'map.toDto': {
      if (!ent) return [`${indent}// Select an entity to map to DTO`];
      ctx.mappers.add(ent.name);
      const outVar = c.output || 'responseDto';
      return [`${indent}${ent.name}ResponseDto ${outVar} = ${uncap(ent.name)}Mapper.toDto(${ev(c.target)});`];
    }
    case 'data.save': {
      if (!ent) return [`${indent}// Select an entity to save`];
      ctx.repos.add(ent.name);
      const outVar = c.output || 'saved';
      return [`${indent}${ent.name} ${outVar} = ${uncap(ent.name)}Repository.save(${ev(c.target)});`];
    }
    case 'data.create': {
      if (!ent) return [`${indent}// Select an entity to create`];
      ctx.repos.add(ent.name);
      const outVar = c.output || 'created';
      const lines = [`${indent}${ent.name} draft = new ${ent.name}();`];
      for (const f of c.fields ?? []) {
        if (!f.name) continue;
        lines.push(`${indent}draft.set${cap(f.name)}(${ev(f.value)});`);
      }
      lines.push(`${indent}${ent.name} ${outVar} = ${uncap(ent.name)}Repository.save(draft);`);
      return lines;
    }
    case 'data.update': {
      if (!ent) return [`${indent}// Select an entity to update`];
      ctx.repos.add(ent.name);
      const target = ev(c.target);
      const lines: string[] = [];
      for (const f of c.fields ?? []) {
        if (!f.name) continue;
        lines.push(`${indent}${target}.set${cap(f.name)}(${ev(f.value)});`);
      }
      lines.push(`${indent}${uncap(ent.name)}Repository.save(${target});`);
      return lines;
    }
    case 'data.delete': {
      if (!ent) return [`${indent}// Select an entity to delete`];
      ctx.repos.add(ent.name);
      const repo = `${uncap(ent.name)}Repository`;
      if (c.deleteById) {
        const idExpr = ev(c.id || '{{id}}');
        const lines: string[] = [];
        if (c.orThrowNotFound !== false) {
          lines.push(`${indent}if (!${repo}.existsById(${idExpr})) {`);
          lines.push(`${indent}    throw new ResourceNotFoundException(${jstr(ent.name)}, ${idExpr});`);
          lines.push(`${indent}}`);
        }
        lines.push(`${indent}${repo}.deleteById(${idExpr});`);
        return lines;
      }
      return [`${indent}${repo}.delete(${ev(c.target)});`];
    }
    case 'service.call': {
      const targetSvc = ctx.allServices.find((s) => s.id === c.targetServiceId);
      const targetOp = ctx.allWorkflows.find((w) => w.id === c.targetOperationId);
      if (!targetSvc || !targetOp) return [`${indent}// Configure target service method`];
      const tgtClass = resolveServiceClass(targetSvc);
      const isSelf = targetSvc.id === ctx.svc.id;
      if (!isSelf) ctx.peerServices.add(tgtClass);
      const receiver = isSelf ? 'this' : uncap(tgtClass);
      const args = (c.callArgs ?? []).map((a) => ev(a.value)).join(', ');
      const call = `${receiver}.${targetOp.methodName || targetOp.name}(${args})`;
      if (c.output && targetOp.returnType && targetOp.returnType !== 'void') {
        return [`${indent}${targetOp.returnType} ${c.output} = ${call};`];
      }
      return [`${indent}${call};`];
    }
    case 'state.transition': {
      ctx.usesBizEx = true;
      const sm = ctx.stateMachines.find((m) => m.id === c.stateMachineId);
      if (!sm) return [`${indent}throw new BusinessException(HttpStatus.BAD_REQUEST, "State machine not configured");`];
      const smClass = `${sm.entity}${cap(sm.field)}StateMachine`;
      const enumClass = `${sm.entity}${cap(sm.field)}`;
      ctx.smBeans.add(smClass);
      ctx.repos.add(sm.entity);
      const target = ev(c.target);
      const toState = `${enumClass}.${c.toState || 'NEXT'}`;
      return [
        `${indent}if (!${uncap(smClass)}.canTransition(${target}.get${cap(sm.field)}(), ${toState})) {`,
        `${indent}    throw new BusinessException(HttpStatus.CONFLICT, "Invalid state transition");`,
        `${indent}}`,
        `${indent}${target}.set${cap(sm.field)}(${toState});`,
        `${indent}${uncap(sm.entity)}Repository.save(${target});`,
      ];
    }
    case 'logic.if': {
      const conds = (c.conditions ?? []).map((cond) => {
        const l = ev(cond.left);
        const r = ev(cond.right);
        if (cond.op === 'isNull') return `${l} == null`;
        if (cond.op === 'isNotNull') return `${l} != null`;
        if (cond.op === 'contains') return `${l} != null && String.valueOf(${l}).contains(String.valueOf(${r}))`;
        if (cond.op === 'eq') return `Objects.equals(${l}, ${r})`;
        if (cond.op === 'neq') return `!Objects.equals(${l}, ${r})`;
        const opSym = cond.op === 'lt' ? '<' : cond.op === 'lte' ? '<=' : cond.op === 'gt' ? '>' : '>=';
        return `${l} ${opSym} ${r}`;
      });
      const expr = conds.join(c.match === 'any' ? ' || ' : ' && ') || 'false';
      return [`${indent}if (${expr}) {`];
    }
    case 'logic.set':
      return (c.assignments ?? []).map((a) => `${indent}var ${a.name || 'val'} = ${ev(a.value)};`);
    case 'logic.math':
      return [`${indent}var ${c.output || 'result'} = ${ev(c.left)} ${c.op || '*'} ${ev(c.right)};`];
    case 'logic.aggregate':
      return [`${indent}var ${c.output || 'total'} = /* ${c.aggOp || 'count'} */ ${ev(c.source)}.size();`];
    case 'control.forEach':
      return [`${indent}for (var ${c.itemVar || 'item'} : ${ev(c.list)}) {`];
    case 'control.throw': {
      const status = c.httpStatus ?? (c.errorType === 'notFound' ? 404 : 400);
      if (c.errorType === 'notFound' || status === 404) {
        return [`${indent}throw new ResourceNotFoundException(${ev(c.message)});`];
      }
      ctx.usesBizEx = true;
      return [`${indent}throw new BusinessException(${statusToEnum(status)}, ${ev(c.message)});`];
    }
    case 'control.return': {
      if (!ctx.wf.returnType || ctx.wf.returnType === 'void') return [`${indent}return;`];
      const expr = ev(c.returnExpr);
      if (c.mapWithMapper && ctx.svc.entityName) {
        ctx.mappers.add(ctx.svc.entityName);
        const mapper = `${uncap(ctx.svc.entityName)}Mapper`;
        if (ctx.wf.returnType.startsWith('Page<')) return [`${indent}return ${expr}.map(${mapper}::toDto);`];
        if (ctx.wf.returnType.startsWith('List<')) return [`${indent}return ${mapper}.toDtoList(${expr});`];
        return [`${indent}return ${mapper}.toDto(${expr});`];
      }
      return [`${indent}return ${expr};`];
    }
    case 'control.stop':
      if (c.outcome === 'error') {
        ctx.usesBizEx = true;
        return [`${indent}throw new BusinessException(HttpStatus.BAD_REQUEST, ${ev(c.message)});`];
      }
      return [`${indent}return${c.result ? ` ${ev(c.result)}` : ''};`];
    case 'http.request':
      ctx.usesHttp = true;
      return [
        `${indent}ExternalHttpClient.HttpResult ${c.output || 'response'} = externalHttpClient.send(${jstr(c.method || 'GET')}, ${ev(c.url)}, headers, ${c.body ? ev(c.body) : 'null'});`,
      ];
    case 'notify.email':
      ctx.usesMail = true;
      return [`${indent}emailService.send(${ev(c.to)}, ${ev(c.subject)}, ${ev(c.body)});`];
  }
}

function compileFlowWithRanges(
  wf: Workflow,
  ctx: CompileStepContext,
  startLineOffset: number,
  filePath: string,
): { lines: string[]; ranges: ServiceNodeLocation[] } {
  const lines: string[] = [];
  const ranges: ServiceNodeLocation[] = [];
  const byId = new Map(wf.nodes.map((n) => [n.id, n]));
  const methodName = wf.methodName || wf.name;

  const visit = (nodeId: string | undefined, indent: string, seen: Set<string>) => {
    if (!nodeId || seen.has(nodeId)) return;
    const node = byId.get(nodeId);
    if (!node) return;
    seen.add(nodeId);

    if (node.data.kind === 'logic.if') {
      const start = startLineOffset + lines.length;
      const head = renderStepLines(node, ctx, indent);
      lines.push(...head);
      const tEdge = outgoing(wf.edges, node.id, 'true')[0];
      const fEdge = outgoing(wf.edges, node.id, 'false')[0];
      if (tEdge) visit(tEdge.target, indent + '    ', new Set(seen));
      if (fEdge) {
        lines.push(`${indent}} else {`);
        visit(fEdge.target, indent + '    ', new Set(seen));
      }
      lines.push(`${indent}}`);
      const end = startLineOffset + lines.length - 1;
      ranges.push({ workflowId: wf.id, filePath, methodName, startLine: start, endLine: end });
      return;
    }

    if (node.data.kind === 'control.forEach') {
      const start = startLineOffset + lines.length;
      lines.push(...renderStepLines(node, ctx, indent));
      const eachEdge = outgoing(wf.edges, node.id, 'each')[0];
      if (eachEdge) visit(eachEdge.target, indent + '    ', new Set(seen));
      lines.push(`${indent}}`);
      const end = startLineOffset + lines.length - 1;
      ranges.push({ workflowId: wf.id, filePath, methodName, startLine: start, endLine: end });
      const doneEdge = outgoing(wf.edges, node.id, 'done')[0];
      if (doneEdge) visit(doneEdge.target, indent, seen);
      return;
    }

    const start = startLineOffset + lines.length;
    const emitted = renderStepLines(node, ctx, indent);
    if (node.data.kind !== 'entry.method' && !node.data.kind.startsWith('trigger.')) {
      lines.push(...emitted);
      const end = startLineOffset + lines.length - 1;
      ranges.push({ workflowId: wf.id, filePath, methodName, startLine: start, endLine: end });
    } else {
      ranges.push({
        workflowId: wf.id,
        filePath,
        methodName,
        startLine: Math.max(1, startLineOffset - 1),
        endLine: Math.max(1, startLineOffset - 1),
      });
    }

    const nextEdge =
      outgoing(wf.edges, node.id, 'next')[0] ??
      outgoing(wf.edges, node.id, 'ok')[0];
    if (nextEdge) visit(nextEdge.target, indent, seen);
  };

  const entry = triggerOf(wf) ?? wf.nodes[0];
  if (entry) visit(entry.id, '        ', new Set());
  return { lines, ranges };
}

function formatParams(params: MethodParam[] | undefined): string {
  return (params ?? []).map((p) => `${p.type} ${p.name}`).join(', ');
}

function sortOps(ops: Workflow[]): Workflow[] {
  const order = new Map<string, number>(ALL_CRUD_ROLES.map((r, i) => [r, i]));
  return [...ops].sort((a, b) => {
    const ra = a.crudRole ? (order.get(a.crudRole) ?? 99) : 100;
    const rb = b.crudRole ? (order.get(b.crudRole) ?? 99) : 100;
    return ra !== rb ? ra - rb : a.createdAt.localeCompare(b.createdAt);
  });
}

/**
 * Generates an instant client-side Spring Boot preview mirroring `SpringServiceCodegen`
 * so CodePanel & StepInspector show real typed Service/ServiceImpl/Controller/Repository Java
 * with exact step-to-line highlighting.
 */
export function generateServicesSpringPreview(
  services: ServiceDefinition[],
  workflows: Workflow[],
  entities: ErdEntity[],
  basePackage: string,
  sharedStateMachines: StateMachine[],
  activeServiceId?: string,
): GeneratedServicePreview {
  const pkgPath = `src/main/java/${basePackage.replace(/\./g, '/')}/`;
  const files: Record<string, string> = {};
  const fileMeta: Record<string, ServiceFileMeta> = {};
  const nodeLocations: Record<string, ServiceNodeLocation> = {};
  const endpoints: ServiceEndpointInfo[] = [];
  let serviceCount = 0;
  let operationCount = 0;

  let anyBizEx = false;
  let anyHttp = false;
  let anyMail = false;
  let anyJobs = false;
  const usedSmIds = new Set<string>();

  for (const svc of services) {
    if (!svc.enabled) continue;
    const ops = sortOps(workflows.filter((w) => w.serviceId === svc.id && w.enabled));
    if (ops.length === 0 && svc.kind !== 'entity') continue;

    serviceCount++;
    operationCount += ops.length;
    const isActiveSvc = svc.id === activeServiceId;
    const scope: ServiceFileMeta['scope'] = isActiveSvc ? 'service' : 'other-service';

    const svcClass = resolveServiceClass(svc);
    const implClass = `${svcClass}Impl`;
    const ctrlBase = resolveControllerBase(svc, svcClass);
    const ctrlClass = `${ctrlBase}Controller`;

    const repos = new Set<string>();
    const mappers = new Set<string>();
    const peerServices = new Set<string>();
    const smBeans = new Set<string>();
    let svcUsesHttp = false;
    let svcUsesMail = false;
    let svcUsesBizEx = false;
    let svcNeedsResolve = false;

    const implFilePath = `${pkgPath}service/impl/${implClass}.java`;
    const ifaceFilePath = `${pkgPath}service/${svcClass}.java`;
    const ctrlFilePath = `${pkgPath}controller/${ctrlClass}.java`;

    // Pre-compile method bodies (collect deps first)
    const compiledMethods: {
      op: Workflow;
      headerLines: string[];
      rawBodyLines: string[];
      relRanges: ServiceNodeLocation[];
    }[] = [];

    for (const op of ops) {
      if (op.backgroundJob?.enabled) anyJobs = true;
      for (const n of op.nodes) {
        if (n.data.kind === 'state.transition' && n.data.config.stateMachineId) {
          usedSmIds.add(n.data.config.stateMachineId);
        }
      }
      const mName = op.methodName || op.name;
      const retType = op.returnType || 'void';
      const headerLines: string[] = ['    @Override'];
      if (op.exposure?.kind === 'schedule') {
        headerLines.push(`    @Scheduled(cron = ${jstr(op.exposure.cron || '0 0 9 * * *')})`);
      }
      if (op.readOnly) headerLines.push('    @Transactional(readOnly = true)');
      headerLines.push(`    public ${retType} ${mName}(${formatParams(op.params)}) {`);

      const stepCtx: CompileStepContext = {
        wf: op,
        svc,
        entities,
        stateMachines: sharedStateMachines,
        allServices: services,
        allWorkflows: workflows,
        repos,
        mappers,
        peerServices,
        smBeans,
        usesHttp: false,
        usesMail: false,
        usesBizEx: false,
        needsResolveRels: false,
      };
      const { lines: rawBodyLines, ranges: relRanges } = compileFlowWithRanges(op, stepCtx, 1, implFilePath);
      if (stepCtx.usesHttp) svcUsesHttp = true;
      if (stepCtx.usesMail) svcUsesMail = true;
      if (stepCtx.usesBizEx) svcUsesBizEx = true;
      if (stepCtx.needsResolveRels) svcNeedsResolve = true;

      compiledMethods.push({ op, headerLines, rawBodyLines, relRanges });

      // Record endpoint metadata
      const exp = op.exposure;
      if (exp?.kind === 'rest') {
        const sub = exp.subPath ? (exp.subPath.startsWith('/') ? exp.subPath : `/${exp.subPath}`) : '';
        endpoints.push({
          serviceId: svc.id,
          serviceName: svcClass,
          workflowId: op.id,
          methodName: mName,
          kind: 'rest',
          label: `${exp.httpMethod ?? 'POST'} ${(svc.basePath || '').replace(/\/+$/, '')}${sub}`,
        });
      } else if (exp?.kind === 'webhook') {
        endpoints.push({
          serviceId: svc.id,
          serviceName: svcClass,
          workflowId: op.id,
          methodName: mName,
          kind: 'webhook',
          label: `POST ${exp.webhookPath || `/webhooks/${mName}`}`,
          hasSecret: Boolean(exp.webhookSecret?.trim()),
        });
      } else if (exp?.kind === 'schedule') {
        endpoints.push({
          serviceId: svc.id,
          serviceName: svcClass,
          workflowId: op.id,
          methodName: mName,
          kind: 'schedule',
          label: `Cron ${exp.cron || '0 0 9 * * *'}`,
        });
      } else if (exp?.kind === 'entityEvent') {
        endpoints.push({
          serviceId: svc.id,
          serviceName: svcClass,
          workflowId: op.id,
          methodName: mName,
          kind: 'entityEvent',
          label: `On ${exp.eventEntity || 'Record'} ${exp.eventType || 'created'}`,
        });
      } else {
        endpoints.push({
          serviceId: svc.id,
          serviceName: svcClass,
          workflowId: op.id,
          methodName: mName,
          kind: 'internal',
          label: `${svcClass}.${mName}()`,
        });
      }

      // Custom Request DTO preview if customInputFields defined
      if (op.customInputFields?.length) {
        const dtoName =
          op.params?.find((p) => p.source === 'body' && p.type.endsWith('RequestDto'))?.type ||
          `${ctrlBase}${cap(mName)}RequestDto`;
        const dtoPath = `${pkgPath}dto/${dtoName}.java`;
        const dtoFields = op.customInputFields
          .filter((f) => f.name)
          .map((f) => `${f.required ? `    @NotNull\n` : ''}    private ${f.type} ${f.name};`)
          .join('\n\n');
        files[dtoPath] = `package ${basePackage}.dto;\n\nimport lombok.*;\n\n@Data\n@Builder\n@NoArgsConstructor\n@AllArgsConstructor\npublic class ${dtoName} {\n\n${dtoFields}\n}\n`;
        fileMeta[dtoPath] = {
          serviceId: svc.id,
          serviceName: svcClass,
          scope,
          purpose: `Custom request payload DTO for ${svcClass}.${mName}()`,
        };
      }
    }

    if (svcUsesBizEx) anyBizEx = true;
    if (svcUsesHttp) anyHttp = true;
    if (svcUsesMail) anyMail = true;

    // 1. Service Interface
    const ifaceMethods = ops
      .map((op) => `    ${op.returnType || 'void'} ${op.methodName || op.name}(${formatParams(op.params)});`)
      .join('\n\n');
    files[ifaceFilePath] = `package ${basePackage}.service;\n\nimport ${basePackage}.dto.*;\nimport org.springframework.data.domain.Page;\nimport org.springframework.data.domain.Pageable;\n\npublic interface ${svcClass} {\n\n${ifaceMethods || '    // No active operations'}\n}\n`;
    fileMeta[ifaceFilePath] = {
      serviceId: svc.id,
      serviceName: svcClass,
      scope,
      purpose: `Service interface (${ops.length} active method${ops.length === 1 ? '' : 's'})`,
    };

    // 2. ServiceImpl with exact 1-based line tracking per canvas step
    const fieldLines: string[] = [];
    for (const r of repos) fieldLines.push(`    private final ${r}Repository ${uncap(r)}Repository;`);
    for (const m of mappers) fieldLines.push(`    private final ${m}Mapper ${uncap(m)}Mapper;`);
    for (const p of peerServices) fieldLines.push(`    private final ${p} ${uncap(p)};`);
    for (const s of smBeans) fieldLines.push(`    private final ${s} ${uncap(s)};`);
    if (svcUsesHttp) fieldLines.push('    private final ExternalHttpClient externalHttpClient;');
    if (svcUsesMail) fieldLines.push('    private final EmailService emailService;');

    const implLines: string[] = [
      `package ${basePackage}.service.impl;`,
      '',
      `import ${basePackage}.dto.*;`,
      `import ${basePackage}.entity.*;`,
      `import ${basePackage}.mapper.*;`,
      `import ${basePackage}.repository.*;`,
      `import ${basePackage}.service.${svcClass};`,
      `import ${basePackage}.exception.*;`,
      'import lombok.RequiredArgsConstructor;',
      'import org.springframework.stereotype.Service;',
      'import org.springframework.transaction.annotation.Transactional;',
      '',
      '@Service',
      '@RequiredArgsConstructor',
      '@Transactional',
      `public class ${implClass} implements ${svcClass} {`,
      '',
      ...fieldLines,
      '',
    ];

    for (const cm of compiledMethods) {
      const headerStart = implLines.length + 1;
      implLines.push(...cm.headerLines);
      const bodyStart = implLines.length + 1;
      implLines.push(...cm.rawBodyLines);
      implLines.push('    }', '');
      for (const r of cm.relRanges) {
        const isEntryRange = r.startLine <= 0;
        const startLine = isEntryRange ? headerStart : bodyStart + r.startLine - 1;
        const endLine = isEntryRange ? headerStart + cm.headerLines.length - 1 : bodyStart + r.endLine - 1;
        // Find matching node id via order — store exact line range keyed by nodeId below
        void startLine;
        void endLine;
      }
      // Compute nodeLocations accurately directly using exact bodyStart
      const stepCtx2: CompileStepContext = {
        wf: cm.op,
        svc,
        entities,
        stateMachines: sharedStateMachines,
        allServices: services,
        allWorkflows: workflows,
        repos: new Set(),
        mappers: new Set(),
        peerServices: new Set(),
        smBeans: new Set(),
        usesHttp: false,
        usesMail: false,
        usesBizEx: false,
        needsResolveRels: false,
      };
      const located = compileFlowWithNodeIds(cm.op, stepCtx2, bodyStart, headerStart, cm.headerLines.length, implFilePath);
      for (const [nid, loc] of Object.entries(located)) {
        nodeLocations[nid] = loc;
      }
    }

    if (svcNeedsResolve && svc.entityName) {
      implLines.push(
        `    private void resolveRelationships(${svc.entityName}RequestDto dto, ${svc.entityName} entity) {`,
        '        // Resolves @ManyToOne / @OneToMany / @ManyToMany foreign keys from DTO IDs',
        '    }',
      );
    }
    implLines.push('}', '');
    files[implFilePath] = implLines.join('\n');
    fileMeta[implFilePath] = {
      serviceId: svc.id,
      serviceName: svcClass,
      scope,
      purpose: `Typed Spring @Service implementation using repositories & MapStruct`,
    };

    // 3. REST Controller (only when ≥1 REST operation is active)
    const restOps = ops.filter((o) => o.exposure?.kind === 'rest');
    if (restOps.length > 0) {
      const ctrlMethods = restOps
        .map((op) => {
          const exp = op.exposure!;
          const m = (exp.httpMethod ?? 'POST').toUpperCase();
          const ann =
            m === 'GET' ? '@GetMapping' : m === 'PUT' ? '@PutMapping' : m === 'PATCH' ? '@PatchMapping' : m === 'DELETE' ? '@DeleteMapping' : '@PostMapping';
          const sub = exp.subPath ? `(${jstr(exp.subPath.startsWith('/') ? exp.subPath : '/' + exp.subPath)})` : '';
          const mName = op.methodName || op.name;
          const retType = op.returnType || 'void';
          const cParams = (op.params ?? [])
            .map((p) => {
              if (p.source === 'path') return `@PathVariable ${p.type} ${p.name}`;
              if (p.source === 'query') return `@RequestParam ${p.type} ${p.name}`;
              if (p.source === 'pageable') return `@PageableDefault(size = 20) Pageable ${p.name}`;
              return `@Valid @RequestBody ${p.type} ${p.name}`;
            })
            .join(', ');
          const args = (op.params ?? []).map((p) => p.name).join(', ');
          const call = `${uncap(svcClass)}.${mName}(${args})`;
          const body =
            retType === 'void'
              ? `        ${call};\n        return ResponseEntity.noContent().build();`
              : exp.statusCode === 201
                ? `        return ResponseEntity.status(HttpStatus.CREATED).body(${call});`
                : `        return ResponseEntity.ok(${call});`;
          return `    ${ann}${sub}\n    public ResponseEntity<${retType === 'void' ? 'Void' : retType}> ${mName}(${cParams}) {\n${body}\n    }`;
        })
        .join('\n\n');

      files[ctrlFilePath] = `package ${basePackage}.controller;\n\nimport ${basePackage}.dto.*;\nimport ${basePackage}.service.${svcClass};\nimport lombok.RequiredArgsConstructor;\nimport org.springframework.http.HttpStatus;\nimport org.springframework.http.ResponseEntity;\nimport org.springframework.web.bind.annotation.*;\n\n@RestController\n@RequestMapping(${jstr(svc.basePath || '/api/service')})\n@RequiredArgsConstructor\n@CrossOrigin(origins = "*")\npublic class ${ctrlClass} {\n\n    private final ${svcClass} ${uncap(svcClass)};\n\n${ctrlMethods}\n}\n`;
      fileMeta[ctrlFilePath] = {
        serviceId: svc.id,
        serviceName: svcClass,
        scope,
        purpose: `REST controller (${restOps.length} endpoint${restOps.length === 1 ? '' : 's'} at ${svc.basePath || '/api'})`,
      };
    }

    // 4. Repository preview for entity services
    if (svc.kind === 'entity' && svc.entityName) {
      const ent = entities.find((e) => e.name === svc.entityName);
      const pkType = ent?.attributes.find((a) => a.primaryKey)?.type || 'Long';
      const needsSpec = ops.some((o) =>
        o.nodes.some(
          (n) =>
            n.data.kind === 'data.find' &&
            (n.data.config.mode === 'list' || n.data.config.mode === 'first') &&
            ((n.data.config.filters?.length ?? 0) > 0 || Boolean(n.data.config.sortField)),
        ),
      );
      const repoPath = `${pkgPath}repository/${svc.entityName}Repository.java`;
      files[repoPath] = `package ${basePackage}.repository;\n\nimport ${basePackage}.entity.${svc.entityName};\nimport org.springframework.data.jpa.repository.JpaRepository;\n${needsSpec ? 'import org.springframework.data.jpa.repository.JpaSpecificationExecutor;\n' : ''}import org.springframework.stereotype.Repository;\n\n@Repository\npublic interface ${svc.entityName}Repository extends JpaRepository<${svc.entityName}, ${pkType}>${needsSpec ? `, JpaSpecificationExecutor<${svc.entityName}>` : ''} {\n}\n`;
      fileMeta[repoPath] = {
        serviceId: svc.id,
        serviceName: svcClass,
        scope,
        purpose: needsSpec
          ? `Spring Data JPA repository + Specification support for ${svc.entityName}`
          : `Spring Data JPA repository for ${svc.entityName}`,
      };
    }
  }

  // Conditional support files shown only when used
  for (const sm of sharedStateMachines) {
    if (!sm.entity || !sm.field) continue;
    const isRelevant = usedSmIds.has(sm.id) || services.some((s) => s.enabled && s.entityName === sm.entity);
    if (!isRelevant) continue;
    const smClass = `${sm.entity}${cap(sm.field)}StateMachine`;
    const enumType = `${sm.entity}${cap(sm.field)}`;
    const smPath = `${pkgPath}service/statemachine/${smClass}.java`;
    const transitionLines = (sm.transitions ?? []).map(
      (t) => `        allowed.computeIfAbsent(${enumType}.${t.from}, k -> EnumSet.noneOf(${enumType}.class)).add(${enumType}.${t.to});`,
    );
    files[smPath] = [
      `package ${basePackage}.service.statemachine;`,
      '',
      `import ${basePackage}.entity.${enumType};`,
      'import java.util.EnumMap;',
      'import java.util.EnumSet;',
      'import java.util.Map;',
      'import java.util.Set;',
      'import org.springframework.stereotype.Component;',
      '',
      '@Component',
      `public class ${smClass} {`,
      `    private final Map<${enumType}, Set<${enumType}>> allowed = new EnumMap<>(${enumType}.class);`,
      '',
      `    public ${smClass}() {`,
      ...transitionLines,
      '    }',
      '',
      `    public ${enumType} initialState() {`,
      `        return ${sm.initialState ? `${enumType}.${sm.initialState}` : 'null'};`,
      '    }',
      '',
      `    public boolean canTransition(${enumType} from, ${enumType} to) {`,
      '        return from != null && to != null && allowed.getOrDefault(from, Set.of()).contains(to);',
      '    }',
      '}',
      '',
    ].join('\n');
    fileMeta[smPath] = {
      scope: 'support',
      purpose: `Reusable @Component state machine for ${sm.entity}.${sm.field}`,
    };
  }
  if (anyJobs) {
    const p = `${pkgPath}service/jobs/WorkflowJobService.java`;
    files[p] = [
      `package ${basePackage}.service.jobs;`,
      '',
      'import org.springframework.boot.context.event.ApplicationReadyEvent;',
      'import org.springframework.context.event.EventListener;',
      'import org.springframework.scheduling.TaskScheduler;',
      'import org.springframework.stereotype.Service;',
      '',
      '@Service',
      'public class WorkflowJobService {',
      '    // Schedules non-blocking retries via TaskScheduler and nextRetryAt',
      '    private final TaskScheduler taskScheduler;',
      '',
      '    @EventListener(ApplicationReadyEvent.class)',
      '    public void recoverInterruptedJobs() {',
      '        // Re-queues RUNNING jobs left behind by an unclean restart',
      '    }',
      '}',
      '',
    ].join('\n');
    fileMeta[p] = { scope: 'support', purpose: 'Durable async job runner using TaskScheduler & nextRetryAt' };
  }
  if (anyBizEx) {
    const p = `${pkgPath}exception/BusinessException.java`;
    files[p] = `package ${basePackage}.exception;\n\nimport org.springframework.http.HttpStatus;\n\npublic class BusinessException extends RuntimeException {\n    private final HttpStatus status;\n    public BusinessException(HttpStatus status, String message) {\n        super(message);\n        this.status = status;\n    }\n    public HttpStatus getStatus() { return status; }\n}\n`;
    fileMeta[p] = { scope: 'support', purpose: 'HTTP status-aware domain exception handled by GlobalExceptionHandler' };
  }
  if (anyMail) {
    const p = `${pkgPath}service/support/EmailService.java`;
    files[p] = [
      `package ${basePackage}.service.support;`,
      '',
      'import org.springframework.beans.factory.ObjectProvider;',
      'import org.springframework.mail.javamail.JavaMailSender;',
      'import org.springframework.stereotype.Component;',
      '',
      '@Component',
      'public class EmailService {',
      '    private final ObjectProvider<JavaMailSender> mailSenderProvider;',
      '    public EmailService(ObjectProvider<JavaMailSender> mailSenderProvider) {',
      '        this.mailSenderProvider = mailSenderProvider;',
      '    }',
      '    public void send(String to, String subject, String body) { /* SMTP or structured log fallback */ }',
      '}',
      '',
    ].join('\n');
    fileMeta[p] = { scope: 'support', purpose: 'Email delivery helper (emitted on demand)' };
  }
  if (anyHttp) {
    const p = `${pkgPath}service/support/ExternalHttpClient.java`;
    files[p] = [
      `package ${basePackage}.service.support;`,
      '',
      'import org.springframework.stereotype.Component;',
      'import org.springframework.web.client.RestClient;',
      '',
      '@Component',
      'public class ExternalHttpClient {',
      '    private final RestClient restClient = RestClient.create();',
      '}',
      '',
    ].join('\n');
    fileMeta[p] = { scope: 'support', purpose: 'Spring 6 RestClient wrapper (emitted on demand)' };
  }

  return { files, fileMeta, nodeLocations, endpoints, serviceCount, operationCount };
}

function compileFlowWithNodeIds(
  wf: Workflow,
  ctx: CompileStepContext,
  bodyStart: number,
  headerStart: number,
  headerLen: number,
  filePath: string,
): Record<string, ServiceNodeLocation> {
  const locs: Record<string, ServiceNodeLocation> = {};
  const byId = new Map(wf.nodes.map((n) => [n.id, n]));
  const methodName = wf.methodName || wf.name;
  let lineCursor = bodyStart;

  const walk = (nodeId: string | undefined, indent: string, seen: Set<string>) => {
    if (!nodeId || seen.has(nodeId)) return;
    const node = byId.get(nodeId);
    if (!node) return;
    seen.add(nodeId);

    if (node.data.kind === 'entry.method' || node.data.kind.startsWith('trigger.')) {
      locs[node.id] = {
        workflowId: wf.id,
        filePath,
        methodName,
        startLine: headerStart,
        endLine: headerStart + headerLen - 1,
      };
      const nxt = outgoing(wf.edges, node.id, 'next')[0];
      if (nxt) walk(nxt.target, indent, seen);
      return;
    }

    if (node.data.kind === 'logic.if') {
      const start = lineCursor;
      lineCursor += renderStepLines(node, ctx, indent).length;
      const tEdge = outgoing(wf.edges, node.id, 'true')[0];
      const fEdge = outgoing(wf.edges, node.id, 'false')[0];
      if (tEdge) walk(tEdge.target, indent + '    ', new Set(seen));
      if (fEdge) {
        lineCursor += 1; // } else {
        walk(fEdge.target, indent + '    ', new Set(seen));
      }
      lineCursor += 1; // }
      locs[node.id] = { workflowId: wf.id, filePath, methodName, startLine: start, endLine: lineCursor - 1 };
      return;
    }

    if (node.data.kind === 'control.forEach') {
      const start = lineCursor;
      lineCursor += renderStepLines(node, ctx, indent).length;
      const eachEdge = outgoing(wf.edges, node.id, 'each')[0];
      if (eachEdge) walk(eachEdge.target, indent + '    ', new Set(seen));
      lineCursor += 1; // }
      locs[node.id] = { workflowId: wf.id, filePath, methodName, startLine: start, endLine: lineCursor - 1 };
      const doneEdge = outgoing(wf.edges, node.id, 'done')[0];
      if (doneEdge) walk(doneEdge.target, indent, seen);
      return;
    }

    const start = lineCursor;
    const emitted = renderStepLines(node, ctx, indent);
    lineCursor += emitted.length;
    locs[node.id] = { workflowId: wf.id, filePath, methodName, startLine: start, endLine: Math.max(start, lineCursor - 1) };

    const nxt = outgoing(wf.edges, node.id, 'next')[0] ?? outgoing(wf.edges, node.id, 'ok')[0];
    if (nxt) walk(nxt.target, indent, seen);
  };

  const entry = triggerOf(wf) ?? wf.nodes[0];
  if (entry) walk(entry.id, '        ', new Set());
  return locs;
}

/** Generates a real-time typed Java snippet for a single selected step inside StepInspector. */
export function generateServiceStepSnippet(
  wf: Workflow,
  svc: ServiceDefinition | undefined,
  nodeId: string,
  entities: ErdEntity[],
  basePackage: string,
  sharedStateMachines: StateMachine[],
  allServices: ServiceDefinition[],
  allWorkflows: Workflow[],
): ServiceStepSnippet | null {
  const node = wf.nodes.find((n) => n.id === nodeId);
  if (!node) return null;
  const effectiveSvc: ServiceDefinition = svc ?? {
    id: 'tmp',
    name: 'AppService',
    kind: 'standalone',
    enabled: true,
    createdAt: wf.createdAt,
    updatedAt: wf.updatedAt,
  };
  const svcClass = resolveServiceClass(effectiveSvc);
  const filePath = `src/main/java/${basePackage.replace(/\./g, '/')}/service/impl/${svcClass}Impl.java`;
  const ctx: CompileStepContext = {
    wf,
    svc: effectiveSvc,
    entities,
    stateMachines: sharedStateMachines,
    allServices,
    allWorkflows,
    repos: new Set(),
    mappers: new Set(),
    peerServices: new Set(),
    smBeans: new Set(),
    usesHttp: false,
    usesMail: false,
    usesBizEx: false,
    needsResolveRels: false,
  };
  const mName = wf.methodName || wf.name;
  let code: string;
  if (node.data.kind === 'entry.method') {
    const ret = wf.returnType || 'void';
    const ann = wf.readOnly ? '@Transactional(readOnly = true)\n' : '';
    code = `${ann}public ${ret} ${mName}(${formatParams(wf.params)}) {\n    // ...\n}`;
  } else {
    code = renderStepLines(node, ctx, '').join('\n');
  }
  const preview = generateServicesSpringPreview(
    allServices,
    allWorkflows,
    entities,
    basePackage,
    sharedStateMachines,
    effectiveSvc.id,
  );
  const loc = preview.nodeLocations[nodeId];
  return {
    methodName: mName,
    code,
    filePath,
    lineRange: loc ? { startLine: loc.startLine, endLine: loc.endLine } : undefined,
  };
}
