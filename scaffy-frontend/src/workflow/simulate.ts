import type { NodeConfig, StateMachine, WFNode, Workflow } from './model';
import { aggregate, compare, evalJson, evalTemplate, math, stringify, type Ctx } from './expressions';
import { outgoing, triggerOf, type ErdEntity } from './graph';

export type Row = Record<string, unknown>;
export type MockDb = Record<string, Row[]>;

export interface SimInput {
  input?: unknown;
  record?: Row | null;
  db: MockDb;
  http: { status: number; body: unknown };
  clock?: () => Date;
  sharedStateMachines?: StateMachine[];
  /** All operations in the project so `service.call` executes the target method live against the same MockDb. */
  allWorkflows?: Workflow[];
  /** Internal recursion depth guard for nested `service.call` execution. */
  _callDepth?: number;
}

export interface SimStep {
  nodeId: string;
  title: string;
  status: 'ok' | 'error';
  detail: string;
  branch?: string;
  output?: { name: string; value: unknown };
}

export interface SimResult {
  status: 'success' | 'error';
  message: string;
  result: unknown;
  steps: SimStep[];
  visited: string[];
  edges: string[];
  failedNodeId: string | null;
  db: MockDb;
  sideEffects: { kind: 'email' | 'http'; summary: string; payload: unknown }[];
}

class StopSignal {
  constructor(
    public outcome: 'success' | 'error',
    public message: string,
    public result: unknown,
  ) {}
}
class StepError extends Error {}

const MAX_STEPS = 1000;

export function pkOf(entities: ErdEntity[], entity?: string): string {
  return entities.find((e) => e.name === entity)?.attributes.find((a) => a.primaryKey)?.name ?? 'id';
}

/** Convert a value the way the generated Java code converts into entity field types. */
export function coerce(value: unknown, type: string | undefined, enumValues?: string[]): unknown {
  if (value == null || value === '') return value === '' && type && type !== 'String' ? null : value;
  switch (type) {
    case 'Integer':
    case 'Long': {
      const n = Number(value);
      if (!Number.isFinite(n) || !Number.isInteger(n)) throw new StepError(`"${stringify(value)}" is not a whole number`);
      return n;
    }
    case 'BigDecimal':
    case 'Double': {
      const n = Number(value);
      if (!Number.isFinite(n)) throw new StepError(`"${stringify(value)}" is not a number`);
      return n;
    }
    case 'Boolean':
      if (value === true || value === 'true') return true;
      if (value === false || value === 'false') return false;
      throw new StepError(`"${stringify(value)}" is not true/false`);
    case 'Enum': {
      const s = stringify(value);
      if (enumValues?.length && !enumValues.includes(s)) throw new StepError(`"${s}" is not one of ${enumValues.join(', ')}`);
      return s;
    }
    case 'LocalDate':
    case 'LocalDateTime':
    case 'UUID':
    case 'String':
      return typeof value === 'object' ? JSON.stringify(value) : String(value);
    default:
      return value;
  }
}

export function simulate(wf: Workflow, entities: ErdEntity[], inp: SimInput): SimResult {
  const db: MockDb = JSON.parse(JSON.stringify(inp.db || {}));
  const ctx: Ctx = {};
  const steps: SimStep[] = [];
  const visited: string[] = [];
  const edges: string[] = [];
  const sideEffects: SimResult['sideEffects'] = [];
  const byId = new Map(wf.nodes.map((n) => [n.id, n]));
  const ev = (t?: string) => evalTemplate(t, ctx, inp.clock);
  const entityOf = (name?: string) => entities.find((e) => e.name === name);
  let count = 0;
  let current: WFNode | null = null;

  const table = (entity?: string) => {
    if (!entity) throw new StepError('No entity selected');
    if (!entityOf(entity)) throw new StepError(`Entity ${entity} is not in the ERD`);
    return (db[entity] ||= []);
  };
  const findRow = (entity: string | undefined, target: unknown): Row | undefined => {
    if (!target || typeof target !== 'object') throw new StepError('The record to change is empty or not a record');
    const pk = pkOf(entities, entity);
    const id = (target as Row)[pk];
    return table(entity).find((r) => compare(r[pk], 'eq', id));
  };
  const applyFields = (entity: string | undefined, row: Row, fields: NodeConfig['fields']) => {
    const ent = entityOf(entity);
    for (const f of fields || []) {
      const attr = ent?.attributes.find((a) => a.name === f.name);
      if (attr) {
        row[f.name] = coerce(ev(f.value), attr.type, attr.enumValues);
        continue;
      }
      const rel = ent?.relations?.find((r) => r.fieldName === f.name && !r.isCollection);
      if (rel) {
        const val = ev(f.value);
        if (val === '' || val == null) {
          row[f.name] = null;
        } else if (typeof val === 'object') {
          row[f.name] = val;
        } else {
          // Support assigning a relation by target PK id (matching Q.managedOrNull in Java)
          const targetPk = pkOf(entities, rel.targetEntity);
          const targetRow = table(rel.targetEntity).find((r) => compare(r[targetPk], 'eq', val));
          row[f.name] = targetRow ?? val;
        }
        continue;
      }
      row[f.name] = ev(f.value);
    }
  };
  const isSoftDeleted = (ent: ErdEntity | undefined, row: Row) =>
    Boolean(ent?.softDelete && row.deletedAt != null && row.deletedAt !== '');

  const follow = (node: WFNode, handle: string) => {
    const e = outgoing(wf.edges, node.id, handle)[0];
    if (!e) return;
    edges.push(e.id);
    run(e.target);
  };

  const record = (node: WFNode, detail: string, extra: Partial<SimStep> = {}) =>
    steps.push({ nodeId: node.id, title: node.data.title, status: 'ok', detail, ...extra });

  function run(nodeId: string) {
    const node = byId.get(nodeId);
    if (!node) return;
    if (++count > MAX_STEPS) throw new StepError(`Stopped after ${MAX_STEPS} steps`);
    current = node;
    visited.push(node.id);
    const c = node.data.config;
    const out = (name: string | undefined, value: unknown) => {
      if (name) ctx[name] = value;
      return name ? { name, value } : undefined;
    };

    switch (node.data.kind) {
      case 'entry.method': {
        if (wf.exposure?.kind === 'entityEvent') {
          const evEntity = wf.exposure.eventEntity;
          const pk = pkOf(entities, evEntity);
          const incoming: Row = inp.record && typeof inp.record === 'object' ? { ...inp.record } : {};
          if (evEntity && entityOf(evEntity)) {
            const tableRows = (db[evEntity] ||= []);
            const hasPk = incoming[pk] !== undefined && incoming[pk] !== null && incoming[pk] !== '';
            const existing = hasPk ? tableRows.find((r) => compare(r[pk], 'eq', incoming[pk])) : undefined;
            if (wf.exposure.eventType === 'deleted') {
              ctx.record = existing ? { ...existing, ...incoming } : incoming;
            } else if (existing) {
              Object.assign(existing, incoming);
              ctx.record = existing;
            } else {
              const inserted: Row = { ...incoming };
              tableRows.push(inserted);
              ctx.record = inserted;
            }
          } else {
            ctx.record = incoming;
          }
          record(node, `${evEntity || 'Record'} ${wf.exposure.eventType || 'created'}`, {
            output: { name: 'record', value: ctx.record },
          });
          return follow(node, 'next');
        }
        const params = wf.params ?? [];
        const rawInput = inp.input && typeof inp.input === 'object' ? (inp.input as Record<string, unknown>) : {};
        for (const p of params) {
          if (p.source === 'pageable') {
            ctx[p.name] = { page: 0, size: 20 };
          } else if (p.source === 'body') {
            ctx[p.name] = rawInput[p.name] ?? rawInput;
          } else {
            ctx[p.name] = rawInput[p.name] ?? (p.name === 'id' ? 1 : '');
          }
        }
        ctx.input = inp.input ?? {};
        record(node, `Entered ${wf.methodName ?? wf.name}(${params.map((p) => p.name).join(', ')})`);
        return follow(node, 'next');
      }
      case 'trigger.manual':
      case 'trigger.webhook':
        ctx.input = inp.input ?? {};
        record(node, `Received request body`, { output: { name: 'input', value: ctx.input } });
        return follow(node, 'next');
      case 'trigger.schedule':
        record(node, 'Schedule fired');
        return follow(node, 'next');
      case 'trigger.entity': {
        const pk = pkOf(entities, c.entity);
        const incoming: Row = inp.record && typeof inp.record === 'object' ? { ...inp.record } : {};
        if (c.entity && entityOf(c.entity)) {
          const tableRows = (db[c.entity] ||= []);
          const hasPk = incoming[pk] !== undefined && incoming[pk] !== null && incoming[pk] !== '';
          const existing = hasPk ? tableRows.find((r) => compare(r[pk], 'eq', incoming[pk])) : undefined;
          if (c.event === 'deleted') {
            ctx.record = existing ? { ...existing, ...incoming } : incoming;
          } else if (existing) {
            // Preserve user-edited trigger fields while keeping the row linked to the mock DB for subsequent updates.
            Object.assign(existing, incoming);
            ctx.record = existing;
          } else {
            const inserted: Row = { ...incoming };
            tableRows.push(inserted);
            ctx.record = inserted;
          }
        } else {
          ctx.record = incoming;
        }
        record(node, `${c.entity} ${c.event || 'created'}`, { output: { name: 'record', value: ctx.record } });
        return follow(node, 'next');
      }
      case 'data.find': {
        const ent = entityOf(c.entity);
        const rows = table(c.entity).filter((r) => !isSoftDeleted(ent, r));
        let value: unknown;
        if (c.mode === 'byId') {
          const id = ev(c.id);
          const pk = pkOf(entities, c.entity);
          value = rows.find((r) => compare(r[pk], 'eq', id)) ?? null;
          if (!value && c.orThrowNotFound) {
            throw new StepError(`404 Not Found: ${c.entity} not found with id ${stringify(id)}`);
          }
        } else {
          let list = rows.filter((r) => (c.filters || []).every((f) => compare(r[f.field], f.op, ev(f.value))));
          if (c.sortField) {
            const dir = c.sortDir === 'desc' ? -1 : 1;
            list = [...list].sort((a, b) =>
              compare(a[c.sortField!], 'lt', b[c.sortField!]) ? -dir : compare(a[c.sortField!], 'gt', b[c.sortField!]) ? dir : 0,
            );
          }
          if (c.mode === 'first') value = list[0] ?? null;
          else value = c.limit ? list.slice(0, c.limit) : list;
        }
        const n = Array.isArray(value) ? `${value.length} ${c.entity} record(s)` : value ? `1 ${c.entity}` : `no ${c.entity}`;
        record(node, `Found ${n}`, { output: out(c.output, value) });
        return follow(node, 'next');
      }
      case 'data.save': {
        const ent = entityOf(c.entity);
        const rows = table(c.entity);
        const raw = ev(c.target);
        if (!raw || typeof raw !== 'object') throw new StepError(`Nothing to save for ${c.entity}`);
        const row = { ...(raw as Row) };
        const pkAttr = ent?.attributes.find((a) => a.primaryKey);
        const pkName = pkAttr?.name ?? 'id';
        const existingIdx = row[pkName] != null ? rows.findIndex((r) => compare(r[pkName], 'eq', row[pkName])) : -1;
        if (existingIdx >= 0) {
          rows[existingIdx] = row;
        } else {
          if (pkAttr && (row[pkName] == null || row[pkName] === '')) {
            row[pkName] =
              pkAttr.type === 'UUID'
                ? crypto.randomUUID()
                : rows.reduce((m, r) => Math.max(m, Number(r[pkName]) || 0), 0) + 1;
          }
          rows.push(row);
        }
        record(node, `Saved ${c.entity} #${stringify(row[pkName])}`, { output: out(c.output, row) });
        return follow(node, 'next');
      }
      case 'map.toEntity': {
        const dtoVal = ev(c.dtoVar || '{{dto}}');
        const mapped: Row = dtoVal && typeof dtoVal === 'object' ? { ...(dtoVal as Row) } : {};
        record(node, `Mapped DTO to ${c.entity || 'entity'}`, { output: out(c.output, mapped) });
        return follow(node, 'next');
      }
      case 'map.updateFromDto': {
        const targetVal = ev(c.target);
        const dtoVal = ev(c.dtoVar || '{{dto}}');
        if (!targetVal || typeof targetVal !== 'object') throw new StepError('Target entity is empty');
        if (dtoVal && typeof dtoVal === 'object') {
          Object.assign(targetVal as Row, dtoVal as Row);
        }
        record(node, `Updated ${c.entity || 'entity'} fields from DTO`);
        return follow(node, 'next');
      }
      case 'map.toDto': {
        const targetVal = ev(c.target);
        const mapped = targetVal && typeof targetVal === 'object' ? { ...(targetVal as Row) } : targetVal;
        record(node, `Mapped ${c.entity || 'entity'} to response DTO`, { output: out(c.output, mapped) });
        return follow(node, 'next');
      }
      case 'service.call': {
        const depth = inp._callDepth ?? 0;
        if (depth >= 5) throw new StepError('Max nested service call depth (5) reached');
        const targetOp = (inp.allWorkflows ?? []).find((w) => w.id === c.targetOperationId);
        if (!targetOp) {
          record(node, 'Target service method not configured', { status: 'error' });
          throw new StepError('Select a target service method to call');
        }
        const callPayload: Record<string, unknown> = {};
        for (const arg of c.callArgs ?? []) {
          if (arg.name) callPayload[arg.name] = ev(arg.value);
        }
        const sub = simulate(targetOp, entities, {
          ...inp,
          input: callPayload,
          db,
          _callDepth: depth + 1,
        });
        if (sub.status === 'error') {
          throw new StepError(`${targetOp.methodName ?? targetOp.name}() failed: ${sub.message}`);
        }
        // Apply mutated DB state and side effects from the called service operation
        for (const [k, rows] of Object.entries(sub.db)) db[k] = rows;
        for (const se of sub.sideEffects) sideEffects.push(se);
        record(node, `Called ${targetOp.methodName ?? targetOp.name}(${Object.keys(callPayload).join(', ')})`, {
          output: c.output ? out(c.output, sub.result) : undefined,
        });
        return follow(node, 'next');
      }
      case 'control.throw': {
        const status = c.httpStatus ?? (c.errorType === 'notFound' ? 404 : 400);
        throw new StopSignal('error', `HTTP ${status}: ${stringify(ev(c.message))}`, null);
      }
      case 'control.return': {
        const val = c.returnExpr ? ev(c.returnExpr) : null;
        throw new StopSignal('success', 'Returned response', val);
      }
      case 'data.create': {
        const ent = entityOf(c.entity);
        const rows = table(c.entity);
        const row: Row = {};
        const pkAttr = ent?.attributes.find((a) => a.primaryKey);
        if (pkAttr) {
          row[pkAttr.name] =
            pkAttr.type === 'UUID'
              ? crypto.randomUUID()
              : rows.reduce((m, r) => Math.max(m, Number(r[pkAttr.name]) || 0), 0) + 1;
        }
        // Apply state machine initialState defaults when not explicitly set in the step
        const allSMs = [...(inp.sharedStateMachines ?? []), ...(wf.stateMachines ?? [])];
        for (const sm of allSMs) {
          if (sm.entity === c.entity && sm.initialState && sm.field) {
            row[sm.field] = sm.initialState;
          }
        }
        applyFields(c.entity, row, (c.fields || []).filter((f) => f.name !== pkAttr?.name));
        rows.push(row);
        record(node, `Inserted ${c.entity} #${stringify(pkAttr ? row[pkAttr.name] : '')}`, { output: out(c.output, row) });
        return follow(node, 'next');
      }
      case 'data.update': {
        const target = ev(c.target);
        const row = findRow(c.entity, target);
        if (!row) throw new StepError(`${c.entity} not found in the database`);
        applyFields(c.entity, row, c.fields);
        if (target !== row) Object.assign(target as Row, row);
        record(node, `Updated ${c.entity}: ${(c.fields || []).map((f) => `${f.name} = ${stringify(row[f.name])}`).join(', ')}`);
        return follow(node, 'next');
      }
      case 'data.delete': {
        const ent = entityOf(c.entity);
        let row: Row | undefined;
        let target: unknown;
        if (c.deleteById) {
          const id = ev(c.id);
          const pk = pkOf(entities, c.entity);
          row = table(c.entity).find((r) => !isSoftDeleted(ent, r) && compare(r[pk], 'eq', id));
          target = row;
        } else {
          target = ev(c.target);
          row = findRow(c.entity, target);
        }
        if (!row) {
          if (c.orThrowNotFound || !c.deleteById) {
            throw new StepError(`404 Not Found: ${c.entity} not found in the database`);
          }
          record(node, `${c.entity} not found (no-op)`);
          return follow(node, 'next');
        }
        if (ent?.softDelete) {
          const ts = (inp.clock ? inp.clock() : new Date()).toISOString().slice(0, 19);
          row.deletedAt = ts;
          if (target && target !== row) (target as Row).deletedAt = ts;
          record(node, `Soft-deleted ${c.entity} (deletedAt = ${ts})`);
        } else {
          db[c.entity!] = table(c.entity).filter((r) => r !== row);
          record(node, `Deleted ${c.entity}`);
        }
        return follow(node, 'next');
      }
      case 'logic.if': {
        const results = (c.conditions || []).map((x) => compare(ev(x.left), x.op, ev(x.right)));
        const pass = c.match === 'any' ? results.some(Boolean) : results.length > 0 && results.every(Boolean);
        const detail = (c.conditions || [])
          .map((x, i) => `${stringify(ev(x.left)) || '∅'} ${x.op} ${stringify(ev(x.right)) || '∅'} → ${results[i]}`)
          .join('; ');
        record(node, detail, { branch: pass ? 'Yes' : 'No' });
        return follow(node, pass ? 'true' : 'false');
      }
      case 'logic.set': {
        const vals: string[] = [];
        for (const a of c.assignments || []) {
          ctx[a.name] = ev(a.value);
          vals.push(`${a.name} = ${stringify(ctx[a.name])}`);
        }
        record(node, vals.join(', ') || 'Nothing set');
        return follow(node, 'next');
      }
      case 'logic.math': {
        let v: number;
        try {
          v = math(ev(c.left), c.op || '*', ev(c.right));
        } catch (e) {
          throw new StepError((e as Error).message);
        }
        record(node, `${c.output} = ${v}`, { output: out(c.output, v) });
        return follow(node, 'next');
      }
      case 'logic.aggregate': {
        let v: number | null;
        try {
          v = aggregate(ev(c.source), c.aggOp || 'count', c.aggOp === 'count' ? undefined : c.field);
        } catch (e) {
          throw new StepError((e as Error).message);
        }
        record(node, `${c.output} = ${stringify(v) || 'empty'}`, { output: out(c.output, v) });
        return follow(node, 'next');
      }
      case 'control.forEach': {
        const list = ev(c.list);
        if (!Array.isArray(list)) throw new StepError(`${c.list} is not a list`);
        record(node, `Looping over ${list.length} item(s)`);
        const eachEdge = outgoing(wf.edges, node.id, 'each')[0];
        for (const item of [...list]) {
          ctx[c.itemVar || 'item'] = item;
          if (eachEdge) {
            edges.push(eachEdge.id);
            run(eachEdge.target);
          }
        }
        delete ctx[c.itemVar || 'item'];
        current = node;
        return follow(node, 'done');
      }
      case 'control.stop':
        throw new StopSignal(c.outcome === 'error' ? 'error' : 'success', stringify(ev(c.message)), c.result ? ev(c.result) : null);
      case 'http.request': {
        const url = stringify(ev(c.url));
        let body: unknown = null;
        if (c.body && c.method !== 'GET' && c.method !== 'DELETE') {
          const text = evalJson(c.body, ctx, inp.clock);
          try {
            body = JSON.parse(text);
          } catch {
            throw new StepError(`JSON body is not valid JSON after filling in variables: ${text.slice(0, 120)}`);
          }
        }
        sideEffects.push({ kind: 'http', summary: `${c.method} ${url}`, payload: body });
        const ok = inp.http.status >= 200 && inp.http.status < 300;
        const response = { status: inp.http.status, body: ok ? inp.http.body : null };
        record(node, `${c.method} ${url} → ${inp.http.status} (simulated, not sent)`, {
          branch: ok ? 'Success' : 'Failed',
          output: out(c.output, response),
        });
        return follow(node, ok ? 'ok' : 'failed');
      }
      case 'notify.email': {
        const email = { to: stringify(ev(c.to)), subject: stringify(ev(c.subject)), body: stringify(ev(c.body)) };
        if (!email.to) throw new StepError('Recipient is empty');
        sideEffects.push({ kind: 'email', summary: `To ${email.to}: ${email.subject}`, payload: email });
        record(node, `Email to ${email.to} (simulated, not sent)`);
        return follow(node, 'next');
      }
      case 'state.transition': {
        const sm =
          (inp.sharedStateMachines ?? []).find((m) => m.id === c.stateMachineId) ??
          (wf.stateMachines || []).find((m) => m.id === c.stateMachineId);
        if (!sm) throw new StepError('State machine not configured');
        const target = ev(c.target);
        const row = findRow(sm.entity, target);
        if (!row) throw new StepError(`${sm.entity} not found in the database`);
        const currentState = stringify(row[sm.field]);
        const toState = stringify(ev(c.toState));
        const allowed = sm.transitions.some((t) => t.from === currentState && t.to === toState) || currentState === toState;
        if (allowed) {
          row[sm.field] = toState;
          if (target !== row) (target as Row)[sm.field] = toState;
          record(node, `${sm.entity}.${sm.field}: ${currentState} → ${toState}`, { branch: 'Success' });
          return follow(node, 'ok');
        } else {
          record(node, `Cannot transition from ${currentState} to ${toState}`, { status: 'error', branch: 'Not allowed' });
          return follow(node, 'failed');
        }
      }
    }
  }

  const trigger = triggerOf(wf);
  const base = { steps, visited, edges, db, sideEffects };
  if (!trigger) return { ...base, status: 'error', message: 'No trigger', result: null, failedNodeId: null };
  try {
    run(trigger.id);
    return { ...base, status: 'success', message: 'Workflow finished', result: null, failedNodeId: null };
  } catch (e) {
    if (e instanceof StopSignal) {
      const node = current as WFNode | null;
      if (node) record(node, `${e.outcome === 'error' ? 'Stopped with error' : 'Finished'}${e.message ? ': ' + e.message : ''}`, e.outcome === 'error' ? { status: 'error' } : {});
      return {
        ...base,
        status: e.outcome,
        message: e.message || (e.outcome === 'error' ? 'Stopped with error' : 'Workflow finished'),
        result: e.result,
        failedNodeId: e.outcome === 'error' ? node?.id ?? null : null,
      };
    }
    const node = current as WFNode | null;
    const msg = e instanceof Error ? e.message : String(e);
    if (node) steps.push({ nodeId: node.id, title: node.data.title, status: 'error', detail: msg });
    return { ...base, status: 'error', message: msg, result: null, failedNodeId: node?.id ?? null };
  }
}

// ───────────────────────── Sample data ─────────────────────────

const SAMPLE_WORDS = ['Alpha', 'Bravo', 'Charlie', 'Delta', 'Echo'];

export function sampleValue(attr: { name: string; type: string; enumValues?: string[] }, i: number): unknown {
  const n = attr.name.toLowerCase();
  switch (attr.type) {
    case 'Integer':
    case 'Long':
      return n.includes('stock') || n.includes('quantity') ? [5, 0, 12][i % 3] : i + 1;
    case 'BigDecimal':
    case 'Double':
      return [49.99, 120, 15.5][i % 3];
    case 'Boolean':
      return i % 2 === 0;
    case 'Enum':
      return attr.enumValues?.[i % Math.max(1, attr.enumValues.length)] ?? 'VALUE';
    case 'LocalDateTime': {
      const d = new Date(Date.now() - [1, 40, 3][i % 3] * 86400000);
      return d.toISOString().slice(0, 19);
    }
    case 'LocalDate':
      return new Date(Date.now() - i * 86400000).toISOString().slice(0, 10);
    case 'UUID':
      return `00000000-0000-4000-8000-00000000000${i + 1}`;
    default:
      if (n.includes('email')) return `user${i + 1}@example.com`;
      if (n.includes('phone')) return `+1555000${i + 1}`;
      if (n.includes('url')) return `https://example.com/${i + 1}`;
      return `${SAMPLE_WORDS[i % SAMPLE_WORDS.length]} ${attr.name}`;
  }
}

export function sampleRows(entity: ErdEntity, count = 3): Row[] {
  return Array.from({ length: count }, (_, i) =>
    Object.fromEntries(entity.attributes.map((a) => [a.name, sampleValue(a, i)])),
  );
}

/** Entities touched by a workflow/operation, used to prefill the mock database. */
export function entitiesUsed(
  wf: Workflow,
  sharedStateMachines: StateMachine[] = [],
  allWorkflows: Workflow[] = [],
  visitedIds = new Set<string>(),
): string[] {
  if (visitedIds.has(wf.id)) return [];
  visitedIds.add(wf.id);
  const names = new Set<string>();
  const allSMs = [...sharedStateMachines, ...(wf.stateMachines ?? [])];
  for (const p of wf.params ?? []) {
    if (p.type.endsWith('RequestDto')) names.add(p.type.slice(0, -'RequestDto'.length));
    else if (p.type.endsWith('ResponseDto')) names.add(p.type.slice(0, -'ResponseDto'.length));
  }
  if (wf.exposure?.kind === 'entityEvent' && wf.exposure.eventEntity) {
    names.add(wf.exposure.eventEntity);
  }
  for (const n of wf.nodes) {
    if (n.data.config.entity) names.add(n.data.config.entity);
    if (n.data.kind === 'state.transition' && n.data.config.stateMachineId) {
      const sm = allSMs.find((m) => m.id === n.data.config.stateMachineId);
      if (sm?.entity) names.add(sm.entity);
    }
    if (n.data.kind === 'service.call' && n.data.config.targetOperationId) {
      const tgt = allWorkflows.find((w) => w.id === n.data.config.targetOperationId);
      if (tgt) {
        for (const e of entitiesUsed(tgt, sharedStateMachines, allWorkflows, visitedIds)) {
          names.add(e);
        }
      }
    }
  }
  return [...names];
}
