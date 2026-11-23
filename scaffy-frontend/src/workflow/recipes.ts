import { newId, type NodeConfig, type NodeKind, type StateMachine, type WFEdge, type WFNode, type Workflow } from './model';
import { getNodeDef } from './nodeDefs';
import { layoutNodes, type ErdAttribute, type ErdEntity } from './graph';

export interface EntityRecipe {
  id: string;
  title: string;
  badge: string;
  description: string;
  highlights: string[];
  build: () => { workflow: Workflow; stateMachine?: StateMachine };
}

class RecipeFlow {
  nodes: WFNode[] = [];
  edges: WFEdge[] = [];
  private seq = 0;

  step(kind: NodeKind, title: string, config: Partial<NodeConfig> = {}): string {
    const id = `r${++this.seq}`;
    this.nodes.push({
      id,
      type: 'wf',
      position: { x: 0, y: 0 },
      data: { kind, title, config: { ...getNodeDef(kind).defaults(), ...config } },
      ...(kind.startsWith('trigger.') ? { deletable: false } : {}),
    });
    return id;
  }

  link(from: string, to: string, handle = 'next') {
    this.edges.push({ id: `${from}-${handle}-${to}`, source: from, sourceHandle: handle, target: to, type: 'wf' });
    return this;
  }

  chain(...ids: string[]) {
    for (let i = 0; i < ids.length - 1; i++) this.link(ids[i], ids[i + 1]);
    return this;
  }

  done(name: string, description: string, stateMachines?: StateMachine[]): Workflow {
    const now = new Date().toISOString();
    return {
      id: 'recipe',
      name,
      description,
      enabled: true,
      nodes: layoutNodes(this.nodes, this.edges),
      edges: this.edges,
      ...(stateMachines?.length ? { stateMachines } : {}),
      createdAt: now,
      updatedAt: now,
    };
  }
}

const kebab = (s: string) =>
  s.replace(/([a-z0-9])([A-Z])/g, '$1-$2').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '').toLowerCase() || 'entity';

const camel = (s: string) => (s ? s.charAt(0).toLowerCase() + s.slice(1) : 'record');

const withArticle = (word: string) => (/^[aeiou]/i.test(word.trim()) ? `an ${word}` : `a ${word}`);

function findEmailPath(entity: ErdEntity, allEntities: ErdEntity[]): { path: string; label: string } | null {
  const direct = entity.attributes.find(
    (a) => a.type === 'String' && (a.validation?.email || a.name.toLowerCase().includes('email')),
  );
  if (direct) return { path: `record.${direct.name}`, label: direct.name };

  for (const rel of entity.relations ?? []) {
    if (rel.isCollection) continue;
    const target = allEntities.find((e) => e.name === rel.targetEntity);
    const relEmail = target?.attributes.find(
      (a) => a.type === 'String' && (a.validation?.email || a.name.toLowerCase().includes('email')),
    );
    if (relEmail) return { path: `record.${rel.fieldName}.${relEmail.name}`, label: `${rel.fieldName}.${relEmail.name}` };
  }
  return null;
}

function findNameAttr(entity: ErdEntity): ErdAttribute | undefined {
  return entity.attributes.find(
    (a) =>
      a.type === 'String' &&
      !a.primaryKey &&
      /(name|title|subject|label|code)/i.test(a.name),
  );
}

function findDateAttr(entity: ErdEntity): ErdAttribute | undefined {
  return entity.attributes.find((a) => a.type === 'LocalDateTime' || a.type === 'LocalDate');
}

function findFirstUpdatableAttr(entity: ErdEntity): ErdAttribute | undefined {
  return (
    entity.attributes.find((a) => !a.primaryKey && a.type === 'Enum') ??
    entity.attributes.find((a) => !a.primaryKey && a.type === 'Boolean') ??
    entity.attributes.find((a) => !a.primaryKey)
  );
}

/**
 * Generates tailored, ready-to-run workflow recipes directly from an ERD entity's schema
 * (attributes, enums, dates, and relationships).
 */
export function buildEntityRecipes(entity: ErdEntity, allEntities: ErdEntity[]): EntityRecipe[] {
  const recipes: EntityRecipe[] = [];
  const entName = entity.name;
  const slug = kebab(entName);
  const varName = camel(entName);
  const pk = entity.attributes.find((a) => a.primaryKey)?.name ?? 'id';
  const emailInfo = findEmailPath(entity, allEntities);
  const nameAttr = findNameAttr(entity);
  const enumAttrs = entity.attributes.filter((a) => a.type === 'Enum' && (a.enumValues?.length ?? 0) >= 2);
  const dateAttr = findDateAttr(entity);
  const updatableAttr = findFirstUpdatableAttr(entity);

  // 1. On <Entity> created -> validate & notify
  recipes.push({
    id: `recipe-created-${slug}`,
    title: `On ${entName} created → validate & notify`,
    badge: 'Record event',
    description: emailInfo
      ? `When ${withArticle(entName)} is created, checks ${emailInfo.label} and sends a confirmation email automatically.`
      : `When ${withArticle(entName)} is created, validates key fields and notifies operations by email.`,
    highlights: [
      `On ${entName} created`,
      emailInfo ? `Uses {{${emailInfo.path}}}` : 'Email alert',
      'If/else guard',
    ],
    build: () => {
      const f = new RecipeFlow();
      const t = f.step('trigger.entity', `${entName} created`, { entity: entName, event: 'created' });
      const checkField = emailInfo ? `{{${emailInfo.path}}}` : nameAttr ? `{{record.${nameAttr.name}}}` : `{{record.${pk}}}`;
      const guard = f.step('logic.if', emailInfo ? 'Has recipient email?' : `Has ${nameAttr?.name ?? pk}?`, {
        match: 'all',
        conditions: [{ left: checkField, op: 'isNotNull', right: '' }],
      });
      const toAddr = emailInfo ? `{{${emailInfo.path}}}` : 'ops@example.com';
      const displayRef = nameAttr ? `{{record.${nameAttr.name}}}` : `#{{record.${pk}}}`;
      const mail = f.step('notify.email', `Notify about ${entName}`, {
        to: toAddr,
        subject: `${entName} ${displayRef} created`,
        body: `A new ${entName} (${displayRef}) was just created.`,
      });
      f.chain(t, guard);
      f.link(guard, mail, 'true');
      return {
        workflow: f.done(
          `On ${entName} created`,
          `Validates new ${entName} records and sends a notification email.`,
        ),
      };
    },
  });

  // 2. <Entity>.<enumField> lifecycle transition API (one recipe per Enum field)
  for (const enumAttr of enumAttrs) {
    const states = enumAttr.enumValues!;
    const fieldSlug = kebab(enumAttr.name);
    const smName = `${entName} ${enumAttr.name.charAt(0).toUpperCase() + enumAttr.name.slice(1)}`;
    const nextState = states[1] ?? states[0];

    recipes.push({
      id: `recipe-lifecycle-${slug}-${fieldSlug}`,
      title: `${entName}.${enumAttr.name} lifecycle transition API`,
      badge: 'State machine',
      description: `Creates a ${states.join(' → ')} state machine and exposes POST /api/workflows/transition-${slug}-${fieldSlug} to move records safely.`,
      highlights: ['Pre-built state machine', `POST /api/workflows/transition-${slug}-${fieldSlug}`, `${states.length} states`],
      build: () => {
        const sm: StateMachine = {
          id: newId('sm'),
          name: smName,
          entity: entName,
          field: enumAttr.name,
          states: [...states],
          initialState: states[0],
          transitions: states.slice(0, -1).map((from, i) => ({ from, to: states[i + 1] })),
        };
        const f = new RecipeFlow();
        const t = f.step('trigger.manual', `Transition ${entName} ${enumAttr.name}`, {
          path: `transition-${slug}-${fieldSlug}`,
        });
        const find = f.step('data.find', `Load ${entName}`, {
          entity: entName,
          mode: 'byId',
          id: `{{input.${pk}}}`,
          output: varName,
        });
        const exists = f.step('logic.if', `${entName} found?`, {
          match: 'all',
          conditions: [{ left: `{{${varName}}}`, op: 'isNotNull', right: '' }],
        });
        const notFound = f.step('control.stop', `${entName} not found`, {
          outcome: 'error',
          message: `${entName} {{input.${pk}}} does not exist`,
        });
        const transition = f.step('state.transition', `Advance ${enumAttr.name}`, {
          stateMachineId: sm.id,
          target: `{{${varName}}}`,
          toState: nextState,
        });
        const ok = f.step('control.stop', 'Return updated record', {
          outcome: 'success',
          message: `${entName} transitioned to ${nextState}`,
          result: `{{${varName}}}`,
        });
        const rejected = f.step('control.stop', 'Reject invalid transition', {
          outcome: 'error',
          message: `Cannot transition ${entName} from {{${varName}.${enumAttr.name}}} to ${nextState}`,
        });
        f.chain(t, find, exists);
        f.link(exists, transition, 'true').link(exists, notFound, 'false');
        f.link(transition, ok, 'ok').link(transition, rejected, 'failed');
        return {
          workflow: f.done(
            `Transition ${entName} ${enumAttr.name}`,
            `Enforces valid ${entName}.${enumAttr.name} state transitions via REST API.`,
            [sm],
          ),
          stateMachine: sm,
        };
      },
    });
  }

  // 3. Scheduled <Entity> cleanup / reminder (auto-appears with date/status field)
  if (dateAttr || enumAttrs.length > 0) {
    const statusAttr = enumAttrs[0];
    const filters: NonNullable<NodeConfig['filters']> = [];
    if (statusAttr) {
      filters.push({ field: statusAttr.name, op: 'eq', value: statusAttr.enumValues![0] });
    }
    if (dateAttr) {
      filters.push({
        field: dateAttr.name,
        op: 'lt',
        value: dateAttr.type === 'LocalDate' ? '{{today}}' : '{{now-7d}}',
      });
    }

    recipes.push({
      id: `recipe-scheduled-${slug}`,
      title: `Scheduled ${entName} digest & cleanup`,
      badge: 'Schedule',
      description: `Runs daily at 09:00 to find ${statusAttr ? `${statusAttr.enumValues![0]} ` : ''}${entName} records${dateAttr ? ` older than 7 days` : ''}, count them, and email a digest.`,
      highlights: ['Cron 09:00 daily', 'Filtered query', 'Count & alert'],
      build: () => {
        const f = new RecipeFlow();
        const t = f.step('trigger.schedule', 'Every day at 09:00', { cron: '0 0 9 * * *' });
        const find = f.step('data.find', `Find matching ${entName}s`, {
          entity: entName,
          mode: 'list',
          filters,
          limit: 200,
          output: 'items',
        });
        const count = f.step('logic.aggregate', `Count ${entName}s`, {
          source: '{{items}}',
          aggOp: 'count',
          output: 'total',
        });
        const any = f.step('logic.if', 'Any found?', {
          match: 'all',
          conditions: [{ left: '{{total}}', op: 'gt', right: '0' }],
        });
        const mail = f.step('notify.email', 'Email daily summary', {
          to: 'ops@example.com',
          subject: `${entName} digest ({{today}}): {{total}} record(s)`,
          body: `Found {{total}} ${entName} record(s) requiring attention.`,
        });
        f.chain(t, find, count, any);
        f.link(any, mail, 'true');
        return {
          workflow: f.done(
            `Daily ${entName} digest`,
            `Collects matching ${entName} records every morning and emails a summary.`,
          ),
        };
      },
    });
  }

  // 4. Custom API action on <Entity>
  recipes.push({
    id: `recipe-api-${slug}`,
    title: `Custom API action on ${entName}`,
    badge: 'API call',
    description: `Exposes POST /api/workflows/update-${slug} to load ${withArticle(entName)} by ID, guard existence, update it, and return the result.`,
    highlights: ['Find by ID', 'Existence guard', 'Update & return'],
    build: () => {
      const f = new RecipeFlow();
      const t = f.step('trigger.manual', `Update ${entName} API`, { path: `update-${slug}` });
      const find = f.step('data.find', `Find ${entName} by ID`, {
        entity: entName,
        mode: 'byId',
        id: `{{input.${pk}}}`,
        output: varName,
      });
      const exists = f.step('logic.if', `${entName} exists?`, {
        match: 'all',
        conditions: [{ left: `{{${varName}}}`, op: 'isNotNull', right: '' }],
      });
      const notFound = f.step('control.stop', 'Not found', {
        outcome: 'error',
        message: `${entName} {{input.${pk}}} not found`,
      });
      const defaultFieldVal = updatableAttr
        ? updatableAttr.type === 'Enum'
          ? updatableAttr.enumValues?.[1] ?? updatableAttr.enumValues?.[0] ?? ''
          : updatableAttr.type === 'Boolean'
            ? 'true'
            : `{{input.${updatableAttr.name}}}`
        : '';
      const update = f.step('data.update', `Update ${entName}`, {
        entity: entName,
        target: `{{${varName}}}`,
        fields: updatableAttr ? [{ name: updatableAttr.name, value: defaultFieldVal }] : [],
      });
      const done = f.step('control.stop', `Return ${entName}`, {
        outcome: 'success',
        message: `${entName} updated`,
        result: `{{${varName}}}`,
      });
      f.chain(t, find, exists);
      f.link(exists, update, 'true').link(exists, notFound, 'false');
      f.chain(update, done);
      return {
        workflow: f.done(
          `Update ${entName} action`,
          `Loads ${withArticle(entName)} by ID, updates fields inside a transaction, and returns it.`,
        ),
      };
    },
  });

  return recipes;
}
