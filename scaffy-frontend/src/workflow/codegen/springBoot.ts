import type { NodeConfig, WFNode, Workflow } from '../model';
import { getNodeDef, stripBraces } from '../nodeDefs';
import { outgoing, triggerOf, validateProject, javaClassName, type ErdEntity, type Issue } from '../graph';
import { RUNTIME_FILES } from './springRuntime';

export interface GenOptions {
  basePackage: string;
  features?: Record<string, boolean>;
}

export interface GeneratedWorkflows {
  /** Paths relative to the project root. */
  files: Record<string, string>;
  skipped: { name: string; reason: string }[];
  endpoints: { workflow: string; trigger: string }[];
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
  className: string;
  code: string;
  trigger: WFNode;
  usesHttp: boolean;
  usesMail: boolean;
  usesStateMachines: boolean;
  backgroundJob?: Workflow['backgroundJob'];
}

function genWorkflow(wf: Workflow, entities: ErdEntity[], pkg: string): WfGen {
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
  const importEntity = (name: string) => imp.add(`${pkg}.entity.${name}`);
  let usesHttp = false;
  let usesMail = false;
  let usesStateMachines = false;

  // Stable, readable method numbering: breadth-first from the trigger.
  const order: string[] = [];
  const queue = [trigger.id];
  while (queue.length) {
    const id = queue.shift()!;
    if (order.includes(id)) continue;
    order.push(id);
    wf.edges.filter((e) => e.source === id).sort((a, b) => a.sourceHandle.localeCompare(b.sourceHandle)).forEach((e) => queue.push(e.target));
  }
  const byId = new Map(wf.nodes.map((n) => [n.id, n]));
  const methodName = (id: string) => `step${order.indexOf(id)}`;
  const call = (node: WFNode, handle: string, indent = '        ') => {
    const e = outgoing(wf.edges, node.id, handle)[0];
    return e ? `${indent}${methodName(e.target)}(ctx);\n` : '';
  };

  const methods: string[] = [];
  for (const id of order) {
    const node = byId.get(id)!;
    const c: NodeConfig = node.data.config;
    const def = getNodeDef(node.data.kind);
    const ent = c.entity ? entityMap.get(c.entity) : undefined;
    const pk = ent?.attributes.find((a) => a.primaryKey);
    let body = '';
    const I = '        ';
    const setters = (v: string) =>
      (c.fields || [])
        .filter((f) => f.name && !(node.data.kind === 'data.create' && pk && f.name === pk.name && pk.type !== 'String'))
        .map((f) => {
          const attr = ent!.attributes.find((a) => a.name === f.name)!;
          const t = javaType(ent!.name, attr);
          if (attr.type === 'Enum') importEntity(t);
          if (JDK_TYPES[t]) imp.add(JDK_TYPES[t]);
          imp.add(`${pkg}.workflow.runtime.Conv`);
          return `${I}${v}.set${cap(f.name)}(Conv.to(${eval_(f.value)}, ${t}.class));\n`;
        })
        .join('');

    switch (node.data.kind) {
      case 'trigger.manual':
      case 'trigger.webhook':
      case 'trigger.schedule':
      case 'trigger.entity':
        body = call(node, 'next');
        break;
      case 'data.find': {
        importEntity(ent!.name);
        imp.add(`${pkg}.workflow.runtime.Q`);
        const E = ent!.name;
        if (c.mode === 'byId') {
          const idType = javaType(E, pk!);
          if (JDK_TYPES[idType]) imp.add(JDK_TYPES[idType]);
          if (pk!.type === 'Enum') importEntity(idType);
          body = `${I}${E} found = Q.byId(em, ${E}.class, ${idType}.class, ${eval_(c.id)});\n`;
        } else {
          imp.add('java.util.List');
          const filters = (c.filters || []).map((f) => `Q.f(${jstr(f.field)}, ${jstr(f.op)}, ${eval_(f.value)})`);
          const fl = filters.length ? `List.of(\n${I}        ${filters.join(`,\n${I}        `)})` : 'List.of()';
          const sort = c.sortField ? jstr(c.sortField) : 'null';
          const desc = c.sortDir === 'desc' ? 'true' : 'false';
          if (c.mode === 'first') body = `${I}${E} found = Q.first(em, ${E}.class, ${fl}, ${sort}, ${desc});\n`;
          else body = `${I}List<${E}> found = Q.list(em, ${E}.class, ${fl}, ${sort}, ${desc}, ${c.limit ? String(Math.floor(c.limit)) : 'null'});\n`;
        }
        body += `${I}ctx.put(${jstr(c.output)}, found);\n` + call(node, 'next');
        break;
      }
      case 'data.create': {
        importEntity(ent!.name);
        body = `${I}${ent!.name} created = new ${ent!.name}();\n${setters('created')}${I}em.persist(created);\n`;
        body += `${I}ctx.put(${jstr(c.output)}, created);\n` + call(node, 'next');
        break;
      }
      case 'data.update': {
        importEntity(ent!.name);
        imp.add(`${pkg}.workflow.runtime.Q`);
        body = `${I}${ent!.name} target = Q.managed(em, ${ent!.name}.class, ${eval_(c.target)});\n${setters('target')}`;
        const v = stripBraces(c.target);
        if (IDENT.test(v)) body += `${I}ctx.put(${jstr(v)}, target);\n`;
        body += call(node, 'next');
        break;
      }
      case 'data.delete': {
        importEntity(ent!.name);
        imp.add(`${pkg}.workflow.runtime.Q`);
        body = `${I}em.remove(Q.managed(em, ${ent!.name}.class, ${eval_(c.target)}));\n` + call(node, 'next');
        break;
      }
      case 'logic.if': {
        const parts = (c.conditions || []).map((x) => `Expr.compare(${eval_(x.left)}, ${jstr(x.op)}, ${eval_(x.right)})`);
        const joined = parts.length ? parts.join(c.match === 'any' ? `\n${I}        || ` : `\n${I}        && `) : 'false';
        body = `${I}boolean pass = ${joined};\n${I}if (pass) {\n${call(node, 'true', I + '    ') || `${I}    // "Yes" branch not connected\n`}${I}} else {\n${call(node, 'false', I + '    ') || `${I}    // "No" branch not connected\n`}${I}}\n`;
        break;
      }
      case 'logic.set':
        body = (c.assignments || []).map((a) => `${I}ctx.put(${jstr(a.name)}, ${eval_(a.value)});\n`).join('') + call(node, 'next');
        break;
      case 'logic.math':
        body = `${I}ctx.put(${jstr(c.output)}, Expr.math(${eval_(c.left)}, ${jstr(c.op || '*')}, ${eval_(c.right)}));\n` + call(node, 'next');
        break;
      case 'logic.aggregate':
        body =
          `${I}ctx.put(${jstr(c.output)}, Expr.aggregate(${eval_(c.source)}, ${jstr(c.aggOp || 'count')}, ${c.aggOp === 'count' ? 'null' : jstr(c.field)}));\n` +
          call(node, 'next');
        break;
      case 'control.forEach': {
        const item = c.itemVar || 'item';
        const each = call(node, 'each', I + '    ');
        body = `${I}for (Object item : Expr.list(${eval_(c.list)})) {\n${I}    ctx.put(${jstr(item)}, item);\n${each || `${I}    // "Each item" branch not connected\n`}${I}}\n${I}ctx.remove(${jstr(item)});\n${call(node, 'done')}`;
        break;
      }
      case 'control.stop':
        if (c.outcome === 'error') {
          imp.add(`${pkg}.workflow.runtime.WorkflowFailedException`);
          body = `${I}throw new WorkflowFailedException(Expr.str(${eval_(c.message)}));\n`;
        } else {
          body = `${I}throw new WorkflowStop(Expr.str(${eval_(c.message)}), ${c.result ? eval_(c.result) : 'null'});\n`;
        }
        break;
      case 'http.request': {
        usesHttp = true;
        imp.add(`${pkg}.workflow.runtime.WorkflowHttp`, 'java.util.LinkedHashMap');
        const hs = (c.headers || [])
          .filter((h) => h.name)
          .map((h) => `${I}headers.put(${jstr(h.name)}, Expr.str(${eval_(h.value)}));\n`)
          .join('');
        const hasBody = c.body && c.method !== 'GET' && c.method !== 'DELETE';
        body =
          `${I}Map<String, String> headers = new LinkedHashMap<>();\n${hs}` +
          `${I}Map<String, Object> response = http.send(${jstr(c.method || 'GET')}, Expr.str(${eval_(c.url)}), headers, ${hasBody ? `Expr.evalJson(${jstr(c.body)}, ctx)` : 'null'});\n` +
          `${I}ctx.put(${jstr(c.output)}, response);\n` +
          `${I}if (WorkflowHttp.isOk(response)) {\n${call(node, 'ok', I + '    ') || `${I}    // "Success" branch not connected\n`}${I}} else {\n${call(node, 'failed', I + '    ') || `${I}    // "Failed" branch not connected\n`}${I}}\n`;
        break;
      }
      case 'notify.email':
        usesMail = true;
        imp.add(`${pkg}.workflow.runtime.WorkflowMailer`);
        body = `${I}mailer.send(Expr.str(${eval_(c.to)}), Expr.str(${eval_(c.subject)}), Expr.str(${eval_(c.body)}));\n` + call(node, 'next');
        break;
      case 'state.transition': {
        usesStateMachines = true;
        const sm = (wf.stateMachines || []).find((m) => m.id === c.stateMachineId);
        if (!sm) {
          imp.add(`${pkg}.workflow.runtime.WorkflowFailedException`);
          body = `${I}throw new WorkflowFailedException("State machine not configured");\n`;
          break;
        }
        const smEnt = entityMap.get(sm.entity);
        if (!smEnt) {
          imp.add(`${pkg}.workflow.runtime.WorkflowFailedException`);
          body = `${I}throw new WorkflowFailedException("State machine entity not found");\n`;
          break;
        }
        importEntity(sm.entity);
        imp.add(`${pkg}.workflow.runtime.Q`, `${pkg}.workflow.runtime.StateMachineTransition`);
        const enumType = javaType(sm.entity, smEnt.attributes.find((a) => a.name === sm.field)!);
        importEntity(enumType);
        const transitionsArray = sm.transitions
          .map((t) => `new StateMachineTransition.Transition<>(${enumType}.${t.from}, ${enumType}.${t.to})`)
          .join(', ');
        const failedBranch = call(node, 'failed', I + '    ');
        if (!failedBranch) imp.add(`${pkg}.workflow.runtime.WorkflowFailedException`);
        body =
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
          `${I}}\n`;
        break;
      }
    }
    methods.push(
      `    /** ${comment(def.label)}: ${comment(node.data.title)} */\n    private void ${methodName(id)}(Map<String, Object> ctx) {\n${body || '        // nothing to do\n'}    }`,
    );
  }

  const isEvent = trigger.data.kind === 'trigger.entity';
  if (isEvent) imp.add('org.springframework.transaction.annotation.Propagation');
  const fields: string[] = ['    @PersistenceContext\n    private EntityManager em;'];
  const ctorArgs: string[] = [];
  if (usesHttp) {
    fields.push('    private final WorkflowHttp http;');
    ctorArgs.push('WorkflowHttp http');
  }
  if (usesMail) {
    fields.push('    private final WorkflowMailer mailer;');
    ctorArgs.push('WorkflowMailer mailer');
  }
  const ctor = ctorArgs.length
    ? `\n    public ${className}(${ctorArgs.join(', ')}) {\n${ctorArgs.map((a) => `        this.${a.split(' ')[1]} = ${a.split(' ')[1]};`).join('\n')}\n    }\n`
    : '';

  const code = `package ${pkg}.workflow;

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

${methods.join('\n\n')}
}
`;
  return {
    className,
    code,
    trigger,
    usesHttp,
    usesMail,
    usesStateMachines,
    backgroundJob: wf.backgroundJob,
  };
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

export function generateWorkflowsSpring(workflows: Workflow[], entities: ErdEntity[], opts: GenOptions): GeneratedWorkflows {
  const pkg = opts.basePackage;
  const pkgPath = `src/main/java/${pkg.replace(/\./g, '/')}/workflow/`;
  const files: Record<string, string> = {};
  const skipped: GeneratedWorkflows['skipped'] = [];
  const endpoints: GeneratedWorkflows['endpoints'] = [];
  const backgroundJobsEnabled = opts.features?.backgroundJobs ?? false;

  const issues = validateProject(workflows, entities);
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
  if (!ok.length) return { files, skipped, endpoints };

  const gens = ok.map((wf) => genWorkflow(wf, entities, pkg));
  const props: string[] = [];
  for (const g of gens) {
    files[`${pkgPath}${g.className}.java`] = g.code;
    const t = g.trigger.data;
    if (t.kind === 'trigger.manual' || t.kind === 'trigger.webhook') {
      let key: string | null = null;
      if (t.kind === 'trigger.webhook' && t.config.secret) {
        key = `scaffy.workflows.${kebab(g.className)}.webhook-secret`;
        const env = kebab(g.className).replace(/-/g, '_').toUpperCase() + '_WEBHOOK_SECRET';
        props.push(`# Override with the ${env} environment variable in production`);
        props.push(`${key}=\${${env}:${t.config.secret.replace(/\\/g, '\\\\')}}`);
      }
      files[`${pkgPath}${g.className}Controller.java`] = genController(g, pkg, key);
      endpoints.push({ workflow: g.className, trigger: `POST ${t.kind === 'trigger.webhook' ? t.config.path : '/api/workflows/' + t.config.path}` });
    } else if (t.kind === 'trigger.schedule') {
      files[`${pkgPath}${g.className}Schedule.java`] = genSchedule(g, pkg);
      endpoints.push({ workflow: g.className, trigger: `cron ${t.config.cron}` });
    } else {
      endpoints.push({ workflow: g.className, trigger: `${t.config.entity} ${t.config.event}` });
    }
  }
  const events = gens.filter((g) => g.trigger.data.kind === 'trigger.entity');
  if (events.length) files[`${pkgPath}WorkflowEventDispatcher.java`] = genDispatcher(events, pkg);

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
  for (const [name, content] of Object.entries(RUNTIME_FILES(pkg, needs))) files[`${pkgPath}runtime/${name}`] = content;
  if (props.length) files['src/main/resources/workflows.properties'] = props.join('\n') + '\n';
  return { files, skipped, endpoints };
}
