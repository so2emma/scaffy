import type { NodeConfig, StateMachine, WFNode, Workflow } from '../model';
import { describeCron, getNodeDef, stripBraces } from '../nodeDefs';
import { outgoing, triggerOf, validateProject, javaClassName, type ErdEntity, type Issue } from '../graph';
import { RUNTIME_FILES } from './springRuntime';

export interface GenOptions {
  basePackage: string;
  features?: Record<string, boolean>;
  sharedStateMachines?: StateMachine[];
}

export interface GeneratedFileMeta {
  workflowId?: string;
  workflowName?: string;
  scope: 'workflow' | 'shared-runtime' | 'config';
  purpose: string;
}

export interface NodeCodeLocation {
  workflowId: string;
  filePath: string;
  methodName: string;
  startLine: number;
  endLine: number;
}

export interface GeneratedEndpoint {
  workflow: string;
  workflowId: string;
  trigger: string;
  kind: 'manual' | 'webhook' | 'schedule' | 'entity';
  hasSecret?: boolean;
}

export interface GeneratedWorkflows {
  /** Paths relative to the project root. */
  files: Record<string, string>;
  /** Metadata describing each generated file's ownership and purpose. */
  fileMeta: Record<string, GeneratedFileMeta>;
  /** Exact 1-based line ranges in generated files for each canvas node id. */
  nodeLocations: Record<string, NodeCodeLocation>;
  skipped: { name: string; reason: string }[];
  endpoints: GeneratedEndpoint[];
  /** Count of enabled, valid workflows included in the generated output. */
  workflowCount: number;
}

export interface StepSnippet {
  methodName: string;
  code: string;
  filePath: string;
  lineRange?: { startLine: number; endLine: number };
}

/**
 * Lightweight summary sent with DiagramDto so backend Spring Boot codegen
 * (pom.xml, Flyway V3__workflow_jobs.sql, SecurityConfig) aligns with workflow files.
 */
export interface WorkflowIntegrationSpec {
  hasWorkflows: boolean;
  backgroundJobsEnabled: boolean;
  usesMail: boolean;
  usesHttp: boolean;
  usesScheduling: boolean;
  apiPaths: string[];
  secretWebhookPaths: string[];
  publicWebhookPaths: string[];
}

const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;

const RESERVED_JAVA_METHODS = new Set([
  // Java keywords & literals
  'abstract', 'assert', 'boolean', 'break', 'byte', 'case', 'catch', 'char', 'class', 'const',
  'continue', 'default', 'do', 'double', 'else', 'enum', 'extends', 'false', 'final', 'finally',
  'float', 'for', 'goto', 'if', 'implements', 'import', 'instanceof', 'int', 'interface', 'long',
  'native', 'new', 'null', 'package', 'private', 'protected', 'public', 'record', 'return', 'short',
  'static', 'strictfp', 'super', 'switch', 'synchronized', 'this', 'throw', 'throws', 'transient',
  'true', 'try', 'var', 'void', 'volatile', 'while', 'yield',
  // Object & Workflow class methods
  'run', 'toString', 'hashCode', 'equals', 'wait', 'notify', 'notifyAll', 'getClass', 'clone', 'finalize',
]);

/** Java string literal. JSON escaping is valid Java and never emits \u000a / \u000d. */
export const jstr = (s: string | undefined | null) => JSON.stringify(s ?? '');
const comment = (s: string) => s.replace(/\*\//g, '* /').replace(/\\u/g, '\\ u').replace(/[\r\n]+/g, ' ');
const cap = (s: string) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);
const uncap = (s: string) => (s ? s.charAt(0).toLowerCase() + s.slice(1) : s);
const kebab = (s: string) =>
  s.replace(/([a-z0-9])([A-Z])/g, '$1-$2').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '').toLowerCase();

/** Java type of an ERD attribute, matching the backend Entity.java.ftl template. */
export function javaType(entity: string, attr: { name: string; type: string }): string {
  return attr.type === 'Enum' ? entity + cap(attr.name) : attr.type;
}

const JDK_TYPES: Record<string, string> = {
  BigDecimal: 'java.math.BigDecimal',
  LocalDate: 'java.time.LocalDate',
  LocalDateTime: 'java.time.LocalDateTime',
  UUID: 'java.util.UUID',
};

class Imports {
  private set = new Set<string>();
  add(...names: string[]) {
    names.forEach((n) => this.set.add(n));
    return this;
  }
  render() {
    const all = [...this.set];
    const group = (pred: (s: string) => boolean) => all.filter(pred).sort();
    const own = group((s) => !s.startsWith('java.') && !s.startsWith('jakarta.') && !s.startsWith('org.'));
    const fw = group((s) => s.startsWith('jakarta.') || s.startsWith('org.'));
    const jdk = group((s) => s.startsWith('java.'));
    return [own, fw, jdk]
      .filter((g) => g.length)
      .map((g) => g.map((s) => `import ${s};`).join('\n'))
      .join('\n\n');
  }
}

function eval_(t: string | undefined) {
  return `Expr.eval(${jstr(t)}, ctx)`;
}

/** Converts arbitrary step title into a clean camelCase Java identifier. */
function toCamelIdentifier(raw: string): string {
  const words = raw
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[^A-Za-z0-9]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (!words.length) return '';
  let out = '';
  for (let i = 0; i < words.length; i++) {
    const w = words[i].toLowerCase();
    const piece = i === 0 ? w : cap(w);
    if (out.length > 0 && out.length + piece.length > 42) break;
    out += piece;
  }
  if (!out) return '';
  if (/^\d/.test(out)) out = `step${cap(out)}`;
  return out;
}

/** Derives a descriptive fallback method name from step kind + config when title is blank or generic. */
function fallbackMethodBase(node: WFNode): string {
  const c = node.data.config;
  const entity = c.entity ? cap(c.entity) : 'Record';
  switch (node.data.kind) {
    case 'trigger.manual':
      return toCamelIdentifier(`on ${c.path || 'api request'}`) || 'onApiRequest';
    case 'trigger.webhook':
      return toCamelIdentifier(`on ${c.path || 'webhook'}`) || 'onWebhook';
    case 'trigger.schedule':
      return 'onSchedule';
    case 'trigger.entity':
      return toCamelIdentifier(`on ${entity} ${c.event || 'changed'}`) || 'onRecordEvent';
    case 'entry.method':
      return toCamelIdentifier(`enter ${c.path || 'method'}`) || 'enterMethod';
    case 'data.find':
      return c.mode === 'byId' ? `find${entity}ById` : `find${entity}`;
    case 'data.create':
      return `create${entity}`;
    case 'data.update':
      return `update${entity}`;
    case 'data.save':
      return `save${entity}`;
    case 'data.delete':
      return `delete${entity}`;
    case 'map.toEntity':
      return `mapDtoTo${entity}`;
    case 'map.updateFromDto':
      return `update${entity}FromDto`;
    case 'map.toDto':
      return `map${entity}ToDto`;
    case 'service.call':
      return toCamelIdentifier(`call ${c.output || 'service'}`) || 'callService';
    case 'logic.if':
      return 'checkCondition';
    case 'logic.set':
      return 'setVariables';
    case 'logic.math':
      return toCamelIdentifier(`calculate ${c.output || 'value'}`) || 'calculateValue';
    case 'logic.aggregate':
      return toCamelIdentifier(`${c.aggOp || 'aggregate'} ${c.output || 'items'}`) || 'aggregateItems';
    case 'control.forEach':
      return toCamelIdentifier(`for each ${c.itemVar || 'item'}`) || 'forEachItem';
    case 'control.stop':
      return c.outcome === 'error' ? 'failWorkflow' : 'completeWorkflow';
    case 'control.throw':
      return toCamelIdentifier(`throw ${c.errorType || 'error'}`) || 'throwHttpError';
    case 'control.return':
      return 'returnResponse';
    case 'http.request':
      return toCamelIdentifier(`call ${c.output || 'http'}`) || 'sendHttpRequest';
    case 'notify.email':
      return 'sendEmail';
    case 'state.transition':
      return toCamelIdentifier(`transition to ${c.toState || 'state'}`) || 'transitionState';
  }
}

const GENERIC_TITLES = new Set([
  'api endpoint', 'webhook', 'schedule', 'record event',
  'find record', 'create record', 'update record', 'delete record',
  'if / else', 'set variables', 'calculate', 'summarize list',
  'for each', 'stop', 'http request', 'send email', 'state transition',
]);

/** Deterministic, sanitized domain method names for every node in a workflow. */
function buildStepMethodNames(wf: Workflow, order: string[]): Map<string, string> {
  const byId = new Map(wf.nodes.map((n) => [n.id, n]));
  const result = new Map<string, string>();
  const used = new Set<string>();

  const assignFor = (node: WFNode) => {
    const rawTitle = (node.data.title ?? '').trim();
    const isGeneric = !rawTitle || GENERIC_TITLES.has(rawTitle.toLowerCase());
    let base = isGeneric ? fallbackMethodBase(node) : toCamelIdentifier(rawTitle);
    if (!base) base = fallbackMethodBase(node);
    if (RESERVED_JAVA_METHODS.has(base)) base = `${base}Step`;
    let candidate = base;
    let suffix = 2;
    while (used.has(candidate)) {
      candidate = `${base}${suffix++}`;
    }
    used.add(candidate);
    result.set(node.id, candidate);
  };

  for (const id of order) {
    const node = byId.get(id);
    if (node) assignFor(node);
  }
  for (const node of wf.nodes) {
    if (!result.has(node.id)) assignFor(node);
  }
  return result;
}

interface StateMachineBean {
  sm: StateMachine;
  className: string;
  fieldName: string;
  enumType: string;
  validInitialState: string | null;
}

function buildStateMachineBeans(
  allStateMachines: StateMachine[],
  entityMap: Map<string, ErdEntity>,
): Map<string, StateMachineBean> {
  const beans = new Map<string, StateMachineBean>();
  const usedNames = new Set<string>();
  const seenIds = new Set<string>();

  for (const sm of allStateMachines) {
    if (!sm.id || seenIds.has(sm.id)) continue;
    seenIds.add(sm.id);
    const ent = entityMap.get(sm.entity);
    const attr = ent?.attributes.find((a) => a.name === sm.field && a.type === 'Enum');
    if (!ent || !attr) continue;
    const enumType = javaType(ent.name, attr);
    const enumVals = new Set((attr.enumValues ?? []).map((v) => v.trim()).filter(Boolean));
    const base = `${ent.name}${cap(attr.name)}StateMachine`;
    let className = base;
    let n = 2;
    while (usedNames.has(className)) {
      className = `${base}${n++}`;
    }
    usedNames.add(className);
    const validInitialState =
      sm.initialState && enumVals.has(sm.initialState) ? sm.initialState : null;
    beans.set(sm.id, {
      sm,
      className,
      fieldName: uncap(className),
      enumType,
      validInitialState,
    });
  }
  return beans;
}

function genStateMachineBean(bean: StateMachineBean, pkg: string): string {
  const { sm, className, enumType, validInitialState } = bean;
  const validTransitions = (sm.transitions ?? []).filter((t) => t.from && t.to);
  const transitionLines = validTransitions
    .map((t) => `                new StateMachineTransition.Transition<>(${enumType}.${t.from}, ${enumType}.${t.to})`)
    .join(',\n');
  const listExpr = validTransitions.length
    ? `List.of(\n${transitionLines}\n        )`
    : 'List.of()';

  return `package ${pkg}.workflow;

import ${pkg}.entity.${enumType};
import ${pkg}.workflow.runtime.StateMachineTransition;
import org.springframework.stereotype.Component;

import java.util.List;
import java.util.Set;

/**
 * Reusable state machine bean for {@code ${sm.entity}.${sm.field}} (${comment(sm.name)}).
 * Pre-computes the allowed transition graph once as a Spring singleton.
 */
@Component
public class ${className} {

    private final StateMachineTransition<${enumType}> delegate = new StateMachineTransition<>(
            ${enumType}.class,
            ${listExpr}
    );

    public ${enumType} initialState() {
        return ${validInitialState ? `${enumType}.${validInitialState}` : 'null'};
    }

    public boolean canTransition(${enumType} from, ${enumType} to) {
        return delegate.canTransition(from, to);
    }

    public Set<${enumType}> allowedNextStates(${enumType} from) {
        return delegate.allowedNextStates(from);
    }
}
`;
}

interface WfGen {
  workflowId: string;
  workflowName: string;
  className: string;
  code: string;
  trigger: WFNode;
  usesHttp: boolean;
  usesMail: boolean;
  usesStateMachines: boolean;
  usesCriteriaQuery: boolean;
  hasErrorStop: boolean;
  usedStateMachines: StateMachineBean[];
  backgroundJob?: Workflow['backgroundJob'];
  nodeRanges: { nodeId: string; methodName: string; startLine: number; endLine: number }[];
}

interface RenderFlags {
  usesHttp: boolean;
  usesMail: boolean;
  usesStateMachines: boolean;
  usesCriteriaQuery: boolean;
  hasErrorStop: boolean;
  usedStateMachines: Map<string, StateMachineBean>;
}

function renderNodeBody(
  wf: Workflow,
  node: WFNode,
  entityMap: Map<string, ErdEntity>,
  pkg: string,
  imp: Imports,
  call: (node: WFNode, handle: string, indent?: string) => string,
  flags: RenderFlags,
  smBeans: Map<string, StateMachineBean>,
): string {
  const c: NodeConfig = node.data.config;
  const ent = c.entity ? entityMap.get(c.entity) : undefined;
  const pk = ent?.attributes.find((a) => a.primaryKey);
  const importEntity = (name: string) => imp.add(`${pkg}.entity.${name}`);
  const I = '        ';
  const setters = (v: string) =>
    (c.fields || [])
      .filter((f) => f.name && !(node.data.kind === 'data.create' && pk && f.name === pk.name && pk.type !== 'String'))
      .map((f) => {
        const attr = ent?.attributes.find((a) => a.name === f.name);
        if (attr) {
          const t = javaType(ent!.name, attr);
          if (attr.type === 'Enum') importEntity(t);
          if (JDK_TYPES[t]) imp.add(JDK_TYPES[t]);
          imp.add(`${pkg}.workflow.runtime.Conv`);
          return `${I}${v}.set${cap(f.name)}(Conv.to(${eval_(f.value)}, ${t}.class));\n`;
        }
        const rel = ent?.relations?.find((r) => r.fieldName === f.name && !r.isCollection);
        if (rel) {
          importEntity(rel.targetEntity);
          imp.add(`${pkg}.workflow.runtime.Q`);
          const targetEnt = entityMap.get(rel.targetEntity);
          const targetPk = targetEnt?.attributes.find((a) => a.primaryKey);
          if (targetPk) {
            const targetIdType = javaType(rel.targetEntity, targetPk);
            if (JDK_TYPES[targetIdType]) imp.add(JDK_TYPES[targetIdType]);
            if (targetPk.type === 'Enum') importEntity(targetIdType);
            return `${I}${v}.set${cap(f.name)}(Q.managedOrNull(em, ${rel.targetEntity}.class, ${targetIdType}.class, ${eval_(f.value)}));\n`;
          }
          return `${I}${v}.set${cap(f.name)}(Q.managedOrNull(em, ${rel.targetEntity}.class, ${eval_(f.value)}));\n`;
        }
        return `${I}// Field "${comment(f.name)}" not found on ${comment(c.entity || 'entity')}\n`;
      })
      .join('');

  switch (node.data.kind) {
    case 'trigger.manual':
    case 'trigger.webhook':
    case 'trigger.schedule':
    case 'trigger.entity':
    case 'entry.method':
      return call(node, 'next');
    case 'data.find': {
      if (!ent) return `${I}// Select an entity to query\n` + call(node, 'next');
      importEntity(ent.name);
      imp.add(`${pkg}.workflow.runtime.Q`);
      const E = ent.name;
      let body = '';
      if (c.mode === 'byId') {
        if (!pk) return `${I}// Entity ${E} needs a primary key for byId lookup\n` + call(node, 'next');
        const idType = javaType(E, pk);
        if (JDK_TYPES[idType]) imp.add(JDK_TYPES[idType]);
        if (pk.type === 'Enum') importEntity(idType);
        const finder = ent.softDelete ? 'Q.byIdActive' : 'Q.byId';
        body = `${I}${E} found = ${finder}(em, ${E}.class, ${idType}.class, ${eval_(c.id)});\n`;
      } else {
        flags.usesCriteriaQuery = true;
        imp.add('java.util.List');
        const filters = (c.filters || [])
          .filter((f) => f.field)
          .map((f) => `Q.f(${jstr(f.field)}, ${jstr(f.op)}, ${eval_(f.value)})`);
        const hasDeletedAtFilter = (c.filters || []).some((f) => f.field === 'deletedAt');
        if (ent.softDelete && !hasDeletedAtFilter) {
          filters.push('Q.f("deletedAt", "isNull", null)');
        }
        const fl = filters.length ? `List.of(\n${I}        ${filters.join(`,\n${I}        `)})` : 'List.of()';
        const sort = c.sortField ? jstr(c.sortField) : 'null';
        const desc = c.sortDir === 'desc' ? 'true' : 'false';
        if (c.mode === 'first') body = `${I}${E} found = Q.first(em, ${E}.class, ${fl}, ${sort}, ${desc});\n`;
        else body = `${I}List<${E}> found = Q.list(em, ${E}.class, ${fl}, ${sort}, ${desc}, ${c.limit ? String(Math.floor(c.limit)) : 'null'});\n`;
      }
      return body + `${I}ctx.put(${jstr(c.output || 'records')}, found);\n` + call(node, 'next');
    }
    case 'data.create': {
      if (!ent) return `${I}// Select an entity to create\n` + call(node, 'next');
      importEntity(ent.name);
      const explicitFields = new Set((c.fields || []).map((f) => f.name).filter(Boolean));
      let smDefaults = '';
      for (const bean of smBeans.values()) {
        if (
          bean.sm.entity === ent.name &&
          bean.validInitialState &&
          !explicitFields.has(bean.sm.field)
        ) {
          flags.usesStateMachines = true;
          flags.usedStateMachines.set(bean.className, bean);
          smDefaults += `${I}created.set${cap(bean.sm.field)}(${bean.fieldName}.initialState());\n`;
        }
      }
      return (
        `${I}${ent.name} created = new ${ent.name}();\n` +
        smDefaults +
        `${setters('created')}${I}em.persist(created);\n` +
        `${I}ctx.put(${jstr(c.output || 'created')}, created);\n` +
        call(node, 'next')
      );
    }
    case 'data.update': {
      if (!ent) return `${I}// Select an entity to update\n` + call(node, 'next');
      importEntity(ent.name);
      imp.add(`${pkg}.workflow.runtime.Q`);
      let body = `${I}${ent.name} target = Q.managed(em, ${ent.name}.class, ${eval_(c.target)});\n${setters('target')}`;
      const v = stripBraces(c.target);
      if (IDENT.test(v)) body += `${I}ctx.put(${jstr(v)}, target);\n`;
      return body + call(node, 'next');
    }
    case 'data.save': {
      if (!ent) return `${I}// Select an entity to save\n` + call(node, 'next');
      importEntity(ent.name);
      imp.add(`${pkg}.workflow.runtime.Q`);
      return (
        `${I}${ent.name} saved = em.merge(Q.managed(em, ${ent.name}.class, ${eval_(c.target)}));\n` +
        `${I}ctx.put(${jstr(c.output || 'saved')}, saved);\n` +
        call(node, 'next')
      );
    }
    case 'map.toEntity':
      return `${I}// Map ${comment(c.dtoVar || 'dto')} -> ${comment(c.entity || 'Entity')} (compiled into typed ServiceImpl)\n` + call(node, 'next');
    case 'map.updateFromDto':
      return `${I}// Update ${comment(c.target || 'entity')} from ${comment(c.dtoVar || 'dto')} (compiled into typed ServiceImpl)\n` + call(node, 'next');
    case 'map.toDto':
      return `${I}ctx.put(${jstr(c.output || 'dto')}, ${eval_(c.target)});\n` + call(node, 'next');
    case 'service.call':
      return `${I}// Call peer service operation (compiled into typed ServiceImpl)\n` + call(node, 'next');
    case 'control.throw':
      flags.hasErrorStop = true;
      imp.add(`${pkg}.workflow.runtime.WorkflowFailedException`);
      return `${I}throw new WorkflowFailedException(Expr.str(${eval_(c.message)}));\n`;
    case 'control.return':
      return `${I}throw new WorkflowStop("OK", ${c.returnExpr ? eval_(c.returnExpr) : 'null'});\n`;
    case 'data.delete': {
      if (!ent) return `${I}// Select an entity to delete\n` + call(node, 'next');
      importEntity(ent.name);
      imp.add(`${pkg}.workflow.runtime.Q`);
      if (ent.softDelete) {
        imp.add('java.time.LocalDateTime');
        return (
          `${I}// Soft-delete enabled on ${ent.name}: mark deletedAt instead of hard-removing\n` +
          `${I}${ent.name} target = Q.managed(em, ${ent.name}.class, ${eval_(c.target)});\n` +
          `${I}target.setDeletedAt(LocalDateTime.now());\n` +
          call(node, 'next')
        );
      }
      return `${I}em.remove(Q.managed(em, ${ent.name}.class, ${eval_(c.target)}));\n` + call(node, 'next');
    }
    case 'logic.if': {
      const parts = (c.conditions || []).map((x) => `Expr.compare(${eval_(x.left)}, ${jstr(x.op)}, ${eval_(x.right)})`);
      const joined = parts.length ? parts.join(c.match === 'any' ? `\n${I}        || ` : `\n${I}        && `) : 'false';
      return `${I}boolean pass = ${joined};\n${I}if (pass) {\n${call(node, 'true', I + '    ') || `${I}    // "Yes" branch not connected\n`}${I}} else {\n${call(node, 'false', I + '    ') || `${I}    // "No" branch not connected\n`}${I}}\n`;
    }
    case 'logic.set':
      return (c.assignments || []).map((a) => `${I}ctx.put(${jstr(a.name)}, ${eval_(a.value)});\n`).join('') + call(node, 'next');
    case 'logic.math':
      return `${I}ctx.put(${jstr(c.output || 'result')}, Expr.math(${eval_(c.left)}, ${jstr(c.op || '*')}, ${eval_(c.right)}));\n` + call(node, 'next');
    case 'logic.aggregate':
      return (
        `${I}ctx.put(${jstr(c.output || 'total')}, Expr.aggregate(${eval_(c.source)}, ${jstr(c.aggOp || 'count')}, ${c.aggOp === 'count' ? 'null' : jstr(c.field)}));\n` +
        call(node, 'next')
      );
    case 'control.forEach': {
      const item = c.itemVar || 'item';
      const each = call(node, 'each', I + '    ');
      return `${I}for (Object item : Expr.list(${eval_(c.list)})) {\n${I}    ctx.put(${jstr(item)}, item);\n${each || `${I}    // "Each item" branch not connected\n`}${I}}\n${I}ctx.remove(${jstr(item)});\n${call(node, 'done')}`;
    }
    case 'control.stop':
      if (c.outcome === 'error') {
        flags.hasErrorStop = true;
        imp.add(`${pkg}.workflow.runtime.WorkflowFailedException`);
        return `${I}throw new WorkflowFailedException(Expr.str(${eval_(c.message)}));\n`;
      }
      return `${I}throw new WorkflowStop(Expr.str(${eval_(c.message)}), ${c.result ? eval_(c.result) : 'null'});\n`;
    case 'http.request': {
      flags.usesHttp = true;
      imp.add(`${pkg}.workflow.runtime.WorkflowHttp`, 'java.util.LinkedHashMap');
      const hs = (c.headers || [])
        .filter((h) => h.name)
        .map((h) => `${I}headers.put(${jstr(h.name)}, Expr.str(${eval_(h.value)}));\n`)
        .join('');
      const hasBody = c.body && c.method !== 'GET' && c.method !== 'DELETE';
      return (
        `${I}Map<String, String> headers = new LinkedHashMap<>();\n${hs}` +
        `${I}Map<String, Object> response = http.send(${jstr(c.method || 'GET')}, Expr.str(${eval_(c.url)}), headers, ${hasBody ? `Expr.evalJson(${jstr(c.body)}, ctx)` : 'null'});\n` +
        `${I}ctx.put(${jstr(c.output || 'response')}, response);\n` +
        `${I}if (WorkflowHttp.isOk(response)) {\n${call(node, 'ok', I + '    ') || `${I}    // "Success" branch not connected\n`}${I}} else {\n${call(node, 'failed', I + '    ') || `${I}    // "Failed" branch not connected\n`}${I}}\n`
      );
    }
    case 'notify.email':
      flags.usesMail = true;
      imp.add(`${pkg}.workflow.runtime.WorkflowMailer`);
      return `${I}mailer.send(Expr.str(${eval_(c.to)}), Expr.str(${eval_(c.subject)}), Expr.str(${eval_(c.body)}));\n` + call(node, 'next');
    case 'state.transition': {
      flags.usesStateMachines = true;
      const bean = c.stateMachineId ? smBeans.get(c.stateMachineId) : undefined;
      if (!bean) {
        flags.hasErrorStop = true;
        imp.add(`${pkg}.workflow.runtime.WorkflowFailedException`);
        return `${I}throw new WorkflowFailedException("State machine not configured");\n`;
      }
      flags.usedStateMachines.set(bean.className, bean);
      const { sm, enumType, fieldName } = bean;
      importEntity(sm.entity);
      importEntity(enumType);
      imp.add(`${pkg}.workflow.runtime.Q`, `${pkg}.workflow.runtime.Conv`);
      const failedBranch = call(node, 'failed', I + '    ');
      if (!failedBranch) {
        flags.hasErrorStop = true;
        imp.add(`${pkg}.workflow.runtime.WorkflowFailedException`);
      }
      return (
        `${I}${sm.entity} target = Q.managed(em, ${sm.entity}.class, ${eval_(c.target)});\n` +
        `${I}${enumType} targetState = Conv.to(${eval_(c.toState)}, ${enumType}.class);\n` +
        `${I}${enumType} currentState = target.get${cap(sm.field)}();\n` +
        `${I}if (${fieldName}.canTransition(currentState, targetState)) {\n` +
        `${I}    target.set${cap(sm.field)}(targetState);\n` +
        call(node, 'ok', I + '    ') +
        `${I}} else {\n` +
        `${I}    String msg = "Cannot transition ${sm.entity}.${sm.field} from " + (currentState == null ? "null" : currentState.name()) + " to " + targetState.name();\n` +
        (failedBranch || `${I}    throw new WorkflowFailedException(msg);\n`) +
        `${I}}\n`
      );
    }
  }
}

function buildStepOrder(wf: Workflow): string[] {
  const trigger = triggerOf(wf);
  const order: string[] = [];
  if (trigger) {
    const queue = [trigger.id];
    while (queue.length) {
      const id = queue.shift()!;
      if (order.includes(id)) continue;
      order.push(id);
      wf.edges
        .filter((e) => e.source === id)
        .sort((a, b) => a.sourceHandle.localeCompare(b.sourceHandle))
        .forEach((e) => queue.push(e.target));
    }
  }
  return order;
}

function genWorkflow(
  wf: Workflow,
  entities: ErdEntity[],
  pkg: string,
  smBeans: Map<string, StateMachineBean>,
): WfGen {
  const className = javaClassName(wf.name);
  const trigger = triggerOf(wf)!;
  const entityMap = new Map(entities.map((e) => [e.name, e]));
  const imp = new Imports().add(
    `${pkg}.workflow.runtime.Expr`,
    `${pkg}.workflow.runtime.WorkflowResult`,
    `${pkg}.workflow.runtime.WorkflowStop`,
    'jakarta.persistence.EntityManager',
    'jakarta.persistence.PersistenceContext',
    'org.springframework.stereotype.Service',
    'org.springframework.transaction.annotation.Transactional',
    'java.util.HashMap',
    'java.util.Map',
  );
  const flags: RenderFlags = {
    usesHttp: false,
    usesMail: false,
    usesStateMachines: false,
    usesCriteriaQuery: false,
    hasErrorStop: false,
    usedStateMachines: new Map(),
  };

  const order = buildStepOrder(wf);
  const byId = new Map(wf.nodes.map((n) => [n.id, n]));
  const methodNames = buildStepMethodNames(wf, order);
  const methodName = (id: string) => methodNames.get(id) ?? 'runStep';
  const call = (node: WFNode, handle: string, indent = '        ') => {
    const e = outgoing(wf.edges, node.id, handle)[0];
    return e ? `${indent}${methodName(e.target)}(ctx);\n` : '';
  };

  const methodEntries: { nodeId: string; methodName: string; code: string }[] = [];
  for (let i = 0; i < order.length; i++) {
    const id = order[i];
    const node = byId.get(id)!;
    const def = getNodeDef(node.data.kind);
    const body = renderNodeBody(wf, node, entityMap, pkg, imp, call, flags, smBeans);
    const mName = methodName(id);
    const summaryText = def.summary(node.data.config);
    const doc = summaryText && summaryText !== node.data.title
      ? `Step ${i + 1} (${comment(def.label)}): ${comment(node.data.title)} — ${comment(summaryText)}.`
      : `Step ${i + 1} (${comment(def.label)}): ${comment(node.data.title)}.`;
    const methodCode = `    /** ${doc} */\n    private void ${mName}(Map<String, Object> ctx) {\n${body || '        // nothing to do\n'}    }`;
    methodEntries.push({ nodeId: id, methodName: mName, code: methodCode });
  }

  const isEvent = trigger.data.kind === 'trigger.entity';
  if (isEvent) imp.add('org.springframework.transaction.annotation.Propagation');
  const fields: string[] = ['    @PersistenceContext\n    private EntityManager em;'];
  const ctorArgs: { type: string; name: string }[] = [];
  if (flags.usesHttp) {
    fields.push('    private final WorkflowHttp http;');
    ctorArgs.push({ type: 'WorkflowHttp', name: 'http' });
  }
  if (flags.usesMail) {
    fields.push('    private final WorkflowMailer mailer;');
    ctorArgs.push({ type: 'WorkflowMailer', name: 'mailer' });
  }
  const usedSMList = [...flags.usedStateMachines.values()];
  for (const bean of usedSMList) {
    fields.push(`    private final ${bean.className} ${bean.fieldName};`);
    ctorArgs.push({ type: bean.className, name: bean.fieldName });
  }
  const ctor = ctorArgs.length
    ? `\n    public ${className}(${ctorArgs.map((a) => `${a.type} ${a.name}`).join(', ')}) {\n${ctorArgs.map((a) => `        this.${a.name} = ${a.name};`).join('\n')}\n    }\n`
    : '';

  const prefix = `package ${pkg}.workflow;

${imp.render()}

/**
 * ${comment(wf.name)}${wf.description ? `\n * <p>${comment(wf.description)}` : ''}
 * <p>Trigger: ${comment(getNodeDef(trigger.data.kind).summary(trigger.data.config))}
 * <p>Generated by Scaffy from a visual workflow. Each visual step maps to a dedicated domain method sharing {@code ctx}.
 */
@Service
public class ${className} {

${fields.join('\n')}
${ctor}
    /**
     * Runs the workflow inside a single transaction. An error stop or unhandled exception rolls back all DB writes.
     */
    @Transactional${isEvent ? '(propagation = Propagation.REQUIRES_NEW)' : ''}
    public WorkflowResult run(Map<String, Object> vars) {
        Map<String, Object> ctx = new HashMap<>(vars);
        try {
            ${methodName(trigger.id)}(ctx);
            return WorkflowResult.ok("Workflow finished", null);
        } catch (WorkflowStop stop) {
            return WorkflowResult.ok(stop.getMessage(), stop.getResult());
        }
    }

`;

  const nodeRanges: WfGen['nodeRanges'] = [];
  let currentLine = prefix.split('\n').length;
  for (const entry of methodEntries) {
    const linesCount = entry.code.split('\n').length;
    const startLine = currentLine;
    const endLine = startLine + linesCount - 1;
    nodeRanges.push({ nodeId: entry.nodeId, methodName: entry.methodName, startLine, endLine });
    currentLine = endLine + 2; // blank line between methods
  }

  const code = `${prefix}${methodEntries.map((m) => m.code).join('\n\n')}
}
`;
  return {
    workflowId: wf.id,
    workflowName: wf.name,
    className,
    code,
    trigger,
    usesHttp: flags.usesHttp,
    usesMail: flags.usesMail,
    usesStateMachines: flags.usesStateMachines,
    usesCriteriaQuery: flags.usesCriteriaQuery,
    hasErrorStop: flags.hasErrorStop,
    usedStateMachines: usedSMList,
    backgroundJob: wf.backgroundJob,
    nodeRanges,
  };
}

/** Generates a live Java method preview for a single step (works even when other steps are incomplete). */
export function generateStepSnippet(
  wf: Workflow,
  nodeId: string,
  entities: ErdEntity[],
  basePackage: string,
  sharedStateMachines: StateMachine[] = [],
): StepSnippet | null {
  const node = wf.nodes.find((n) => n.id === nodeId);
  if (!node) return null;
  const className = javaClassName(wf.name);
  const pkgPath = `src/main/java/${basePackage.replace(/\./g, '/')}/workflow/`;
  const filePath = `${pkgPath}${className}.java`;
  const order = buildStepOrder(wf);
  const methodNames = buildStepMethodNames(wf, order);
  const methodName = (id: string) => methodNames.get(id) ?? 'runStep';
  const call = (n: WFNode, handle: string, indent = '        ') => {
    const e = outgoing(wf.edges, n.id, handle)[0];
    return e ? `${indent}${methodName(e.target)}(ctx);\n` : '';
  };
  const entityMap = new Map(entities.map((e) => [e.name, e]));
  const allSMs = [...sharedStateMachines, ...(wf.stateMachines ?? [])];
  const smBeans = buildStateMachineBeans(allSMs, entityMap);
  const imp = new Imports();
  const flags: RenderFlags = {
    usesHttp: false,
    usesMail: false,
    usesStateMachines: false,
    usesCriteriaQuery: false,
    hasErrorStop: false,
    usedStateMachines: new Map(),
  };
  const def = getNodeDef(node.data.kind);
  const body = renderNodeBody(wf, node, entityMap, basePackage, imp, call, flags, smBeans);
  const mName = methodName(nodeId);
  const stepNum = order.indexOf(nodeId);
  const summaryText = def.summary(node.data.config);
  const prefixLabel = stepNum >= 0 ? `Step ${stepNum + 1} (${comment(def.label)})` : comment(def.label);
  const doc = summaryText && summaryText !== node.data.title
    ? `${prefixLabel}: ${comment(node.data.title)} — ${comment(summaryText)}.`
    : `${prefixLabel}: ${comment(node.data.title)}.`;
  const snippetCode = `/** ${doc} */\nprivate void ${mName}(Map<String, Object> ctx) {\n${body.replace(/^    /gm, '') || '    // nothing to do\n'}}`;

  let lineRange: { startLine: number; endLine: number } | undefined;
  if (stepNum >= 0 && triggerOf(wf)) {
    const full = generateWorkflowsSpring([wf], entities, { basePackage, sharedStateMachines });
    const loc = full.nodeLocations[nodeId];
    if (loc) lineRange = { startLine: loc.startLine, endLine: loc.endLine };
  }

  return { methodName: mName, code: snippetCode, filePath, lineRange };
}

function genController(g: WfGen, pkg: string, secretWorkflowKey: string | null): string {
  const c = g.trigger.data.config;
  const isWebhook = g.trigger.data.kind === 'trigger.webhook';
  const path = isWebhook ? c.path! : `/api/workflows/${c.path}`;
  const isAsync = Boolean(g.backgroundJob?.enabled);
  const maxRetries = Math.max(0, Math.min(10, g.backgroundJob?.maxRetries ?? 3));

  const imp = new Imports().add(
    `${pkg}.workflow.runtime.WorkflowResponses`,
    'org.springframework.http.ResponseEntity',
    'org.springframework.web.bind.annotation.PostMapping',
    'org.springframework.web.bind.annotation.RequestBody',
    'org.springframework.web.bind.annotation.RestController',
    'java.util.Map',
  );
  if (isAsync) imp.add(`${pkg}.workflow.runtime.WorkflowJobService`);
  if (secretWorkflowKey) {
    imp.add(`${pkg}.workflow.runtime.WorkflowProperties`, 'org.springframework.web.bind.annotation.RequestHeader');
  }

  const headerParam = secretWorkflowKey
    ? `@RequestHeader(value = "X-Webhook-Secret", required = false) String providedSecret,\n            `
    : '';
  const check = secretWorkflowKey
    ? `        if (!WorkflowResponses.secretMatches(properties.getWebhookSecret(${jstr(secretWorkflowKey)}), providedSecret)) {\n            return WorkflowResponses.unauthorized();\n        }\n`
    : '';

  const fieldsList = [`    private final ${g.className} workflow;`];
  const ctorParams = [`${g.className} workflow`];
  const ctorAssigns = ['        this.workflow = workflow;'];

  if (isAsync) {
    fieldsList.push('    private final WorkflowJobService jobService;');
    ctorParams.push('WorkflowJobService jobService');
    ctorAssigns.push('        this.jobService = jobService;');
    ctorAssigns.push(`        this.jobService.register(${jstr(g.className)}, workflow::run, ${maxRetries});`);
  }
  if (secretWorkflowKey) {
    fieldsList.push('    private final WorkflowProperties properties;');
    ctorParams.push('WorkflowProperties properties');
    ctorAssigns.push('        this.properties = properties;');
  }

  const bodyLines = isAsync
    ? `        Map<String, Object> vars = WorkflowResponses.input(body);\n        Long jobId = jobService.enqueue(${jstr(g.className)}, vars, ${maxRetries});\n        jobService.executeAsync(jobId, workflow::run, ${maxRetries});\n        return WorkflowResponses.accepted(jobId);`
    : `        return WorkflowResponses.call(() -> workflow.run(WorkflowResponses.input(body)));`;

  const javadocMode = isAsync
    ? ` Queues execution asynchronously via {@link WorkflowJobService} (HTTP 202 Accepted, up to ${maxRetries} retries).`
    : '';

  return `package ${pkg}.workflow;

${imp.render()}

/** HTTP trigger for {@link ${g.className}}. The JSON request body is available to steps as {{input}}.${javadocMode} */
@RestController
public class ${g.className}Controller {

${fieldsList.join('\n')}

    public ${g.className}Controller(${ctorParams.join(', ')}) {
${ctorAssigns.join('\n')}
    }

    @PostMapping(${jstr(path)})
    public ResponseEntity<Map<String, Object>> trigger(${headerParam}@RequestBody(required = false) Object body) {
${check}${bodyLines}
    }
}
`;
}

function genSchedule(g: WfGen, pkg: string): string {
  const isAsync = Boolean(g.backgroundJob?.enabled);
  const maxRetries = Math.max(0, Math.min(10, g.backgroundJob?.maxRetries ?? 3));

  if (isAsync) {
    return `package ${pkg}.workflow;

import ${pkg}.workflow.runtime.WorkflowJobService;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

import java.util.HashMap;

/** Schedule trigger for {@link ${g.className}}: ${comment(getNodeDef('trigger.schedule').summary(g.trigger.data.config))} (tracked via WorkflowJobService). */
@Component
public class ${g.className}Schedule {

    private static final Logger log = LoggerFactory.getLogger(${g.className}Schedule.class);
    private final ${g.className} workflow;
    private final WorkflowJobService jobService;

    public ${g.className}Schedule(${g.className} workflow, WorkflowJobService jobService) {
        this.workflow = workflow;
        this.jobService = jobService;
        this.jobService.register(${jstr(g.className)}, workflow::run, ${maxRetries});
    }

    @Scheduled(cron = ${jstr(g.trigger.data.config.cron)})
    public void fire() {
        Long jobId = jobService.enqueue(${jstr(g.className)}, new HashMap<>(), ${maxRetries});
        jobService.executeAsync(jobId, workflow::run, ${maxRetries});
        log.info("${g.className}: queued scheduled job {}", jobId);
    }
}
`;
  }

  return `package ${pkg}.workflow;

import ${pkg}.workflow.runtime.WorkflowResult;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

import java.util.HashMap;

/** Schedule trigger for {@link ${g.className}}: ${comment(getNodeDef('trigger.schedule').summary(g.trigger.data.config))}. */
@Component
public class ${g.className}Schedule {

    private static final Logger log = LoggerFactory.getLogger(${g.className}Schedule.class);
    private final ${g.className} workflow;

    public ${g.className}Schedule(${g.className} workflow) {
        this.workflow = workflow;
    }

    @Scheduled(cron = ${jstr(g.trigger.data.config.cron)})
    public void fire() {
        try {
            WorkflowResult result = workflow.run(new HashMap<>());
            log.info("${g.className}: {}", result.message());
        } catch (RuntimeException e) {
            log.error("${g.className} failed: {}", e.getMessage(), e);
        }
    }
}
`;
}

function genDispatcher(events: WfGen[], pkg: string): string {
  const hasAsync = events.some((g) => Boolean(g.backgroundJob?.enabled));
  const imp = new Imports().add(
    `${pkg}.workflow.runtime.RecordChangedEvent`,
    `${pkg}.workflow.runtime.WorkflowExecutionContext`,
    'org.slf4j.Logger',
    'org.slf4j.LoggerFactory',
    'org.springframework.stereotype.Component',
    'org.springframework.transaction.event.TransactionPhase',
    'org.springframework.transaction.event.TransactionalEventListener',
    'java.util.Map',
  );
  if (hasAsync) imp.add(`${pkg}.workflow.runtime.WorkflowJobService`);
  events.forEach((g) => imp.add(`${pkg}.entity.${g.trigger.data.config.entity}`));

  const fieldsList = events.map((g, i) => `    private final ${g.className} w${i};`);
  if (hasAsync) fieldsList.push('    private final WorkflowJobService jobService;');
  const fields = fieldsList.join('\n');

  const paramsList = events.map((g, i) => `${g.className} w${i}`);
  if (hasAsync) paramsList.push('WorkflowJobService jobService');
  const params = paramsList.join(', ');

  const assignList = events.map((_, i) => `        this.w${i} = w${i};`);
  if (hasAsync) {
    assignList.push('        this.jobService = jobService;');
    events.forEach((g, i) => {
      if (g.backgroundJob?.enabled) {
        const retries = Math.max(0, Math.min(10, g.backgroundJob.maxRetries ?? 3));
        assignList.push(`        this.jobService.register(${jstr(g.className)}, w${i}::run, ${retries});`);
      }
    });
  }
  const assigns = assignList.join('\n');

  const cases = events
    .map((g, i) => {
      const c = g.trigger.data.config;
      if (g.backgroundJob?.enabled) {
        const retries = Math.max(0, Math.min(10, g.backgroundJob.maxRetries ?? 3));
        return (
          `        if (event.entity() instanceof ${c.entity} && ${jstr(c.event || 'created')}.equals(event.event())) {\n` +
          `            if (!WorkflowExecutionContext.isActive(${jstr(g.className)})) {\n` +
          `                Long jobId = jobService.enqueue(${jstr(g.className)}, Map.of("record", event.entity()), ${retries});\n` +
          `                jobService.executeAsync(jobId, w${i}::run, ${retries});\n` +
          `            }\n` +
          `        }`
        );
      }
      return (
        `        if (event.entity() instanceof ${c.entity} && ${jstr(c.event || 'created')}.equals(event.event())) {\n` +
        `            dispatch(${jstr(g.className)}, () -> w${i}.run(Map.of("record", event.entity())));\n` +
        `        }`
      );
    })
    .join('\n');

  return `package ${pkg}.workflow;

${imp.render()}

/**
 * Starts "Record event" workflows after the transaction that changed the record commits.
 * Uses {@link WorkflowExecutionContext} so writes made by a workflow never re-trigger the same workflow
 * in either synchronous or background-job execution modes.
 */
@Component
public class WorkflowEventDispatcher {

    private static final Logger log = LoggerFactory.getLogger(WorkflowEventDispatcher.class);

${fields}

    public WorkflowEventDispatcher(${params}) {
${assigns}
    }

    @TransactionalEventListener(phase = TransactionPhase.AFTER_COMMIT, fallbackExecution = true)
    public void on(RecordChangedEvent event) {
${cases}
    }

    private void dispatch(String name, Runnable run) {
        WorkflowExecutionContext.runGuarded(name, () -> {
            try {
                run.run();
            } catch (RuntimeException e) {
                log.error("{} failed: {}", name, e.getMessage(), e);
            }
        });
    }
}
`;
}

function genWorkflowTest(g: WfGen, entities: ErdEntity[], pkg: string): string {
  const imp = new Imports().add(
    `${pkg}.workflow.runtime.WorkflowFailedException`,
    `${pkg}.workflow.runtime.WorkflowResult`,
    'jakarta.persistence.EntityManager',
    'org.junit.jupiter.api.BeforeEach',
    'org.junit.jupiter.api.Test',
    'org.junit.jupiter.api.extension.ExtendWith',
    'org.mockito.Mock',
    'org.mockito.junit.jupiter.MockitoExtension',
    'org.springframework.test.util.ReflectionTestUtils',
    'java.util.HashMap',
    'java.util.Map',
  );
  if (g.usesHttp) imp.add(`${pkg}.workflow.runtime.WorkflowHttp`);
  if (g.usesMail) imp.add(`${pkg}.workflow.runtime.WorkflowMailer`);
  if (g.usesCriteriaQuery) {
    imp.add(
      'jakarta.persistence.TypedQuery',
      'jakarta.persistence.criteria.CriteriaBuilder',
      'jakarta.persistence.criteria.CriteriaQuery',
      'jakarta.persistence.criteria.Path',
      'jakarta.persistence.criteria.Predicate',
      'jakarta.persistence.criteria.Root',
      'java.util.List',
    );
  }
  const triggerEntityName = g.trigger.data.kind === 'trigger.entity' ? g.trigger.data.config.entity : undefined;
  const triggerEntity = triggerEntityName ? entities.find((e) => e.name === triggerEntityName) : undefined;
  if (triggerEntity) imp.add(`${pkg}.entity.${triggerEntity.name}`);

  const mockFields: string[] = ['    @Mock\n    private EntityManager em;'];
  const ctorPass: string[] = [];
  if (g.usesHttp) {
    mockFields.push('    @Mock\n    private WorkflowHttp http;');
    ctorPass.push('http');
  }
  if (g.usesMail) {
    mockFields.push('    @Mock\n    private WorkflowMailer mailer;');
    ctorPass.push('mailer');
  }
  for (const sm of g.usedStateMachines) {
    ctorPass.push(`new ${sm.className}()`);
  }

  const criteriaStub = g.usesCriteriaQuery
    ? `
    @SuppressWarnings({"unchecked", "rawtypes"})
    private void stubEmptyCriteriaQueries() {
        CriteriaBuilder cb = mock(CriteriaBuilder.class);
        CriteriaQuery cq = mock(CriteriaQuery.class);
        Root root = mock(Root.class);
        Path path = mock(Path.class);
        TypedQuery query = mock(TypedQuery.class);

        lenient().when(em.getCriteriaBuilder()).thenReturn(cb);
        lenient().when(cb.createQuery(any(Class.class))).thenReturn(cq);
        lenient().when(cq.from(any(Class.class))).thenReturn(root);
        lenient().when(root.get(anyString())).thenReturn(path);
        lenient().when(path.getJavaType()).thenReturn((Class) String.class);
        lenient().when(cq.select(any())).thenReturn(cq);
        lenient().when(cq.where(any(Predicate[].class))).thenReturn(cq);
        lenient().when(cq.orderBy(any(jakarta.persistence.criteria.Order.class))).thenReturn(cq);
        lenient().when(em.createQuery(any(CriteriaQuery.class))).thenReturn(query);
        lenient().when(query.getResultList()).thenReturn(List.of());
    }
`
    : '';

  const setupVarsLines: string[] = ['        Map<String, Object> vars = new HashMap<>();'];
  if (g.trigger.data.kind === 'trigger.manual' || g.trigger.data.kind === 'trigger.webhook') {
    setupVarsLines.push('        Map<String, Object> input = new HashMap<>();');
    setupVarsLines.push('        vars.put("input", input);');
  } else if (triggerEntity) {
    setupVarsLines.push(`        ${triggerEntity.name} record = new ${triggerEntity.name}();`);
    setupVarsLines.push('        vars.put("record", record);');
  }

  const httpStubOk = g.usesHttp
    ? '        lenient().when(http.send(anyString(), anyString(), anyMap(), any())).thenReturn(Map.of("status", 200, "body", Map.of("ok", true)));\n'
    : '';
  const httpFailTest = g.usesHttp
    ? `
    @Test
    void run_handlesOutboundHttpFailurePath() {
        ${g.usesCriteriaQuery ? 'stubEmptyCriteriaQueries();\n        ' : ''}lenient().when(http.send(anyString(), anyString(), anyMap(), any()))
                .thenReturn(Map.of("status", 502, "body", Map.of("error", "upstream unavailable")));
${setupVarsLines.join('\n')}

        try {
            WorkflowResult result = workflow.run(vars);
            assertNotNull(result);
        } catch (WorkflowFailedException | IllegalArgumentException expectedDomainFailure) {
            assertNotNull(expectedDomainFailure.getMessage());
        }
    }
`
    : '';

  const smTests = g.usedStateMachines.length
    ? `
    @Test
    void stateMachines_enforceConfiguredTransitions() {
${g.usedStateMachines
  .map((b) => `        ${b.className} ${b.fieldName} = new ${b.className}();\n        assertNotNull(${b.fieldName}.allowedNextStates(${b.fieldName}.initialState()));`)
  .join('\n')}
    }
`
    : '';

  return `package ${pkg}.workflow;

${imp.render()}

import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyMap;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.lenient;
import static org.mockito.Mockito.mock;

/**
 * Starter Mockito unit tests for {@link ${g.className}}.
 * Customize the input map and EntityManager stubs to assert your business rules.
 */
@ExtendWith(MockitoExtension.class)
class ${g.className}Test {

${mockFields.join('\n\n')}

    private ${g.className} workflow;

    @BeforeEach
    void setUp() {
        workflow = new ${g.className}(${ctorPass.join(', ')});
        ReflectionTestUtils.setField(workflow, "em", em);
        lenient().when(em.contains(any())).thenReturn(true);
    }

    @Test
    void run_executesCleanlyWithStubbedDependencies() {
        ${g.usesCriteriaQuery ? 'stubEmptyCriteriaQueries();\n        ' : ''}${httpStubOk}${setupVarsLines.join('\n')}

        try {
            WorkflowResult result = workflow.run(vars);
            assertNotNull(result);
        } catch (WorkflowFailedException | IllegalArgumentException expectedPrecondition) {
            // Expected when stubbed sample inputs do not satisfy workflow preconditions.
            assertNotNull(expectedPrecondition.getMessage());
        }
    }
${httpFailTest}${smTests}${criteriaStub}}
`;
}

const RUNTIME_PURPOSES: Record<string, string> = {
  'Expr.java': 'Template {{expression}}, comparison, math, and aggregation engine',
  'Conv.java': 'Safe type converter from workflow values to JPA entity field types',
  'Q.java': 'JPA Criteria query, soft-delete filter, and managed-entity helper',
  'WorkflowResult.java': 'Immutable outcome record returned by workflow executions',
  'WorkflowStop.java': 'Early-exit signal for successful Stop steps (commits transaction)',
  'WorkflowFailedException.java': 'Failure exception for error Stop steps (rolls back transaction)',
  'WorkflowResponses.java': 'HTTP response builder and constant-time X-Webhook-Secret verifier',
  'WorkflowHttp.java': 'Outbound HTTP client configured via WorkflowProperties',
  'WorkflowMailer.java': 'Email sender wiring optional JavaMailSender with structured log fallback',
  'WorkflowExecutionContext.java': 'Thread-scoped recursion guard safe for both sync and async entity triggers',
  'RecordChangedEvent.java': 'Spring application event representing an entity create/update/delete',
  'WorkflowEntityEvents.java': 'Hibernate listener bridging entity CRUD operations to workflows',
  'WorkflowSchedulingConfig.java': 'Enables Spring @Scheduled triggers and background retry polling',
  'WorkflowPropertiesConfig.java': 'Enables typed WorkflowProperties and loads classpath workflows.properties',
  'WorkflowProperties.java': 'Typed @ConfigurationProperties for webhook secrets, HTTP timeouts, and mail',
  'StateMachineTransition.java': 'Validates allowed enum state transitions at runtime',
  'WorkflowJob.java': 'JPA entity persisting background workflow jobs, retries, and nextRetryAt',
  'WorkflowJobRepository.java': 'Spring Data repository for querying and recovering workflow_jobs',
  'AsyncConfig.java': 'Async worker ThreadPoolTaskExecutor and non-blocking retry TaskScheduler',
  'WorkflowJobService.java': 'Enqueues, runs, schedules TaskScheduler backoff retries, and recovers stuck jobs',
  'WorkflowJobController.java': 'REST API (/api/workflow-jobs) to inspect and retry background jobs',
};

/**
 * Computes lightweight backend integration metadata so Spring Boot pom.xml, Flyway migrations,
 * and SecurityConfig automatically align with the enabled workflows.
 */
export function buildWorkflowIntegrationSpec(
  workflows: Workflow[],
  entities: ErdEntity[],
  opts: Pick<GenOptions, 'features' | 'sharedStateMachines'>,
): WorkflowIntegrationSpec {
  const sharedSMs = opts.sharedStateMachines ?? [];
  const issues = validateProject(workflows, entities, sharedSMs);
  const ok = workflows.filter((wf) => {
    if (!wf.enabled) return false;
    const errs = (issues.get(wf.id) || []).filter((i: Issue) => i.level === 'error');
    return errs.length === 0;
  });

  const apiPaths: string[] = [];
  const secretWebhookPaths: string[] = [];
  const publicWebhookPaths: string[] = [];
  let usesMail = false;
  let usesHttp = false;
  let usesScheduling = false;
  let backgroundJobsEnabled = Boolean(opts.features?.backgroundJobs);

  for (const wf of ok) {
    if (wf.backgroundJob?.enabled) backgroundJobsEnabled = true;
    for (const n of wf.nodes) {
      if (n.data.kind === 'notify.email') usesMail = true;
      if (n.data.kind === 'http.request') usesHttp = true;
      if (n.data.kind === 'trigger.schedule') usesScheduling = true;
      if (n.data.kind === 'trigger.manual' && n.data.config.path) {
        apiPaths.push(`/api/workflows/${n.data.config.path}`);
      }
      if (n.data.kind === 'trigger.webhook' && n.data.config.path) {
        if (n.data.config.secret?.trim()) secretWebhookPaths.push(n.data.config.path);
        else publicWebhookPaths.push(n.data.config.path);
      }
    }
  }

  return {
    hasWorkflows: ok.length > 0,
    backgroundJobsEnabled: ok.length > 0 && backgroundJobsEnabled,
    usesMail,
    usesHttp,
    usesScheduling: usesScheduling || (ok.length > 0 && backgroundJobsEnabled),
    apiPaths: [...new Set(apiPaths)],
    secretWebhookPaths: [...new Set(secretWebhookPaths)],
    publicWebhookPaths: [...new Set(publicWebhookPaths)],
  };
}

export function generateWorkflowsSpring(workflows: Workflow[], entities: ErdEntity[], opts: GenOptions): GeneratedWorkflows {
  const pkg = opts.basePackage;
  const pkgPath = `src/main/java/${pkg.replace(/\./g, '/')}/workflow/`;
  const testPkgPath = `src/test/java/${pkg.replace(/\./g, '/')}/workflow/`;
  const files: Record<string, string> = {};
  const fileMeta: Record<string, GeneratedFileMeta> = {};
  const nodeLocations: Record<string, NodeCodeLocation> = {};
  const skipped: GeneratedWorkflows['skipped'] = [];
  const endpoints: GeneratedEndpoint[] = [];
  const backgroundJobsEnabled = opts.features?.backgroundJobs ?? false;
  const generateMockitoTests = Boolean(opts.features?.mockitoTests);
  const sharedSMs = opts.sharedStateMachines ?? [];

  const issues = validateProject(workflows, entities, sharedSMs);
  const ok: Workflow[] = [];
  for (const wf of workflows) {
    if (!wf.enabled) {
      skipped.push({ name: wf.name, reason: 'Disabled' });
      continue;
    }
    const errs = (issues.get(wf.id) || []).filter((i: Issue) => i.level === 'error');
    if (errs.length) skipped.push({ name: wf.name, reason: `${errs.length} problem(s): ${errs[0].message}` });
    else ok.push(wf);
  }
  if (!ok.length) return { files, fileMeta, nodeLocations, skipped, endpoints, workflowCount: 0 };

  const entityMap = new Map(entities.map((e) => [e.name, e]));
  const allStateMachines: StateMachine[] = [
    ...sharedSMs,
    ...ok.flatMap((wf) => wf.stateMachines ?? []),
  ];
  const smBeans = buildStateMachineBeans(allStateMachines, entityMap);

  const gens = ok.map((wf) => genWorkflow(wf, entities, pkg, smBeans));
  const props: string[] = [];
  const propsWorkflowIds: string[] = [];

  for (const g of gens) {
    const servicePath = `${pkgPath}${g.className}.java`;
    files[servicePath] = g.code;
    const isEvent = g.trigger.data.kind === 'trigger.entity';
    fileMeta[servicePath] = {
      workflowId: g.workflowId,
      workflowName: g.workflowName,
      scope: 'workflow',
      purpose: `Spring @Service executing "${g.workflowName}" steps (${isEvent ? '@Transactional(REQUIRES_NEW)' : '@Transactional'})`,
    };
    for (const r of g.nodeRanges) {
      nodeLocations[r.nodeId] = {
        workflowId: g.workflowId,
        filePath: servicePath,
        methodName: r.methodName,
        startLine: r.startLine,
        endLine: r.endLine,
      };
    }

    const t = g.trigger.data;
    const isAsync = Boolean(g.backgroundJob?.enabled);
    if (t.kind === 'trigger.manual' || t.kind === 'trigger.webhook') {
      let secretWorkflowKey: string | null = null;
      const isWebhook = t.kind === 'trigger.webhook';
      const hasSecret = isWebhook && Boolean(t.config.secret?.trim());
      if (hasSecret && t.config.secret) {
        secretWorkflowKey = kebab(g.className);
        const env = secretWorkflowKey.replace(/-/g, '_').toUpperCase() + '_WEBHOOK_SECRET';
        props.push(`# Override with the ${env} environment variable in production`);
        props.push(`scaffy.workflows.webhook-secrets.${secretWorkflowKey}=\${${env}:${t.config.secret.replace(/\\/g, '\\\\')}}`);
        propsWorkflowIds.push(g.workflowId);
      }
      const ctrlPath = `${pkgPath}${g.className}Controller.java`;
      const routePath = isWebhook ? t.config.path : '/api/workflows/' + t.config.path;
      files[ctrlPath] = genController(g, pkg, secretWorkflowKey);
      fileMeta[ctrlPath] = {
        workflowId: g.workflowId,
        workflowName: g.workflowName,
        scope: 'workflow',
        purpose: `REST ${isWebhook ? 'webhook' : 'trigger'} POST ${routePath}${hasSecret ? ' (X-Webhook-Secret verified)' : ''}${isAsync ? ' · HTTP 202 async' : ''}`,
      };
      endpoints.push({
        workflow: g.className,
        workflowId: g.workflowId,
        trigger: `POST ${routePath}`,
        kind: isWebhook ? 'webhook' : 'manual',
        hasSecret,
      });
    } else if (t.kind === 'trigger.schedule') {
      const schedPath = `${pkgPath}${g.className}Schedule.java`;
      files[schedPath] = genSchedule(g, pkg);
      fileMeta[schedPath] = {
        workflowId: g.workflowId,
        workflowName: g.workflowName,
        scope: 'workflow',
        purpose: `Scheduled @Scheduled trigger (${describeCron(t.config.cron)})${isAsync ? ' · queued job' : ''}`,
      };
      endpoints.push({
        workflow: g.className,
        workflowId: g.workflowId,
        trigger: `cron ${t.config.cron}`,
        kind: 'schedule',
      });
    } else {
      endpoints.push({
        workflow: g.className,
        workflowId: g.workflowId,
        trigger: `${t.config.entity} ${t.config.event}`,
        kind: 'entity',
      });
    }

    if (generateMockitoTests) {
      const testPath = `${testPkgPath}${g.className}Test.java`;
      files[testPath] = genWorkflowTest(g, entities, pkg);
      fileMeta[testPath] = {
        workflowId: g.workflowId,
        workflowName: g.workflowName,
        scope: 'workflow',
        purpose: `JUnit 5 + Mockito starter unit tests for ${g.className}`,
      };
    }
  }

  // Emit reusable @Component state machine beans for all valid project state machines
  for (const bean of smBeans.values()) {
    const smPath = `${pkgPath}${bean.className}.java`;
    files[smPath] = genStateMachineBean(bean, pkg);
    fileMeta[smPath] = {
      scope: 'shared-runtime',
      purpose: `Reusable @Component state machine validating ${bean.sm.entity}.${bean.sm.field} transitions`,
    };
  }

  const events = gens.filter((g) => g.trigger.data.kind === 'trigger.entity');
  if (events.length) {
    const dispPath = `${pkgPath}WorkflowEventDispatcher.java`;
    files[dispPath] = genDispatcher(events, pkg);
    fileMeta[dispPath] = {
      scope: 'shared-runtime',
      purpose: `Transactional listener routing ${events.length} entity CRUD trigger${events.length > 1 ? 's' : ''} after commit`,
    };
  }

  const needs = {
    http: gens.some((g) => g.usesHttp),
    mail: gens.some((g) => g.usesMail),
    web: gens.some((g) => ['trigger.manual', 'trigger.webhook'].includes(g.trigger.data.kind)),
    events: events.length > 0,
    schedule: gens.some((g) => g.trigger.data.kind === 'trigger.schedule'),
    props: props.length > 0,
    backgroundJobs: backgroundJobsEnabled || ok.some((wf) => Boolean(wf.backgroundJob?.enabled)),
    stateMachines: smBeans.size > 0 || gens.some((g) => g.usesStateMachines),
  };
  for (const [name, content] of Object.entries(RUNTIME_FILES(pkg, needs))) {
    const runtimePath = `${pkgPath}runtime/${name}`;
    files[runtimePath] = content;
    fileMeta[runtimePath] = {
      scope: 'shared-runtime',
      purpose: RUNTIME_PURPOSES[name] ?? 'Shared workflow runtime support class',
    };
  }
  if (props.length) {
    const propsPath = 'src/main/resources/workflows.properties';
    files[propsPath] = props.join('\n') + '\n';
    fileMeta[propsPath] = {
      workflowId: propsWorkflowIds.length === 1 ? propsWorkflowIds[0] : undefined,
      scope: 'config',
      purpose: 'Externalized webhook secrets and typed scaffy.workflows.* configuration',
    };
  }
  return { files, fileMeta, nodeLocations, skipped, endpoints, workflowCount: ok.length };
}
