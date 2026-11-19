import dagre from '@dagrejs/dagre';
import type { NodeConfig, WFEdge, WFNode, Workflow } from './model';
import { getNodeDef, isTrigger, stripBraces } from './nodeDefs';
import { isBuiltin, referencedPaths } from './expressions';

/** Minimal view of an ERD entity used by workflows. */
export interface ErdAttribute {
  name: string;
  type: string;
  primaryKey: boolean;
  enumValues?: string[];
}
export interface ErdEntity {
  name: string;
  attributes: ErdAttribute[];
}

export const NODE_W = 272;
export const NODE_H = 88;

export const triggerOf = (wf: Pick<Workflow, 'nodes'>): WFNode | undefined =>
  wf.nodes.find((n) => isTrigger(n.data.kind));

export function outgoing(edges: WFEdge[], nodeId: string, handle?: string): WFEdge[] {
  return edges.filter((e) => e.source === nodeId && (handle === undefined || e.sourceHandle === handle));
}

export function reaches(edges: WFEdge[], from: string, to: string): boolean {
  const seen = new Set<string>();
  const stack = [from];
  while (stack.length) {
    const id = stack.pop()!;
    if (id === to) return true;
    if (seen.has(id)) continue;
    seen.add(id);
    edges.filter((e) => e.source === id).forEach((e) => stack.push(e.target));
  }
  return false;
}

/** Nodes reachable from the trigger. */
export function reachableIds(wf: Pick<Workflow, 'nodes' | 'edges'>): Set<string> {
  const t = triggerOf(wf);
  const out = new Set<string>();
  if (!t) return out;
  const stack = [t.id];
  while (stack.length) {
    const id = stack.pop()!;
    if (out.has(id)) continue;
    out.add(id);
    wf.edges.filter((e) => e.source === id).forEach((e) => stack.push(e.target));
  }
  return out;
}

// ───────────────────────── Variables in scope ─────────────────────────

export interface ScopeVar {
  name: string;
  description: string;
  entity?: string;
  shape: 'record' | 'list' | 'object' | 'value' | 'response' | 'builtin';
}

const BUILTINS: ScopeVar[] = [
  { name: 'now', description: 'Current date & time', shape: 'builtin' },
  { name: 'today', description: 'Current date', shape: 'builtin' },
  { name: 'now-1d', description: '24 hours ago (also now-7d, now+2h, now-15m…)', shape: 'builtin' },
];

function varsProducedBy(node: WFNode): ScopeVar[] {
  const c = node.data.config;
  switch (node.data.kind) {
    case 'trigger.manual':
    case 'trigger.webhook':
      return [{ name: 'input', description: 'Request JSON body', shape: 'object' }];
    case 'trigger.entity':
      return [{ name: 'record', description: `The ${c.entity || 'record'} that was ${c.event || 'created'}`, entity: c.entity, shape: 'record' }];
    case 'data.find':
      return c.output
        ? [{ name: c.output, description: c.mode === 'list' ? `List of ${c.entity || 'records'}` : `A ${c.entity || 'record'} (or empty)`, entity: c.entity, shape: c.mode === 'list' ? 'list' : 'record' }]
        : [];
    case 'data.create':
      return c.output ? [{ name: c.output, description: `The new ${c.entity || 'record'}`, entity: c.entity, shape: 'record' }] : [];
    case 'logic.set':
      return (c.assignments || []).filter((a) => a.name).map((a) => ({ name: a.name, description: 'Variable', shape: 'value' as const }));
    case 'logic.math':
    case 'logic.aggregate':
      return c.output ? [{ name: c.output, description: 'Number', shape: 'value' }] : [];
    case 'http.request':
      return c.output ? [{ name: c.output, description: 'HTTP response { status, body }', shape: 'response' }] : [];
    default:
      return [];
  }
}

/**
 * Variables available when `nodeId` runs: builtins, plus everything produced by its ancestors,
 * plus loop item variables when the node is inside a "For each" branch.
 */
export function scopeFor(wf: Pick<Workflow, 'nodes' | 'edges'>, nodeId: string): ScopeVar[] {
  const byId = new Map(wf.nodes.map((n) => [n.id, n]));
  const ancestors = new Set<string>();
  const stack = wf.edges.filter((e) => e.target === nodeId).map((e) => e.source);
  while (stack.length) {
    const id = stack.pop()!;
    if (ancestors.has(id)) continue;
    ancestors.add(id);
    wf.edges.filter((e) => e.target === id).forEach((e) => stack.push(e.source));
  }
  const vars = new Map<string, ScopeVar>();
  // Deterministic order: trigger first, then by y position.
  const ordered = [...ancestors].map((id) => byId.get(id)!).filter(Boolean).sort((a, b) => a.position.y - b.position.y);
  for (const n of ordered) {
    for (const v of varsProducedBy(n)) vars.set(v.name, v);
    if (n.data.kind === 'control.forEach' && n.data.config.itemVar) {
      const eachTarget = outgoing(wf.edges, n.id, 'each')[0]?.target;
      if (eachTarget && (eachTarget === nodeId || reaches(wf.edges, eachTarget, nodeId))) {
        const listRoot = stripBraces(n.data.config.list).split('.')[0];
        const listVar = vars.get(listRoot);
        vars.set(n.data.config.itemVar, {
          name: n.data.config.itemVar,
          description: `Current item of ${stripBraces(n.data.config.list) || 'list'}`,
          entity: listVar?.entity,
          shape: listVar?.entity ? 'record' : 'value',
        });
      }
    }
  }
  return [...vars.values(), ...BUILTINS];
}

// ───────────────────────── Validation ─────────────────────────

export interface Issue {
  nodeId: string | null;
  level: 'error' | 'warning';
  message: string;
}

const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;

function templatesIn(c: NodeConfig): string[] {
  const out: string[] = [];
  const push = (v?: string) => v && out.push(v);
  ['id', 'target', 'left', 'right', 'source', 'list', 'message', 'result', 'url', 'body', 'to', 'subject'].forEach((k) =>
    push((c as Record<string, string | undefined>)[k]),
  );
  c.filters?.forEach((f) => push(f.value));
  c.fields?.forEach((f) => push(f.value));
  c.assignments?.forEach((f) => push(f.value));
  c.conditions?.forEach((f) => {
    push(f.left);
    push(f.right);
  });
  c.headers?.forEach((h) => push(h.value));
  return out;
}

export function validateWorkflow(wf: Workflow, entities: ErdEntity[]): Issue[] {
  const issues: Issue[] = [];
  const entityMap = new Map(entities.map((e) => [e.name, e]));
  const triggers = wf.nodes.filter((n) => isTrigger(n.data.kind));
  if (triggers.length === 0) issues.push({ nodeId: null, level: 'error', message: 'Workflow has no trigger' });
  if (triggers.length > 1) issues.push({ nodeId: triggers[1].id, level: 'error', message: 'Only one trigger per workflow' });
  if (wf.nodes.length <= 1) issues.push({ nodeId: triggers[0]?.id ?? null, level: 'warning', message: 'Add at least one step after the trigger' });

  const reachable = reachableIds(wf);

  // Validate state machines
  const stateMachines = wf.stateMachines || [];
  const stateMachineMap = new Map(stateMachines.map((sm) => [sm.id, sm]));
  for (const sm of stateMachines) {
    const entity = entityMap.get(sm.entity);
    if (!entity) {
      issues.push({ nodeId: null, level: 'error', message: `State machine "${sm.name}": Entity "${sm.entity}" does not exist` });
      continue;
    }
    const field = entity.attributes.find((a) => a.name === sm.field);
    if (!field) {
      issues.push({ nodeId: null, level: 'error', message: `State machine "${sm.name}": Field "${sm.field}" not found on ${sm.entity}` });
      continue;
    }
    if (field.type !== 'Enum') {
      issues.push({ nodeId: null, level: 'error', message: `State machine "${sm.name}": Field "${sm.field}" must be an Enum type` });
      continue;
    }
    if (!field.enumValues || field.enumValues.length === 0) {
      issues.push({ nodeId: null, level: 'error', message: `State machine "${sm.name}": Field "${sm.field}" has no enum values defined` });
      continue;
    }
    const validStates = new Set(field.enumValues);
    for (const state of sm.states) {
      if (!validStates.has(state)) {
        issues.push({ nodeId: null, level: 'error', message: `State machine "${sm.name}": State "${state}" is not a valid enum value` });
      }
    }
    if (sm.initialState && !sm.states.includes(sm.initialState)) {
      issues.push({ nodeId: null, level: 'error', message: `State machine "${sm.name}": Initial state "${sm.initialState}" is not in the state list` });
    }
    // Check for unreachable states
    const reachableStates = new Set<string>();
    if (sm.initialState) reachableStates.add(sm.initialState);
    for (const t of sm.transitions) {
      if (!sm.states.includes(t.from)) {
        issues.push({ nodeId: null, level: 'error', message: `State machine "${sm.name}": Transition from unknown state "${t.from}"` });
      }
      if (!sm.states.includes(t.to)) {
        issues.push({ nodeId: null, level: 'error', message: `State machine "${sm.name}": Transition to unknown state "${t.to}"` });
      }
    }
    // Build reachability graph
    const transitionMap = new Map<string, Set<string>>();
    for (const t of sm.transitions) {
      if (!transitionMap.has(t.from)) transitionMap.set(t.from, new Set());
      transitionMap.get(t.from)!.add(t.to);
    }
    if (sm.initialState) {
      const queue = [sm.initialState];
      while (queue.length > 0) {
        const state = queue.shift()!;
        if (reachableStates.has(state)) continue;
        reachableStates.add(state);
        const nexts = transitionMap.get(state);
        if (nexts) queue.push(...nexts);
      }
    }
    for (const state of sm.states) {
      if (!reachableStates.has(state)) {
        issues.push({ nodeId: null, level: 'warning', message: `State machine "${sm.name}": State "${state}" is unreachable from initial state` });
      }
    }
  }

  for (const node of wf.nodes) {
    const def = getNodeDef(node.data.kind);
    const c = node.data.config;
    const add = (message: string, level: Issue['level'] = 'error') => issues.push({ nodeId: node.id, level, message });

    if (!reachable.has(node.id)) {
      add('Not connected to the trigger, so it will never run', 'warning');
      continue;
    }

    for (const f of def.fields) {
      if (f.showIf && !f.showIf(c)) continue;
      const v = c[f.key];
      if (f.required && (v === undefined || v === null || String(v).trim() === '')) add(`"${f.label}" is required`);
    }

    // State transition validation
    if (node.data.kind === 'state.transition') {
      if (c.stateMachineId && !stateMachineMap.has(c.stateMachineId)) {
        add('Selected state machine does not exist');
      }
    }

    // Entity & field references
    const entityName = c.entity;
    const usesEntity = def.fields.some((f) => f.type === 'entity');
    let entity: ErdEntity | undefined;
    if (usesEntity && entityName) {
      entity = entityMap.get(entityName);
      if (!entity) add(`Entity "${entityName}" does not exist in the ERD`);
      else if (node.data.kind !== 'trigger.entity' && !entity.attributes.some((a) => a.primaryKey))
        add(`${entityName} has no primary key; mark one field as PK in the ERD`);
    }
    if (entity) {
      const known = new Set(entity.attributes.map((a) => a.name));
      c.filters?.forEach((f) => {
        if (!f.field) add('A filter has no field');
        else if (!known.has(f.field)) add(`${entity!.name} has no field "${f.field}"`);
      });
      c.fields?.forEach((f) => {
        if (!f.name) add('A field value has no field selected');
        else if (!known.has(f.name)) add(`${entity!.name} has no field "${f.name}"`);
        else if (entity!.attributes.find((a) => a.name === f.name)?.primaryKey && node.data.kind === 'data.create')
          add(`"${f.name}" is the primary key and is generated automatically`, 'warning');
      });
      if (c.sortField && !known.has(c.sortField) && c.mode !== 'byId') add(`${entity.name} has no field "${c.sortField}"`);
    }

    // Names
    if (c.output !== undefined && def.fields.some((f) => f.key === 'output') && c.output && !IDENT.test(c.output))
      add(`"${c.output}" is not a valid variable name (letters, digits, _)`);
    if (node.data.kind === 'control.forEach' && c.itemVar && !IDENT.test(c.itemVar)) add(`"${c.itemVar}" is not a valid variable name`);
    c.assignments?.forEach((a) => {
      if (!a.name) add('A variable has no name');
      else if (!IDENT.test(a.name)) add(`"${a.name}" is not a valid variable name`);
    });
    if (node.data.kind === 'trigger.manual' && c.path && !/^[a-z0-9][a-z0-9-]*$/.test(c.path))
      add('Endpoint path may only contain lowercase letters, digits and dashes');
    if (node.data.kind === 'trigger.webhook' && c.path && !/^\/[A-Za-z0-9/_-]+$/.test(c.path))
      add('Webhook path must start with / and contain only letters, digits, -, _ and /');
    if (node.data.kind === 'trigger.schedule' && c.cron && c.cron.trim().split(/\s+/).length !== 6)
      add('Cron needs 6 fields: second minute hour day month weekday');
    if (node.data.kind === 'logic.if' && !(c.conditions && c.conditions.length)) add('Add at least one condition');
    c.conditions?.forEach((x) => !x.left && add('A condition has no value to check'));
    if (node.data.kind === 'http.request' && c.url && !/^https?:\/\/|^\{\{/.test(c.url.trim())) add('URL must start with http:// or https://');

    // Variable references
    const scope = new Set(scopeFor(wf, node.id).map((v) => v.name));
    const unknown = new Set<string>();
    for (const t of templatesIn(c)) {
      for (const p of referencedPaths(t)) {
        const root = p.split('.')[0];
        if (!scope.has(root) && !isBuiltin(root)) unknown.add(root);
      }
    }
    unknown.forEach((u) => add(`Unknown variable {{${u}}}: no earlier step provides it`));

    // Dangling branches are fine (they just end) but a branch node with nothing connected is suspicious.
    if (def.outputs.length > 1 && outgoing(wf.edges, node.id).length === 0) add('None of the branches are connected', 'warning');
  }
  return issues;
}

export function validateProject(workflows: Workflow[], entities: ErdEntity[]): Map<string, Issue[]> {
  const result = new Map<string, Issue[]>();
  const seenPaths = new Map<string, string>();
  const names = new Map<string, string>();
  for (const wf of workflows) {
    const issues = validateWorkflow(wf, entities);
    const t = triggerOf(wf);
    const key = t && (t.data.kind === 'trigger.manual' ? 'm:' + t.data.config.path : t.data.kind === 'trigger.webhook' ? 'w:' + t.data.config.path : null);
    if (t && key && wf.enabled) {
      if (seenPaths.has(key)) issues.push({ nodeId: t.id, level: 'error', message: `Path is already used by "${seenPaths.get(key)}"` });
      else seenPaths.set(key, wf.name);
    }
    const cls = javaClassName(wf.name);
    if (wf.enabled) {
      if (names.has(cls)) issues.push({ nodeId: null, level: 'error', message: `Name clashes with "${names.get(cls)}" in generated code` });
      else names.set(cls, wf.name);
    }
    result.set(wf.id, issues);
  }
  return result;
}

export function javaClassName(name: string): string {
  const base = name
    .replace(/[^A-Za-z0-9]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => w[0].toUpperCase() + w.slice(1))
    .join('');
  const safe = /^[A-Za-z]/.test(base) ? base : 'Wf' + base;
  return (safe || 'Untitled') + 'Workflow';
}

// ───────────────────────── Layout ─────────────────────────

export function layoutNodes(nodes: WFNode[], edges: WFEdge[]): WFNode[] {
  const g = new dagre.graphlib.Graph();
  g.setDefaultEdgeLabel(() => ({}));
  g.setGraph({ rankdir: 'TB', nodesep: 56, ranksep: 72 });
  nodes.forEach((n) => g.setNode(n.id, { width: NODE_W, height: NODE_H }));
  // Order branch edges so "Yes"/"Each"/"Success" land on the left.
  const order = ['next', 'true', 'each', 'ok', 'false', 'done', 'failed'];
  [...edges]
    .sort((a, b) => order.indexOf(a.sourceHandle) - order.indexOf(b.sourceHandle))
    .forEach((e) => g.setEdge(e.source, e.target));
  dagre.layout(g);
  return nodes.map((n) => {
    const p = g.node(n.id);
    return p ? { ...n, position: { x: Math.round(p.x - NODE_W / 2), y: Math.round(p.y - NODE_H / 2) } } : n;
  });
}
