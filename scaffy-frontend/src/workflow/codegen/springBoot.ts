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

const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** Java string literal. JSON escaping is valid Java and never emits \u000a / \u000d. */
export const jstr = (s: string | undefined | null) => JSON.stringify(s ?? '');
const comment = (s: string) => s.replace(/\*\//g, '* /').replace(/\\u/g, '\\ u').replace(/[\r\n]+/g, ' ');
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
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

interface WfGen {
  workflowId: string;
  workflowName: string;
  className: string;
  code: string;
  trigger: WFNode;
  usesHttp: boolean;
  usesMail: boolean;
  usesStateMachines: boolean;
  backgroundJob?: Workflow['backgroundJob'];
  nodeRanges: { nodeId: string; methodName: string; startLine: number; endLine: number }[];
}

function renderNodeBody(
  wf: Workflow,
  node: WFNode,
  entityMap: Map<string, ErdEntity>,
  pkg: string,
  imp: Imports,
  call: (node: WFNode, handle: string, indent?: string) => string,
  flags: { usesHttp: boolean; usesMail: boolean; usesStateMachines: boolean },
  allStateMachines: StateMachine[] = [],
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
        body = `${I}${E} found = Q.byId(em, ${E}.class, ${idType}.class, ${eval_(c.id)});\n`;
      } else {
        imp.add('java.util.List');
        const filters = (c.filters || [])
          .filter((f) => f.field)
          .map((f) => `Q.f(${jstr(f.field)}, ${jstr(f.op)}, ${eval_(f.value)})`);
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
      return (
        `${I}${ent.name} created = new ${ent.name}();\n${setters('created')}${I}em.persist(created);\n` +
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
    case 'data.delete': {
      if (!ent) return `${I}// Select an entity to delete\n` + call(node, 'next');
      importEntity(ent.name);
      imp.add(`${pkg}.workflow.runtime.Q`);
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
      const sm =
        allStateMachines.find((m) => m.id === c.stateMachineId) ??
        (wf.stateMachines || []).find((m) => m.id === c.stateMachineId);
      if (!sm) {
        imp.add(`${pkg}.workflow.runtime.WorkflowFailedException`);
        return `${I}throw new WorkflowFailedException("State machine not configured");\n`;
      }
      const smEnt = entityMap.get(sm.entity);
      const smAttr = smEnt?.attributes.find((a) => a.name === sm.field);
      if (!smEnt || !smAttr) {
        imp.add(`${pkg}.workflow.runtime.WorkflowFailedException`);
        return `${I}throw new WorkflowFailedException("State machine entity or field not found");\n`;
      }
      importEntity(sm.entity);
      imp.add(`${pkg}.workflow.runtime.Q`, `${pkg}.workflow.runtime.StateMachineTransition`);
      const enumType = javaType(sm.entity, smAttr);
      importEntity(enumType);
      const transitionsArray = sm.transitions
        .map((t) => `new StateMachineTransition.Transition<>(${enumType}.${t.from}, ${enumType}.${t.to})`)
        .join(', ');
      const failedBranch = call(node, 'failed', I + '    ');
      if (!failedBranch) imp.add(`${pkg}.workflow.runtime.WorkflowFailedException`);
      return (
        `${I}${sm.entity} target = Q.managed(em, ${sm.entity}.class, ${eval_(c.target)});\n` +
        `${I}${enumType} targetState = Conv.to(${eval_(c.toState)}, ${enumType}.class);\n` +
        `${I}StateMachineTransition<${enumType}> sm = new StateMachineTransition<>(${enumType}.class, List.of(${transitionsArray}));\n` +
        `${I}${enumType} currentState = target.get${cap(sm.field)}();\n` +
        `${I}if (sm.canTransition(currentState, targetState)) {\n` +
        `${I}    target.set${cap(sm.field)}(targetState);\n` +
        call(node, 'ok', I + '    ') +
        `${I}} else {\n` +
        `${I}    String msg = "Cannot transition from " + (currentState == null ? "null" : currentState.name()) + " to " + targetState.name();\n` +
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

function genWorkflow(wf: Workflow, entities: ErdEntity[], pkg: string, allStateMachines: StateMachine[] = []): WfGen {
  const className = javaClassName(wf.name);
  const trigger = triggerOf(wf)!;
  const entityMap = new Map(entities.map((e) => [e.name, e]));
  const imp = new Imports().add(
    `${pkg}.workflow.runtime.Expr`,
    `${pkg}.workflow.runtime.WorkflowResult`,
    `${pkg}.workflow.runtime.WorkflowStop`,
    `${pkg}.workflow.runtime.Conv`,
    'jakarta.persistence.EntityManager',
    'jakarta.persistence.PersistenceContext',
    'org.springframework.stereotype.Service',
    'org.springframework.transaction.annotation.Transactional',
    'java.util.HashMap',
    'java.util.List',
    'java.util.Map',
  );
  const flags = { usesHttp: false, usesMail: false, usesStateMachines: false };

  const order = buildStepOrder(wf);
  const byId = new Map(wf.nodes.map((n) => [n.id, n]));
  const methodName = (id: string) => `step${order.indexOf(id)}`;
  const call = (node: WFNode, handle: string, indent = '        ') => {
    const e = outgoing(wf.edges, node.id, handle)[0];
    return e ? `${indent}${methodName(e.target)}(ctx);\n` : '';
  };

  const methodEntries: { nodeId: string; methodName: string; code: string }[] = [];
  for (const id of order) {
    const node = byId.get(id)!;
    const def = getNodeDef(node.data.kind);
    const body = renderNodeBody(wf, node, entityMap, pkg, imp, call, flags, allStateMachines);
    const mName = methodName(id);
    const methodCode = `    /** ${comment(def.label)}: ${comment(node.data.title)} */\n    private void ${mName}(Map<String, Object> ctx) {\n${body || '        // nothing to do\n'}    }`;
    methodEntries.push({ nodeId: id, methodName: mName, code: methodCode });
  }

  const isEvent = trigger.data.kind === 'trigger.entity';
  if (isEvent) imp.add('org.springframework.transaction.annotation.Propagation');
  const fields: string[] = ['    @PersistenceContext\n    private EntityManager em;'];
  const ctorArgs: string[] = [];
  if (flags.usesHttp) {
    fields.push('    private final WorkflowHttp http;');
    ctorArgs.push('WorkflowHttp http');
  }
  if (flags.usesMail) {
    fields.push('    private final WorkflowMailer mailer;');
    ctorArgs.push('WorkflowMailer mailer');
  }
  const ctor = ctorArgs.length
    ? `\n    public ${className}(${ctorArgs.join(', ')}) {\n${ctorArgs.map((a) => `        this.${a.split(' ')[1]} = ${a.split(' ')[1]};`).join('\n')}\n    }\n`
    : '';

  const prefix = `package ${pkg}.workflow;

${imp.render()}

/**
 * ${comment(wf.name)}${wf.description ? `\n * <p>${comment(wf.description)}` : ''}
 * <p>Trigger: ${comment(getNodeDef(trigger.data.kind).summary(trigger.data.config))}
 * <p>Generated by Scaffy from a visual workflow. Each step is a method; the shared {@code ctx} map holds variables.
 */
@Service
public class ${className} {

${fields.join('\n')}
${ctor}
    /**
     * Runs the workflow in one transaction. An error stop or failing step rolls back all database changes.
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
  const idx = order.indexOf(nodeId);
  const methodName = (id: string) => {
    const pos = order.indexOf(id);
    return pos >= 0 ? `step${pos}` : 'stepUnconnected';
  };
  const call = (n: WFNode, handle: string, indent = '        ') => {
    const e = outgoing(wf.edges, n.id, handle)[0];
    return e ? `${indent}${methodName(e.target)}(ctx);\n` : '';
  };
  const entityMap = new Map(entities.map((e) => [e.name, e]));
  const imp = new Imports();
  const flags = { usesHttp: false, usesMail: false, usesStateMachines: false };
  const def = getNodeDef(node.data.kind);
  const allSMs = [...sharedStateMachines, ...(wf.stateMachines ?? [])];
  const body = renderNodeBody(wf, node, entityMap, basePackage, imp, call, flags, allSMs);
  const mName = idx >= 0 ? `step${idx}` : 'stepUnconnected';
  const snippetCode = `/** ${comment(def.label)}: ${comment(node.data.title)} */\nprivate void ${mName}(Map<String, Object> ctx) {\n${body.replace(/^    /gm, '') || '    // nothing to do\n'}}`;

  let lineRange: { startLine: number; endLine: number } | undefined;
  if (idx >= 0 && triggerOf(wf)) {
    const full = generateWorkflowsSpring([wf], entities, { basePackage, sharedStateMachines });
    const loc = full.nodeLocations[nodeId];
    if (loc) lineRange = { startLine: loc.startLine, endLine: loc.endLine };
  }

  return { methodName: mName, code: snippetCode, filePath, lineRange };
}

function genController(g: WfGen, pkg: string, secretKey: string | null): string {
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
  if (secretKey) imp.add('org.springframework.beans.factory.annotation.Value', 'org.springframework.web.bind.annotation.RequestHeader');
  const secretField = secretKey ? `\n    @Value("\${${secretKey}:}")\n    private String secret;\n` : '';
  const headerParam = secretKey ? `@RequestHeader(value = "X-Webhook-Secret", required = false) String providedSecret,\n            ` : '';
  const check = secretKey
    ? `        if (!WorkflowResponses.secretMatches(secret, providedSecret)) {\n            return WorkflowResponses.unauthorized();\n        }\n`
    : '';

  const fields = isAsync
    ? `    private final ${g.className} workflow;\n    private final WorkflowJobService jobService;`
    : `    private final ${g.className} workflow;`;

  const ctor = isAsync
    ? `    public ${g.className}Controller(${g.className} workflow, WorkflowJobService jobService) {\n        this.workflow = workflow;\n        this.jobService = jobService;\n        this.jobService.register(${jstr(g.className)}, workflow::run, ${maxRetries});\n    }`
    : `    public ${g.className}Controller(${g.className} workflow) {\n        this.workflow = workflow;\n    }`;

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

${fields}
${secretField}
${ctor}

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
    'org.slf4j.Logger',
    'org.slf4j.LoggerFactory',
    'org.springframework.stereotype.Component',
    'org.springframework.transaction.event.TransactionPhase',
    'org.springframework.transaction.event.TransactionalEventListener',
    'java.util.HashSet',
    'java.util.Map',
    'java.util.Set',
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
        return `        if (event.entity() instanceof ${c.entity} && ${jstr(c.event || 'created')}.equals(event.event())) {\n            Long jobId = jobService.enqueue(${jstr(g.className)}, Map.of("record", event.entity()), ${retries});\n            jobService.executeAsync(jobId, w${i}::run, ${retries});\n        }`;
      }
      return `        if (event.entity() instanceof ${c.entity} && ${jstr(c.event || 'created')}.equals(event.event())) {\n            dispatch("${g.className}", () -> w${i}.run(Map.of("record", event.entity())));\n        }`;
    })
    .join('\n');

  return `package ${pkg}.workflow;

${imp.render()}

/**
 * Starts "Record event" workflows after the transaction that changed the record commits.
 * Changes a workflow makes to records do not re-trigger the same workflow.
 */
@Component
public class WorkflowEventDispatcher {

    private static final Logger log = LoggerFactory.getLogger(WorkflowEventDispatcher.class);
    private static final ThreadLocal<Set<String>> RUNNING = ThreadLocal.withInitial(HashSet::new);

${fields}

    public WorkflowEventDispatcher(${params}) {
${assigns}
    }

    @TransactionalEventListener(phase = TransactionPhase.AFTER_COMMIT, fallbackExecution = true)
    public void on(RecordChangedEvent event) {
${cases}
    }

    private void dispatch(String name, Runnable run) {
        if (!RUNNING.get().add(name)) {
            return;
        }
        try {
            run.run();
        } catch (RuntimeException e) {
            log.error("{} failed: {}", name, e.getMessage(), e);
        } finally {
            RUNNING.get().remove(name);
        }
    }
}
`;
}

const RUNTIME_PURPOSES: Record<string, string> = {
  'Expr.java': 'Template {{expression}}, comparison, math, and aggregation engine',
  'Conv.java': 'Safe type converter from workflow values to JPA entity field types',
  'Q.java': 'JPA Criteria query and managed-entity helper for Find/Update/Delete steps',
  'WorkflowResult.java': 'Immutable outcome record returned by workflow executions',
  'WorkflowStop.java': 'Early-exit signal for successful Stop steps (commits transaction)',
  'WorkflowFailedException.java': 'Failure exception for error Stop steps (rolls back transaction)',
  'WorkflowResponses.java': 'HTTP response builder and constant-time X-Webhook-Secret verifier',
  'WorkflowHttp.java': 'Outbound HTTP client for HTTP request steps',
  'WorkflowMailer.java': 'Email sender with JavaMailSender / structured log fallback',
  'RecordChangedEvent.java': 'Spring application event representing an entity create/update/delete',
  'WorkflowEntityEvents.java': 'Hibernate listener bridging entity CRUD operations to workflows',
  'WorkflowSchedulingConfig.java': 'Enables Spring @Scheduled execution for cron-triggered workflows',
  'WorkflowPropertiesConfig.java': 'Loads workflow properties and webhook secrets from workflows.properties',
  'WorkflowProperties.java': 'Typed @ConfigurationProperties for workflow settings and secrets',
  'StateMachineTransition.java': 'Validates allowed enum state transitions at runtime',
  'WorkflowJob.java': 'JPA entity persisting background workflow jobs and retry state',
  'WorkflowJobRepository.java': 'Spring Data repository for querying workflow_jobs',
  'AsyncConfig.java': 'Thread pool and task scheduler configuration for background jobs',
  'WorkflowJobService.java': 'Enqueues, runs, schedules retries, and recovers background workflow jobs',
  'WorkflowJobController.java': 'REST API (/api/workflow-jobs) to inspect and retry background jobs',
};

export function generateWorkflowsSpring(workflows: Workflow[], entities: ErdEntity[], opts: GenOptions): GeneratedWorkflows {
  const pkg = opts.basePackage;
  const pkgPath = `src/main/java/${pkg.replace(/\./g, '/')}/workflow/`;
  const files: Record<string, string> = {};
  const fileMeta: Record<string, GeneratedFileMeta> = {};
  const nodeLocations: Record<string, NodeCodeLocation> = {};
  const skipped: GeneratedWorkflows['skipped'] = [];
  const endpoints: GeneratedEndpoint[] = [];
  const backgroundJobsEnabled = opts.features?.backgroundJobs ?? false;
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

  const gens = ok.map((wf) => genWorkflow(wf, entities, pkg, sharedSMs));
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
      let key: string | null = null;
      const isWebhook = t.kind === 'trigger.webhook';
      const hasSecret = isWebhook && Boolean(t.config.secret?.trim());
      if (hasSecret && t.config.secret) {
        key = `scaffy.workflows.${kebab(g.className)}.webhook-secret`;
        const env = kebab(g.className).replace(/-/g, '_').toUpperCase() + '_WEBHOOK_SECRET';
        props.push(`# Override with the ${env} environment variable in production`);
        props.push(`${key}=\${${env}:${t.config.secret.replace(/\\/g, '\\\\')}}`);
        propsWorkflowIds.push(g.workflowId);
      }
      const ctrlPath = `${pkgPath}${g.className}Controller.java`;
      const routePath = isWebhook ? t.config.path : '/api/workflows/' + t.config.path;
      files[ctrlPath] = genController(g, pkg, key);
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
    stateMachines: gens.some((g) => g.usesStateMachines) || ok.some((wf) => (wf.stateMachines?.length ?? 0) > 0),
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
      purpose: 'Externalized webhook secrets and workflow configuration defaults',
    };
  }
  return { files, fileMeta, nodeLocations, skipped, endpoints, workflowCount: ok.length };
}
