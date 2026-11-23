import type { NodeConfig, ServiceDefinition, StateMachine, Workflow } from './model';
import { scopeFor, type ErdEntity, type ErdRelation } from './graph';
import { stripBraces } from './nodeDefs';
import { defaultBasePath, defaultServiceName, formatEntrySummary } from './defaultCrudService';

const PLACEHOLDER_RE = /\{\{\s*([^{}]+?)\s*\}\}/g;

function mapConfigTemplates(c: NodeConfig, fn: (tpl: string) => string): NodeConfig {
  const next: NodeConfig = { ...c };
  const strKeys = [
    'id',
    'target',
    'dtoVar',
    'returnExpr',
    'left',
    'right',
    'source',
    'list',
    'message',
    'result',
    'url',
    'body',
    'to',
    'subject',
  ] as const;
  for (const k of strKeys) {
    if (typeof next[k] === 'string') {
      next[k] = fn(next[k]!);
    }
  }
  if (next.filters) {
    next.filters = next.filters.map((f) => ({ ...f, value: fn(f.value) }));
  }
  if (next.fields) {
    next.fields = next.fields.map((f) => ({ ...f, value: fn(f.value) }));
  }
  if (next.assignments) {
    next.assignments = next.assignments.map((a) => ({ ...a, value: fn(a.value) }));
  }
  if (next.callArgs) {
    next.callArgs = next.callArgs.map((a) => ({ ...a, value: fn(a.value) }));
  }
  if (next.conditions) {
    next.conditions = next.conditions.map((cond) => ({
      ...cond,
      left: fn(cond.left),
      right: fn(cond.right),
    }));
  }
  if (next.headers) {
    next.headers = next.headers.map((h) => ({ ...h, value: fn(h.value) }));
  }
  return next;
}

function replaceEntityTypeRef(typeStr: string, oldName: string, newName: string): string {
  if (!typeStr) return typeStr;
  return typeStr
    .replace(new RegExp(`\\b${oldName}RequestDto\\b`, 'g'), `${newName}RequestDto`)
    .replace(new RegExp(`\\b${oldName}ResponseDto\\b`, 'g'), `${newName}ResponseDto`)
    .replace(new RegExp(`\\b${oldName}\\b`, 'g'), newName);
}

/** Renames entity-backed ServiceDefinition name, entityName, and default basePath when an ERD entity is renamed. */
export function renameEntityInServices(
  services: ServiceDefinition[],
  oldName: string,
  newName: string,
): { services: ServiceDefinition[]; changes: number } {
  if (!oldName || !newName || oldName === newName) return { services, changes: 0 };
  let changes = 0;
  const oldDefaultName = defaultServiceName(oldName);
  const oldDefaultPath = defaultBasePath(oldName);
  const next = services.map((svc) => {
    if (svc.entityName !== oldName) return svc;
    changes++;
    return {
      ...svc,
      entityName: newName,
      name: svc.name === oldDefaultName ? defaultServiceName(newName) : svc.name,
      basePath: svc.basePath === oldDefaultPath ? defaultBasePath(newName) : svc.basePath,
      updatedAt: new Date().toISOString(),
    };
  });
  return { services: changes > 0 ? next : services, changes };
}

/**
 * Rebinds all references to `oldName` -> `newName` across a workflow's nodes, signature, exposure, and state machines.
 * Returns the updated workflow and the number of references changed.
 */
export function renameEntityInWorkflow(
  wf: Workflow,
  oldName: string,
  newName: string,
  nodeIdFilter?: string | null,
  newBasePath?: string,
): { workflow: Workflow; changes: number } {
  if (!oldName || !newName || oldName === newName) return { workflow: wf, changes: 0 };
  let changes = 0;

  let exposure = wf.exposure;
  if (!nodeIdFilter && exposure?.kind === 'entityEvent' && exposure.eventEntity === oldName) {
    exposure = { ...exposure, eventEntity: newName };
    changes++;
  }

  let params = wf.params;
  if (!nodeIdFilter && params?.length) {
    let paramsChanged = false;
    const nextParams = params.map((p) => {
      const nextType = replaceEntityTypeRef(p.type, oldName, newName);
      if (nextType !== p.type) {
        paramsChanged = true;
        changes++;
        return { ...p, type: nextType };
      }
      return p;
    });
    if (paramsChanged) params = nextParams;
  }

  let returnType = wf.returnType;
  if (!nodeIdFilter && returnType) {
    const nextRet = replaceEntityTypeRef(returnType, oldName, newName);
    if (nextRet !== returnType) {
      returnType = nextRet;
      changes++;
    }
  }

  const nodes = wf.nodes.map((node) => {
    if (nodeIdFilter && node.id !== nodeIdFilter) return node;
    let nextNode = node;
    if (node.data.config.entity === oldName) {
      changes++;
      nextNode = {
        ...nextNode,
        data: {
          ...nextNode.data,
          title: nextNode.data.title.includes(oldName)
            ? nextNode.data.title.replaceAll(oldName, newName)
            : nextNode.data.title,
          config: { ...nextNode.data.config, entity: newName },
        },
      };
    }
    if (!nodeIdFilter && nextNode.data.kind === 'entry.method' && newBasePath && exposure) {
      const summary = formatEntrySummary(exposure, newBasePath, wf.methodName ?? wf.name);
      if (nextNode.data.config.path !== summary) {
        nextNode = {
          ...nextNode,
          data: {
            ...nextNode.data,
            title: summary,
            config: { ...nextNode.data.config, path: summary },
          },
        };
      }
    }
    if (!nodeIdFilter && nextNode.data.kind === 'control.return' && nextNode.data.title.includes(oldName)) {
      nextNode = {
        ...nextNode,
        data: {
          ...nextNode.data,
          title: nextNode.data.title.replaceAll(oldName, newName),
        },
      };
    }
    return nextNode;
  });

  const stateMachines = wf.stateMachines?.map((sm) => {
    if (!nodeIdFilter && sm.entity === oldName) {
      changes++;
      return { ...sm, entity: newName };
    }
    return sm;
  });

  if (changes === 0) return { workflow: wf, changes: 0 };
  return {
    workflow: {
      ...wf,
      ...(params ? { params } : {}),
      ...(returnType !== undefined ? { returnType } : {}),
      ...(exposure ? { exposure } : {}),
      nodes,
      ...(stateMachines ? { stateMachines } : {}),
      updatedAt: new Date().toISOString(),
    },
    changes,
  };
}

export function renameEntityInStateMachines(
  stateMachines: StateMachine[],
  oldName: string,
  newName: string,
): { stateMachines: StateMachine[]; changes: number } {
  if (!oldName || !newName || oldName === newName) return { stateMachines, changes: 0 };
  let changes = 0;
  const next = stateMachines.map((sm) => {
    if (sm.entity === oldName) {
      changes++;
      return { ...sm, entity: newName };
    }
    return sm;
  });
  return { stateMachines: changes > 0 ? next : stateMachines, changes };
}

/**
 * Propagates an attribute rename (`entityName.oldField` -> `entityName.newField`) across:
 * - node configs bound to `entityName` (`filters`, `fields`, `sortField`)
 * - `logic.aggregate` steps whose list variable belongs to `entityName`
 * - `{{var.oldField}}` and `{{var.rel.oldField}}` template references where the resolved entity is `entityName`
 * - state machines targeting `entityName.oldField`
 */
export function renameAttributeInWorkflow(
  wf: Workflow,
  entityName: string,
  oldField: string,
  newField: string,
  entities: ErdEntity[],
): { workflow: Workflow; changes: number } {
  if (!entityName || !oldField || !newField || oldField === newField) return { workflow: wf, changes: 0 };
  let changes = 0;
  const entityMap = new Map(entities.map((e) => [e.name, e]));

  const nodes = wf.nodes.map((node) => {
    let config = node.data.config;
    let touched = false;

    if (config.entity === entityName) {
      if (config.filters?.some((f) => f.field === oldField)) {
        config = {
          ...config,
          filters: config.filters.map((f) => {
            if (f.field === oldField) {
              changes++;
              touched = true;
              return { ...f, field: newField };
            }
            return f;
          }),
        };
      }
      if (config.fields?.some((f) => f.name === oldField)) {
        config = {
          ...config,
          fields: config.fields.map((f) => {
            if (f.name === oldField) {
              changes++;
              touched = true;
              return { ...f, name: newField };
            }
            return f;
          }),
        };
      }
      if (config.sortField === oldField) {
        config = { ...config, sortField: newField };
        changes++;
        touched = true;
      }
    }

    const scope = scopeFor(wf, node.id, entities);
    const scopeMap = new Map(scope.map((v) => [v.name, v]));

    // Aggregate field on a list of `entityName`
    if (node.data.kind === 'logic.aggregate' && config.field === oldField && config.source) {
      const root = stripBraces(config.source).split('.')[0];
      const sv = scopeMap.get(root);
      if (sv?.entity === entityName) {
        config = { ...config, field: newField };
        changes++;
        touched = true;
      }
    }

    // Rewrite template paths like `{{order.oldField}}` or `{{order.customer.oldField}}`
    const rewriteTpl = (tpl: string): string =>
      tpl.replace(PLACEHOLDER_RE, (full, rawPath: string) => {
        const segs = rawPath.trim().split('.').map((s) => s.trim());
        if (segs.length < 2) return full;
        const rootVar = scopeMap.get(segs[0]);
        if (!rootVar?.entity) return full;

        let curEntityName: string | undefined = rootVar.entity;
        let replaced = false;
        const nextSegs = [...segs];
        for (let i = 1; i < nextSegs.length; i++) {
          if (curEntityName === entityName && nextSegs[i] === oldField) {
            nextSegs[i] = newField;
            replaced = true;
            break;
          }
          const curEnt: ErdEntity | undefined = curEntityName ? entityMap.get(curEntityName) : undefined;
          const rel: ErdRelation | undefined = curEnt?.relations?.find((r) => r.fieldName === nextSegs[i]);
          curEntityName = rel?.targetEntity;
        }
        if (!replaced) return full;
        changes++;
        touched = true;
        return `{{${nextSegs.join('.')}}}`;
      });

    const rewritten = mapConfigTemplates(config, rewriteTpl);
    if (!touched) return node;
    return { ...node, data: { ...node.data, config: rewritten } };
  });

  const stateMachines = wf.stateMachines?.map((sm) => {
    if (sm.entity === entityName && sm.field === oldField) {
      changes++;
      return { ...sm, field: newField };
    }
    return sm;
  });

  if (changes === 0) return { workflow: wf, changes: 0 };
  return {
    workflow: { ...wf, nodes, ...(stateMachines ? { stateMachines } : {}), updatedAt: new Date().toISOString() },
    changes,
  };
}

export function renameAttributeInStateMachines(
  stateMachines: StateMachine[],
  entityName: string,
  oldField: string,
  newField: string,
): { stateMachines: StateMachine[]; changes: number } {
  if (!entityName || !oldField || !newField || oldField === newField) return { stateMachines, changes: 0 };
  let changes = 0;
  const next = stateMachines.map((sm) => {
    if (sm.entity === entityName && sm.field === oldField) {
      changes++;
      return { ...sm, field: newField };
    }
    return sm;
  });
  return { stateMachines: changes > 0 ? next : stateMachines, changes };
}
