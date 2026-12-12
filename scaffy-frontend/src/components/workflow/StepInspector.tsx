import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, ArrowUpRight, Braces, Check, Code2, Copy, Database, Plus, Trash2, X } from 'lucide-react';
import type {
  CustomDtoField,
  ExposureKind,
  HttpMethod,
  MethodParam,
  NodeConfig,
  OperationExposure,
  WFNode,
  Workflow,
} from '../../workflow/model';
import {
  CATEGORY_META,
  FILTER_OPS,
  NODE_DEFS,
  describeCron,
  getNodeDef,
  isTrigger,
  opTakesValue,
  stripBraces,
  type FieldDef,
} from '../../workflow/nodeDefs';
import {
  analyzeStepEntities,
  assignableRelations,
  scopeFor,
  type ErdAttribute,
  type ErdEntity,
  type Issue,
  type ScopeVar,
} from '../../workflow/graph';
import { generateServiceStepSnippet } from '../../workflow/codegen/springServicePreview';
import useWorkflowStore, {
  collectStateMachines,
  useActiveService,
  useActiveWorkflow,
} from '../../store/useWorkflowStore';
import { useDiagramStore } from '../../store/useDiagramStore';
import { CodeHighlight } from './CodeHighlight';
import { IssueQuickFixBar } from './IssueQuickFixBar';
import { ICONS, useWorkflowUi } from './shared';

// ───────────────────────── Variable-aware input ─────────────────────────

interface VarOption {
  path: string;
  label: string;
  hint: string;
  typeBadge: string;
}

function shapeBadge(v: ScopeVar): string {
  switch (v.shape) {
    case 'record':
      return v.entity || 'Record';
    case 'list':
      return v.entity ? `List<${v.entity}>` : 'List';
    case 'object':
      return 'JSON';
    case 'response':
      return 'HTTP';
    case 'builtin':
      return 'Built-in';
    default:
      return 'Value';
  }
}

function varOptions(scope: ScopeVar[], entities: ErdEntity[]): VarOption[] {
  const out: VarOption[] = [];
  const entityMap = new Map(entities.map((e) => [e.name, e]));
  for (const v of scope) {
    out.push({ path: v.name, label: v.name, hint: v.description, typeBadge: shapeBadge(v) });
    const ent = v.entity ? entityMap.get(v.entity) : undefined;
    if (ent && v.shape === 'record') {
      ent.attributes.forEach((a) =>
        out.push({
          path: `${v.name}.${a.name}`,
          label: `${v.name}.${a.name}`,
          hint: a.type === 'Enum' && a.enumValues?.length ? a.enumValues.join(' | ') : `${ent.name}.${a.name}`,
          typeBadge: a.type,
        }),
      );
      // Expose related entities (`{{order.customer.email}}`, `{{order.items}}`)
      for (const rel of ent.relations ?? []) {
        if (rel.isCollection) {
          out.push({
            path: `${v.name}.${rel.fieldName}`,
            label: `${v.name}.${rel.fieldName}`,
            hint: `Related ${rel.targetEntity} list`,
            typeBadge: `List<${rel.targetEntity}>`,
          });
          out.push({
            path: `${v.name}.${rel.fieldName}.size`,
            label: `${v.name}.${rel.fieldName}.size`,
            hint: `Count of ${rel.fieldName}`,
            typeBadge: 'Integer',
          });
        } else {
          out.push({
            path: `${v.name}.${rel.fieldName}`,
            label: `${v.name}.${rel.fieldName}`,
            hint: `Related ${rel.targetEntity}`,
            typeBadge: rel.targetEntity,
          });
          const targetEnt = entityMap.get(rel.targetEntity);
          targetEnt?.attributes.forEach((a) =>
            out.push({
              path: `${v.name}.${rel.fieldName}.${a.name}`,
              label: `${v.name}.${rel.fieldName}.${a.name}`,
              hint: a.type === 'Enum' && a.enumValues?.length ? a.enumValues.join(' | ') : `${targetEnt.name}.${a.name}`,
              typeBadge: a.type,
            }),
          );
        }
      }
    }
    if (v.shape === 'list') {
      out.push({ path: `${v.name}.size`, label: `${v.name}.size`, hint: 'Number of items', typeBadge: 'Integer' });
    }
    if (v.shape === 'response') {
      out.push({ path: `${v.name}.status`, label: `${v.name}.status`, hint: 'HTTP status code', typeBadge: 'Integer' });
      out.push({ path: `${v.name}.body`, label: `${v.name}.body`, hint: 'Parsed response body', typeBadge: 'JSON' });
    }
  }
  return out;
}

/** Resolve a template expression like `{{record.status}}` or `{{order.customer.tier}}` back to its ERD attribute. */
function resolveTemplateAttr(
  expr: string | undefined,
  scope: ScopeVar[],
  entities: ErdEntity[],
): ErdAttribute | undefined {
  if (!expr) return undefined;
  const cleaned = stripBraces(expr).trim();
  const parts = cleaned.split('.').filter(Boolean);
  if (parts.length < 2) return undefined;
  const sv = scope.find((v) => v.name === parts[0]);
  if (!sv?.entity) return undefined;
  const entityMap = new Map(entities.map((e) => [e.name, e]));
  let curEnt = entityMap.get(sv.entity);
  for (let i = 1; i < parts.length - 1; i++) {
    const rel = curEnt?.relations?.find((r) => r.fieldName === parts[i] && !r.isCollection);
    curEnt = rel ? entityMap.get(rel.targetEntity) : undefined;
  }
  return curEnt?.attributes.find((a) => a.name === parts[parts.length - 1]);
}

const VarMenu: React.FC<{ anchor: DOMRect; options: VarOption[]; onPick: (p: string) => void; onClose: () => void }> = ({
  anchor,
  options,
  onPick,
  onClose,
}) => {
  const ref = useRef<HTMLDivElement>(null);
  const [q, setQ] = useState('');
  useEffect(() => {
    const h = (e: PointerEvent) => {
      if (e.target instanceof Node && ref.current && !ref.current.contains(e.target)) onClose();
    };
    window.addEventListener('pointerdown', h, true);
    return () => window.removeEventListener('pointerdown', h, true);
  }, [onClose]);
  const list = options.filter(
    (o) =>
      o.label.toLowerCase().includes(q.toLowerCase()) ||
      o.typeBadge.toLowerCase().includes(q.toLowerCase()) ||
      o.hint.toLowerCase().includes(q.toLowerCase()),
  );
  const menuW = 296;
  const left = Math.max(8, Math.min(anchor.right - menuW, window.innerWidth - menuW - 8));
  const top = anchor.bottom + 270 > window.innerHeight ? Math.max(8, anchor.top - 270) : anchor.bottom + 4;
  return createPortal(
    <div
      ref={ref}
      className="fixed z-[110] overflow-hidden rounded-lg border border-border bg-surface shadow-2xl"
      style={{ left, top, width: menuW }}
    >
      <input
        autoFocus
        value={q}
        onChange={(e) => setQ(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') onClose();
          if (e.key === 'Enter' && list[0]) onPick(list[0].path);
        }}
        placeholder="Insert variable…"
        aria-label="Search variables"
        className="w-full border-b border-border bg-transparent px-3 py-2 text-sm text-content outline-none placeholder:text-subtle"
      />
      <div className="scroll-thin max-h-56 overflow-y-auto py-1">
        {list.length === 0 && (
          <div className="px-3 py-3 text-xs text-muted">No variables available here yet. Earlier steps create them.</div>
        )}
        {list.map((o) => (
          <button
            key={o.path}
            type="button"
            onClick={() => onPick(o.path)}
            className="flex w-full items-center justify-between gap-2 px-3 py-1.5 text-left hover:bg-surface-hover"
          >
            <code className="shrink-0 whitespace-nowrap text-xs text-content">{o.label}</code>
            <span className="min-w-0 truncate text-[0.65rem] text-subtle">{o.hint}</span>
            <span className="shrink-0 rounded border border-border bg-surface-2 px-1.5 py-0.5 font-mono text-[0.6rem] font-medium text-muted">
              {o.typeBadge}
            </span>
          </button>
        ))}
      </div>
    </div>,
    document.body,
  );
};

interface VarInputProps {
  value: string;
  onChange: (v: string) => void;
  options: VarOption[];
  placeholder?: string;
  multiline?: boolean;
  ariaLabel: string;
}

const VarInput: React.FC<VarInputProps> = ({ value, onChange, options, placeholder, multiline, ariaLabel }) => {
  const ref = useRef<HTMLInputElement & HTMLTextAreaElement>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const [menu, setMenu] = useState<DOMRect | null>(null);
  const insert = (path: string) => {
    const el = ref.current;
    const token = `{{${path}}}`;
    const start = el?.selectionStart ?? value.length;
    const end = el?.selectionEnd ?? value.length;
    const next = value.slice(0, start) + token + value.slice(end);
    onChange(next);
    setMenu(null);
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(start + token.length, start + token.length);
    });
  };
  const common = {
    ref,
    value,
    placeholder,
    'aria-label': ariaLabel,
    onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => onChange(e.target.value),
    className: `input !pr-8 font-mono !text-xs ${multiline ? 'min-h-[84px] resize-y' : ''}`,
  };
  return (
    <div className="relative">
      {multiline ? <textarea {...common} /> : <input {...common} />}
      <button
        ref={btn}
        type="button"
        title="Insert variable"
        aria-label={`Insert variable into ${ariaLabel}`}
        onClick={() => setMenu(btn.current!.getBoundingClientRect())}
        className="absolute right-1 top-1 rounded p-1 text-subtle hover:bg-surface-hover hover:text-accent"
      >
        <Braces size={13} aria-hidden="true" />
      </button>
      {menu && <VarMenu anchor={menu} options={options} onPick={insert} onClose={() => setMenu(null)} />}
    </div>
  );
};

// ───────────────────────── Field editors ─────────────────────────

const RowButton: React.FC<{ onClick: () => void; label: string }> = ({ onClick, label }) => (
  <button
    type="button"
    onClick={onClick}
    aria-label={label}
    title={label}
    className="shrink-0 rounded p-1.5 text-subtle hover:bg-danger/10 hover:text-danger"
  >
    <Trash2 size={13} aria-hidden="true" />
  </button>
);

const AddRow: React.FC<{ onClick: () => void; children: React.ReactNode }> = ({ onClick, children }) => (
  <button type="button" onClick={onClick} className="btn btn-ghost btn-sm !px-1.5 text-accent">
    <Plus size={13} aria-hidden="true" />
    {children}
  </button>
);

interface EditorProps {
  field: FieldDef;
  nodeKind: WFNode['data']['kind'];
  config: NodeConfig;
  set: (patch: Partial<NodeConfig>) => void;
  entities: ErdEntity[];
  scope: ScopeVar[];
  vars: VarOption[];
  stateMachines?: import('../../workflow/model').StateMachine[];
}

function FieldEditor({ field, nodeKind, config, set, entities, scope, vars, stateMachines = [] }: EditorProps) {
  const v = config[field.key];
  const entityName = (field.entityKey ? config[field.entityKey] : config.entity) as string | undefined;
  const entity = entities.find((e) => e.name === entityName);
  const attrs = entity?.attributes ?? [];
  const rels = assignableRelations(entity);
  const id = `f-${String(field.key)}`;

  switch (field.type) {
    case 'text':
    case 'textarea':
      return field.template || field.type === 'textarea' ? (
        <VarInput
          ariaLabel={field.label}
          value={(v as string) ?? ''}
          onChange={(x) => set({ [field.key]: x })}
          options={vars}
          placeholder={field.placeholder}
          multiline={field.type === 'textarea'}
        />
      ) : (
        <input
          id={id}
          className="input"
          value={(v as string) ?? ''}
          placeholder={field.placeholder}
          onChange={(e) => set({ [field.key]: e.target.value })}
        />
      );
    case 'number':
      return (
        <input
          id={id}
          type="number"
          min={1}
          className="input"
          value={v === undefined || v === null ? '' : String(v)}
          placeholder={field.placeholder}
          onChange={(e) => set({ [field.key]: e.target.value === '' ? undefined : Number(e.target.value) })}
        />
      );
    case 'select':
      return (
        <select
          id={id}
          className="select"
          value={(v as string) ?? field.options?.[0]?.value}
          onChange={(e) => set({ [field.key]: e.target.value })}
        >
          {field.options?.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      );
    case 'entity':
      return (
        <>
          <select
            id={id}
            className="select"
            value={(v as string) ?? ''}
            onChange={(e) =>
              set({
                [field.key]: e.target.value,
                ...(config.filters ? { filters: [] } : {}),
                ...(config.fields ? { fields: [] } : {}),
                ...(config.sortField !== undefined ? { sortField: '' } : {}),
              })
            }
          >
            <option value="">Select an entity…</option>
            {v && !entity && <option value={v as string}>{v as string} (missing)</option>}
            {entities.map((e) => (
              <option key={e.name} value={e.name}>
                {e.name}
              </option>
            ))}
          </select>
          {entities.length === 0 && (
            <p className="mt-1 text-xs text-warning">Your ERD has no entities yet. Add them in the ERD Designer tab.</p>
          )}
        </>
      );
    case 'entityField':
      return (
        <select
          id={id}
          className="select"
          value={(v as string) ?? ''}
          onChange={(e) => set({ [field.key]: e.target.value })}
          disabled={!entity}
        >
          <option value="">{entity ? 'None' : 'Select an entity first'}</option>
          {attrs.map((a) => (
            <option key={a.name} value={a.name}>
              {a.name} · {a.type}
            </option>
          ))}
        </select>
      );
    case 'stateMachine':
      return (
        <select
          id={id}
          className="select"
          value={(v as string) ?? ''}
          onChange={(e) => set({ [field.key]: e.target.value, toState: '' })}
        >
          <option value="">Select a state machine…</option>
          {stateMachines.map((sm) => (
            <option key={sm.id} value={sm.id}>
              {sm.name}
            </option>
          ))}
        </select>
      );
    case 'stateMachineState': {
      const smId = field.stateMachineKey ? (config[field.stateMachineKey] as string) : undefined;
      const sm = stateMachines.find((m) => m.id === smId);
      const states = sm?.states ?? [];
      return (
        <select
          id={id}
          className="select"
          value={(v as string) ?? ''}
          onChange={(e) => set({ [field.key]: e.target.value })}
          disabled={!sm}
        >
          <option value="">{sm ? 'Select a state…' : 'Select a state machine first'}</option>
          {states.map((state) => (
            <option key={state} value={state}>
              {state}
            </option>
          ))}
        </select>
      );
    }
    case 'filters': {
      const list = config.filters ?? [];
      const upd = (i: number, p: Partial<(typeof list)[number]>) =>
        set({ filters: list.map((f, j) => (j === i ? { ...f, ...p } : f)) });
      return (
        <div className="space-y-2">
          {list.length === 0 && <p className="text-xs text-muted">No filters: every record matches.</p>}
          {list.map((f, i) => (
            <div key={i} className="space-y-1.5 rounded-md border border-border bg-surface-2/50 p-2">
              <div className="flex gap-1.5">
                <select
                  aria-label="Filter field"
                  className="select !py-1.5 !text-xs"
                  value={f.field}
                  onChange={(e) => upd(i, { field: e.target.value })}
                >
                  <option value="">Field…</option>
                  {attrs.map((a) => (
                    <option key={a.name} value={a.name}>
                      {a.name}
                    </option>
                  ))}
                </select>
                <select
                  aria-label="Filter operator"
                  className="select !w-28 !py-1.5 !text-xs"
                  value={f.op}
                  onChange={(e) => upd(i, { op: e.target.value as typeof f.op })}
                >
                  {FILTER_OPS.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </select>
                <RowButton label="Remove filter" onClick={() => set({ filters: list.filter((_, j) => j !== i) })} />
              </div>
              {opTakesValue(f.op) && (
                <EnumAwareValue
                  attr={attrs.find((a) => a.name === f.field)}
                  value={f.value}
                  onChange={(x) => upd(i, { value: x })}
                  vars={vars}
                />
              )}
            </div>
          ))}
          <AddRow onClick={() => set({ filters: [...list, { field: '', op: 'eq', value: '' }] })}>Add filter</AddRow>
        </div>
      );
    }
    case 'assignments': {
      const key = field.key as 'fields' | 'assignments';
      const list = (config[key] as { name: string; value: string }[]) ?? [];
      const upd = (i: number, p: Partial<{ name: string; value: string }>) =>
        set({ [key]: list.map((f, j) => (j === i ? { ...f, ...p } : f)) });
      const byEntity = !!field.entityKey;
      const used = new Set(list.map((l) => l.name));
      const isCreate = nodeKind === 'data.create';
      const missingRequired =
        byEntity && isCreate && entity
          ? attrs.filter(
              (a) =>
                !a.primaryKey &&
                (a.nullable === false || a.validation?.required) &&
                !a.defaultValue &&
                !used.has(a.name),
            )
          : [];
      return (
        <div className="space-y-2">
          {missingRequired.length > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-1.5 rounded-md border border-warning/35 bg-warning/8 px-2.5 py-1.5 text-[0.68rem]">
              <span className="text-muted">
                Missing required: <strong className="text-content">{missingRequired.map((a) => a.name).join(', ')}</strong>
              </span>
              <button
                type="button"
                onClick={() =>
                  set({
                    [key]: [
                      ...list,
                      ...missingRequired.map((a) => ({
                        name: a.name,
                        value:
                          a.type === 'Enum' && a.enumValues?.length
                            ? a.enumValues[0]
                            : a.type === 'LocalDateTime'
                              ? '{{now}}'
                              : a.type === 'LocalDate'
                                ? '{{today}}'
                                : '',
                      })),
                    ],
                  })
                }
                className="shrink-0 font-medium text-accent hover:underline"
              >
                + Add required ({missingRequired.length})
              </button>
            </div>
          )}
          {list.map((f, i) => {
            const matchedAttr = byEntity ? attrs.find((a) => a.name === f.name) : undefined;
            const matchedRel = byEntity ? rels.find((r) => r.fieldName === f.name) : undefined;
            const isRequired = matchedAttr && !matchedAttr.primaryKey && (matchedAttr.nullable === false || matchedAttr.validation?.required);
            return (
              <div key={i} className="space-y-1.5 rounded-md border border-border bg-surface-2/50 p-2">
                <div className="flex gap-1.5">
                  {byEntity ? (
                    <select
                      aria-label="Field"
                      className="select !py-1.5 !text-xs"
                      value={f.name}
                      onChange={(e) => upd(i, { name: e.target.value })}
                    >
                      <option value="">Field…</option>
                      {f.name && !matchedAttr && !matchedRel && (
                        <option value={f.name}>{f.name} (missing)</option>
                      )}
                      <optgroup label="Attributes">
                        {attrs.map((a) => (
                          <option key={a.name} value={a.name} disabled={used.has(a.name) && a.name !== f.name}>
                            {a.name} · {a.type}
                            {a.primaryKey ? ' (PK)' : a.nullable === false || a.validation?.required ? ' *' : ''}
                          </option>
                        ))}
                      </optgroup>
                      {rels.length > 0 && (
                        <optgroup label="Relationships">
                          {rels.map((r) => (
                            <option
                              key={`rel:${r.fieldName}`}
                              value={r.fieldName}
                              disabled={used.has(r.fieldName) && r.fieldName !== f.name}
                            >
                              {r.fieldName} → {r.targetEntity} ({r.type === 'MANY_TO_ONE' ? 'N:1' : '1:1'})
                            </option>
                          ))}
                        </optgroup>
                      )}
                    </select>
                  ) : (
                    <input
                      aria-label="Variable name"
                      className="input !py-1.5 font-mono !text-xs"
                      value={f.name}
                      placeholder="name"
                      onChange={(e) => upd(i, { name: e.target.value })}
                    />
                  )}
                  <RowButton label="Remove" onClick={() => set({ [key]: list.filter((_, j) => j !== i) })} />
                </div>

                {byEntity && (matchedAttr || matchedRel) && (
                  <div className="flex flex-wrap items-center gap-1 text-[0.6rem]">
                    {matchedAttr?.primaryKey && (
                      <span className="rounded bg-accent/15 px-1.5 py-0.5 font-semibold text-accent">PK</span>
                    )}
                    {isRequired && (
                      <span className="rounded bg-danger/12 px-1.5 py-0.5 font-semibold text-danger">Required</span>
                    )}
                    {matchedAttr && !matchedAttr.primaryKey && !isRequired && (
                      <span className="rounded bg-surface-3 px-1.5 py-0.5 text-subtle">Nullable</span>
                    )}
                    {matchedAttr?.unique && !matchedAttr.primaryKey && (
                      <span className="rounded bg-surface-3 px-1.5 py-0.5 text-muted">Unique</span>
                    )}
                    {matchedRel && (
                      <span className="rounded bg-indigo-500/12 px-1.5 py-0.5 font-medium text-indigo-500">
                        Relation → {matchedRel.targetEntity}
                      </span>
                    )}
                  </div>
                )}

                <EnumAwareValue
                  attr={matchedAttr}
                  value={f.value}
                  onChange={(x) => upd(i, { value: x })}
                  vars={vars}
                  placeholder={
                    matchedRel
                      ? `{{${matchedRel.targetEntity.charAt(0).toLowerCase() + matchedRel.targetEntity.slice(1)}}}`
                      : undefined
                  }
                />
              </div>
            );
          })}
          {byEntity && !entity ? (
            <p className="text-xs text-muted">Select an entity first.</p>
          ) : (
            <AddRow onClick={() => set({ [key]: [...list, { name: '', value: '' }] })}>
              {byEntity ? 'Set a field' : 'Add variable'}
            </AddRow>
          )}
        </div>
      );
    }
    case 'conditions': {
      const list = config.conditions ?? [];
      const upd = (i: number, p: Partial<(typeof list)[number]>) =>
        set({ conditions: list.map((f, j) => (j === i ? { ...f, ...p } : f)) });
      return (
        <div className="space-y-2">
          {list.map((c, i) => {
            const leftAttr = resolveTemplateAttr(c.left, scope, entities);
            return (
              <div key={i} className="space-y-1.5 rounded-md border border-border bg-surface-2/50 p-2">
                <div className="flex items-start gap-1.5">
                  <div className="flex-1">
                    <VarInput
                      ariaLabel="Value to check"
                      value={c.left}
                      onChange={(x) => upd(i, { left: x })}
                      options={vars}
                      placeholder="{{record.status}}"
                    />
                  </div>
                  <RowButton
                    label="Remove condition"
                    onClick={() => set({ conditions: list.filter((_, j) => j !== i) })}
                  />
                </div>
                <div className="flex gap-1.5">
                  <select
                    aria-label="Operator"
                    className="select !w-28 !py-1.5 !text-xs"
                    value={c.op}
                    onChange={(e) => upd(i, { op: e.target.value as typeof c.op })}
                  >
                    {FILTER_OPS.map((o) => (
                      <option key={o.value} value={o.value}>
                        {o.label}
                      </option>
                    ))}
                  </select>
                  {opTakesValue(c.op) && (
                    <div className="min-w-0 flex-1">
                      <EnumAwareValue
                        attr={leftAttr}
                        value={c.right}
                        onChange={(x) => upd(i, { right: x })}
                        vars={vars}
                        ariaLabel="Compare with"
                        placeholder="PAID"
                      />
                    </div>
                  )}
                </div>
              </div>
            );
          })}
          <AddRow onClick={() => set({ conditions: [...list, { left: '', op: 'eq', right: '' }] })}>
            Add condition
          </AddRow>
        </div>
      );
    }
    case 'headers': {
      const list = config.headers ?? [];
      const upd = (i: number, p: Partial<(typeof list)[number]>) =>
        set({ headers: list.map((f, j) => (j === i ? { ...f, ...p } : f)) });
      return (
        <div className="space-y-2">
          {list.map((h, i) => (
            <div key={i} className="flex gap-1.5">
              <input
                aria-label="Header name"
                className="input !w-32 !py-1.5 !text-xs"
                value={h.name}
                placeholder="Authorization"
                onChange={(e) => upd(i, { name: e.target.value })}
              />
              <div className="flex-1">
                <VarInput
                  ariaLabel="Header value"
                  value={h.value}
                  onChange={(x) => upd(i, { value: x })}
                  options={vars}
                  placeholder="Bearer …"
                />
              </div>
              <RowButton label="Remove header" onClick={() => set({ headers: list.filter((_, j) => j !== i) })} />
            </div>
          ))}
          <AddRow onClick={() => set({ headers: [...list, { name: '', value: '' }] })}>Add header</AddRow>
        </div>
      );
    }
    case 'checkbox':
      return (
        <label className="flex cursor-pointer items-center gap-2 text-xs text-content">
          <input
            id={id}
            type="checkbox"
            checked={Boolean(v)}
            onChange={(e) => set({ [field.key]: e.target.checked })}
            className="h-3.5 w-3.5 rounded border-border accent-accent"
          />
          <span>{field.help || field.label}</span>
        </label>
      );
    case 'serviceCall':
      return <ServiceCallEditor config={config} set={set} vars={vars} />;
  }
}

const ServiceCallEditor: React.FC<{
  config: NodeConfig;
  set: (patch: Partial<NodeConfig>) => void;
  vars: VarOption[];
}> = ({ config, set, vars }) => {
  const services = useWorkflowStore((s) => s.services);
  const workflows = useWorkflowStore((s) => s.workflows);
  const enabledServices = services.filter((s) => s.enabled);
  const targetOps = workflows.filter((w) => w.serviceId === config.targetServiceId && w.enabled);
  const selectedOp = targetOps.find((w) => w.id === config.targetOperationId);
  const args = config.callArgs ?? [];

  const selectService = (serviceId: string) => {
    const firstOp = workflows.find((w) => w.serviceId === serviceId && w.enabled);
    set({
      targetServiceId: serviceId,
      targetOperationId: firstOp?.id ?? '',
      callArgs: (firstOp?.params ?? []).map((p) => ({ name: p.name, value: '' })),
    });
  };

  const selectOperation = (operationId: string) => {
    const op = workflows.find((w) => w.id === operationId);
    set({
      targetOperationId: operationId,
      callArgs: (op?.params ?? []).map((p) => ({ name: p.name, value: '' })),
    });
  };

  return (
    <div className="space-y-2.5">
      <div>
        <label className="mb-1 block text-[0.65rem] font-medium uppercase tracking-wider text-subtle" htmlFor="svc-call-target">
          Target Service
        </label>
        <select
          id="svc-call-target"
          className="select !py-1.5 !text-xs"
          value={config.targetServiceId ?? ''}
          onChange={(e) => selectService(e.target.value)}
        >
          <option value="">Choose a service…</option>
          {enabledServices.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name} ({s.kind === 'entity' ? 'Entity' : 'App'})
            </option>
          ))}
        </select>
      </div>

      {config.targetServiceId && (
        <div>
          <label className="mb-1 block text-[0.65rem] font-medium uppercase tracking-wider text-subtle" htmlFor="svc-call-op">
            Target Method
          </label>
          <select
            id="svc-call-op"
            className="select !py-1.5 font-mono !text-xs"
            value={config.targetOperationId ?? ''}
            onChange={(e) => selectOperation(e.target.value)}
          >
            <option value="">Choose a method…</option>
            {targetOps.map((op) => (
              <option key={op.id} value={op.id}>
                {op.methodName ?? op.name}({(op.params ?? []).map((p) => p.name).join(', ')}) → {op.returnType ?? 'void'}
              </option>
            ))}
          </select>
        </div>
      )}

      {selectedOp && (
        <div className="space-y-1.5 rounded-md border border-border bg-surface-2/50 p-2">
          <div className="text-[0.65rem] font-semibold uppercase tracking-wider text-subtle">
            Arguments
          </div>
          {args.length === 0 && (
            <p className="text-[0.7rem] text-muted">No arguments required.</p>
          )}
          {args.map((a, i) => (
            <div key={i} className="flex items-center gap-1.5">
              <span className="w-24 shrink-0 truncate font-mono text-[0.7rem] text-muted" title={a.name}>
                {a.name || `arg${i + 1}`}
              </span>
              <div className="min-w-0 flex-1">
                <VarInput
                  ariaLabel={`Argument ${a.name || i + 1}`}
                  value={a.value}
                  onChange={(val) =>
                    set({
                      callArgs: args.map((x, j) => (j === i ? { ...x, value: val } : x)),
                    })
                  }
                  options={vars}
                  placeholder={`{{${a.name || 'value'}}}`}
                />
              </div>
              <RowButton
                label={`Remove argument ${a.name}`}
                onClick={() => set({ callArgs: args.filter((_, j) => j !== i) })}
              />
            </div>
          ))}
          <AddRow onClick={() => set({ callArgs: [...args, { name: '', value: '' }] })}>Add argument</AddRow>
        </div>
      )}
    </div>
  );
};

const PARAM_SOURCES: { value: MethodParam['source']; label: string }[] = [
  { value: 'path', label: '@PathVariable' },
  { value: 'query', label: '@RequestParam' },
  { value: 'body', label: '@RequestBody' },
  { value: 'pageable', label: 'Pageable' },
  { value: 'internal', label: 'Internal arg' },
];

const SIMPLE_JAVA_TYPES = ['String', 'Long', 'Integer', 'BigDecimal', 'Double', 'Boolean', 'LocalDate', 'LocalDateTime', 'UUID'];

const MethodSignatureEditor: React.FC<{
  wf: Workflow;
  entities: ErdEntity[];
}> = ({ wf, entities }) => {
  const activeService = useActiveService();
  const updateSignature = useWorkflowStore((s) => s.updateOperationSignature);
  const exp: OperationExposure = wf.exposure ?? { kind: 'rest', httpMethod: 'POST', subPath: '', statusCode: 200 };
  const params = wf.params ?? [];
  const customFields = wf.customInputFields ?? [];

  const boundEntityName = activeService?.entityName;
  const returnPresets = useMemo(() => {
    const base = ['void'];
    if (boundEntityName) {
      base.push(
        `${boundEntityName}ResponseDto`,
        `Page<${boundEntityName}ResponseDto>`,
        `List<${boundEntityName}ResponseDto>`,
      );
    }
    for (const e of entities) {
      if (e.name !== boundEntityName) {
        base.push(`${e.name}ResponseDto`);
      }
    }
    base.push('Map<String, Object>', 'String', 'Long', 'Boolean', 'BigDecimal');
    return Array.from(new Set(base));
  }, [boundEntityName, entities]);

  const setExp = (patch: Partial<OperationExposure>) => {
    updateSignature(wf.id, { exposure: { ...exp, ...patch } });
  };

  return (
    <div data-testid="method-signature-editor" className="space-y-4">
      {/* Method name + exposure kind */}
      <div className="grid grid-cols-2 gap-2">
        <div>
          <label className="field-label mb-1 block" htmlFor="sig-method-name">
            Java Method
          </label>
          <input
            id="sig-method-name"
            className="input !py-1.5 font-mono !text-xs"
            value={wf.methodName ?? wf.name}
            onChange={(e) => updateSignature(wf.id, { methodName: e.target.value, name: e.target.value })}
            placeholder="cancelOrder"
          />
        </div>
        <div>
          <label className="field-label mb-1 block" htmlFor="sig-exposure-kind">
            Exposed As
          </label>
          <select
            id="sig-exposure-kind"
            className="select !py-1.5 !text-xs"
            value={exp.kind}
            onChange={(e) => {
              const kind = e.target.value as ExposureKind;
              if (kind === 'rest') setExp({ kind, httpMethod: exp.httpMethod ?? 'POST', subPath: exp.subPath ?? '', statusCode: exp.statusCode ?? 200 });
              else if (kind === 'schedule') setExp({ kind, cron: exp.cron || '0 0 9 * * *' });
              else if (kind === 'webhook') setExp({ kind, webhookPath: exp.webhookPath || `/webhooks/${wf.methodName ?? 'hook'}` });
              else if (kind === 'entityEvent') setExp({ kind, eventEntity: exp.eventEntity || boundEntityName || entities[0]?.name || '', eventType: exp.eventType || 'created' });
              else setExp({ kind: 'internal' });
            }}
          >
            <option value="rest">REST Endpoint</option>
            <option value="internal">Internal Service Method</option>
            <option value="schedule">Scheduled (@Scheduled)</option>
            <option value="webhook">Webhook Endpoint</option>
            <option value="entityEvent">Entity Lifecycle Event</option>
          </select>
        </div>
      </div>

      {/* Exposure-specific config */}
      {exp.kind === 'rest' && (
        <div className="space-y-2 rounded-md border border-border bg-surface-2/50 p-2.5">
          <div className="text-[0.65rem] font-semibold uppercase tracking-wider text-subtle">
            REST Route ({activeService?.basePath || '/api/service'})
          </div>
          <div className="flex flex-wrap gap-1.5">
            <select
              aria-label="HTTP method"
              className="select !w-22 shrink-0 !bg-surface !py-1.5 font-mono !text-xs font-semibold"
              value={exp.httpMethod ?? 'POST'}
              onChange={(e) => setExp({ httpMethod: e.target.value as HttpMethod })}
            >
              {(['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const).map((m) => (
                <option key={m} value={m}>{m}</option>
              ))}
            </select>
            <input
              aria-label="Route sub-path"
              className="input min-w-[6.5rem] flex-1 !bg-surface !py-1.5 font-mono !text-xs"
              value={exp.subPath ?? ''}
              onChange={(e) => setExp({ subPath: e.target.value })}
              placeholder="/{id}/cancel"
            />
            <select
              aria-label="Success status code"
              className="select !w-18 shrink-0 !bg-surface !py-1.5 font-mono !text-xs"
              value={exp.statusCode ?? 200}
              onChange={(e) => setExp({ statusCode: Number(e.target.value) })}
            >
              <option value={200}>200</option>
              <option value={201}>201</option>
              <option value={202}>202</option>
              <option value={204}>204</option>
            </select>
          </div>
        </div>
      )}

      {exp.kind === 'schedule' && (
        <div className="space-y-1.5 rounded-md border border-border bg-surface-2/50 p-2.5">
          <label className="field-label block" htmlFor="sig-cron">Cron Expression</label>
          <input
            id="sig-cron"
            className="input !bg-surface !py-1.5 font-mono !text-xs"
            value={exp.cron ?? '0 0 9 * * *'}
            onChange={(e) => setExp({ cron: e.target.value })}
            placeholder="0 0 9 * * *"
          />
          <p className="text-[0.68rem] text-muted">{describeCron(exp.cron)}</p>
        </div>
      )}

      {exp.kind === 'webhook' && (
        <div className="space-y-2 rounded-md border border-border bg-surface-2/50 p-2.5">
          <div>
            <label className="field-label mb-1 block" htmlFor="sig-hook-path">Webhook Path</label>
            <input
              id="sig-hook-path"
              className="input !bg-surface !py-1.5 font-mono !text-xs"
              value={exp.webhookPath ?? ''}
              onChange={(e) => setExp({ webhookPath: e.target.value })}
              placeholder="/webhooks/stripe"
            />
          </div>
          <div>
            <label className="field-label mb-1 block" htmlFor="sig-hook-secret">X-Webhook-Secret (optional)</label>
            <input
              id="sig-hook-secret"
              className="input !bg-surface !py-1.5 font-mono !text-xs"
              value={exp.webhookSecret ?? ''}
              onChange={(e) => setExp({ webhookSecret: e.target.value })}
              placeholder="whsec_…"
            />
          </div>
        </div>
      )}

      {exp.kind === 'entityEvent' && (
        <div className="grid grid-cols-2 gap-2 rounded-md border border-border bg-surface-2/50 p-2.5">
          <div>
            <label className="field-label mb-1 block" htmlFor="sig-ev-entity">Entity</label>
            <select
              id="sig-ev-entity"
              className="select !bg-surface !py-1.5 !text-xs"
              value={exp.eventEntity ?? ''}
              onChange={(e) => setExp({ eventEntity: e.target.value })}
            >
              <option value="">Select…</option>
              {entities.map((e) => (
                <option key={e.name} value={e.name}>{e.name}</option>
              ))}
            </select>
          </div>
          <div>
            <label className="field-label mb-1 block" htmlFor="sig-ev-type">Lifecycle Event</label>
            <select
              id="sig-ev-type"
              className="select !bg-surface !py-1.5 !text-xs"
              value={exp.eventType ?? 'created'}
              onChange={(e) => setExp({ eventType: e.target.value as 'created' | 'updated' | 'deleted' })}
            >
              <option value="created">After insert</option>
              <option value="updated">After update</option>
              <option value="deleted">After delete</option>
            </select>
          </div>
        </div>
      )}

      {/* Return type & @Transactional(readOnly) */}
      <div className="space-y-2">
        <div>
          <label className="field-label mb-1 block" htmlFor="sig-return-type">Return Type</label>
          <select
            id="sig-return-type"
            className="select !py-1.5 font-mono !text-xs"
            value={returnPresets.includes(wf.returnType ?? 'void') ? (wf.returnType ?? 'void') : '__custom__'}
            onChange={(e) => {
              if (e.target.value !== '__custom__') updateSignature(wf.id, { returnType: e.target.value });
            }}
          >
            {returnPresets.map((t) => (
              <option key={t} value={t}>{t}</option>
            ))}
            {!returnPresets.includes(wf.returnType ?? 'void') && (
              <option value="__custom__">{wf.returnType}</option>
            )}
          </select>
        </div>

        <label className="flex cursor-pointer items-center gap-2 text-xs text-content">
          <input
            type="checkbox"
            checked={Boolean(wf.readOnly)}
            onChange={(e) => updateSignature(wf.id, { readOnly: e.target.checked })}
            className="h-3.5 w-3.5 rounded accent-accent"
          />
          <span><code className="font-mono text-[0.7rem]">@Transactional(readOnly = true)</code></span>
        </label>
      </div>

      {/* Method Parameters */}
      <div className="space-y-1.5">
        <div className="field-label">Method Parameters</div>
        {params.map((p, i) => (
          <div key={i} className="space-y-1 rounded-md border border-border bg-surface-2/50 p-2">
            <div className="flex items-center gap-1.5">
              <input
                aria-label={`Parameter ${i + 1} name`}
                className="input !w-24 !bg-surface !py-1 font-mono !text-xs"
                value={p.name}
                placeholder="id"
                onChange={(e) =>
                  updateSignature(wf.id, {
                    params: params.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)),
                  })
                }
              />
              <input
                aria-label={`Parameter ${i + 1} Java type`}
                className="input flex-1 !bg-surface !py-1 font-mono !text-xs"
                value={p.type}
                placeholder="Long"
                onChange={(e) =>
                  updateSignature(wf.id, {
                    params: params.map((x, j) => (j === i ? { ...x, type: e.target.value } : x)),
                  })
                }
              />
              <RowButton
                label={`Remove parameter ${p.name}`}
                onClick={() => updateSignature(wf.id, { params: params.filter((_, j) => j !== i) })}
              />
            </div>
            <div className="flex items-center justify-between gap-2">
              <select
                aria-label={`Parameter ${i + 1} binding`}
                className="select !bg-surface !py-1 !text-[0.7rem]"
                value={p.source}
                onChange={(e) =>
                  updateSignature(wf.id, {
                    params: params.map((x, j) => (j === i ? { ...x, source: e.target.value as MethodParam['source'] } : x)),
                  })
                }
              >
                {PARAM_SOURCES.map((s) => (
                  <option key={s.value} value={s.value}>{s.label}</option>
                ))}
              </select>
              <label className="flex shrink-0 items-center gap-1 text-[0.7rem] text-muted">
                <input
                  type="checkbox"
                  checked={p.required !== false}
                  onChange={(e) =>
                    updateSignature(wf.id, {
                      params: params.map((x, j) => (j === i ? { ...x, required: e.target.checked } : x)),
                    })
                  }
                  className="h-3 w-3 accent-accent"
                />
                Required
              </label>
            </div>
          </div>
        ))}
        <AddRow
          onClick={() =>
            updateSignature(wf.id, {
              params: [...params, { name: 'param', type: 'String', source: exp.kind === 'rest' ? 'query' : 'internal', required: true }],
            })
          }
        >
          Add parameter
        </AddRow>
      </div>

      {/* Custom Request DTO fields (for custom REST/webhook endpoints) */}
      {(exp.kind === 'rest' || exp.kind === 'webhook') && !wf.crudRole && (
        <div className="space-y-1.5 border-t border-border pt-3">
          <div className="flex items-center justify-between">
            <span className="field-label">Custom Request DTO Fields</span>
            <span className="font-mono text-[0.62rem] text-subtle">generates *RequestDto</span>
          </div>
          {customFields.map((f, i) => (
            <div key={i} className="flex items-center gap-1.5">
              <input
                aria-label={`DTO field ${i + 1} name`}
                className="input !w-28 !py-1 font-mono !text-xs"
                value={f.name}
                placeholder="reason"
                onChange={(e) =>
                  updateSignature(wf.id, {
                    customInputFields: customFields.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)),
                  })
                }
              />
              <select
                aria-label={`DTO field ${i + 1} type`}
                className="select flex-1 !py-1 font-mono !text-xs"
                value={f.type}
                onChange={(e) =>
                  updateSignature(wf.id, {
                    customInputFields: customFields.map((x, j) => (j === i ? { ...x, type: e.target.value as CustomDtoField['type'] } : x)),
                  })
                }
              >
                {SIMPLE_JAVA_TYPES.map((t) => (
                  <option key={t} value={t}>{t}</option>
                ))}
              </select>
              <label className="flex shrink-0 items-center gap-1 text-[0.68rem] text-muted" title="Required (@NotNull / @NotBlank)">
                <input
                  type="checkbox"
                  checked={f.required}
                  onChange={(e) =>
                    updateSignature(wf.id, {
                      customInputFields: customFields.map((x, j) => (j === i ? { ...x, required: e.target.checked } : x)),
                    })
                  }
                  className="h-3 w-3 accent-accent"
                />
                Req
              </label>
              <RowButton
                label={`Remove DTO field ${f.name}`}
                onClick={() => updateSignature(wf.id, { customInputFields: customFields.filter((_, j) => j !== i) })}
              />
            </div>
          ))}
          <AddRow
            onClick={() =>
              updateSignature(wf.id, {
                customInputFields: [...customFields, { name: 'reason', type: 'String', required: true }],
              })
            }
          >
            Add DTO field
          </AddRow>
        </div>
      )}
    </div>
  );
};

/** Value editor that offers a dropdown for enum fields and booleans, but still allows variables. */
const EnumAwareValue: React.FC<{
  attr?: { type: string; enumValues?: string[] };
  value: string;
  onChange: (v: string) => void;
  vars: VarOption[];
  ariaLabel?: string;
  placeholder?: string;
}> = ({ attr, value, onChange, vars, ariaLabel = 'Value', placeholder }) => {
  const choices = attr?.type === 'Enum' ? attr.enumValues ?? [] : attr?.type === 'Boolean' ? ['true', 'false'] : null;
  const [free, setFree] = useState(false);
  if (!free && choices && choices.length && (value === '' || choices.includes(value))) {
    return (
      <div className="flex gap-1.5">
        <select
          aria-label={ariaLabel}
          className="select !py-1.5 !text-xs"
          value={value}
          onChange={(e) => onChange(e.target.value)}
        >
          <option value="">Choose…</option>
          {choices.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </select>
        <button
          type="button"
          className="btn btn-ghost btn-sm !px-2"
          title="Use a variable instead"
          aria-label="Use a variable instead"
          onClick={() => setFree(true)}
        >
          <Braces size={13} aria-hidden="true" />
        </button>
      </div>
    );
  }
  return (
    <VarInput
      ariaLabel={ariaLabel}
      value={value}
      onChange={onChange}
      options={vars}
      placeholder={placeholder ?? (attr ? attr.type : 'value or {{variable}}')}
    />
  );
};

// ───────────────────────── Inspector ─────────────────────────

export const StepInspector: React.FC<{ node: WFNode; issues: Issue[]; entities: ErdEntity[]; onClose: () => void }> = ({
  node,
  issues,
  entities,
  onClose,
}) => {
  const wf = useActiveWorkflow();
  const activeService = useActiveService();
  const services = useWorkflowStore((s) => s.services);
  const workflows = useWorkflowStore((s) => s.workflows);
  const projectStateMachines = useWorkflowStore((s) => s.stateMachines);
  const updateConfig = useWorkflowStore((s) => s.updateConfig);
  const updateTitle = useWorkflowStore((s) => s.updateTitle);
  const duplicateNode = useWorkflowStore((s) => s.duplicateNode);
  const deleteNode = useWorkflowStore((s) => s.deleteNode);
  const changeTrigger = useWorkflowStore((s) => s.changeTrigger);
  const jumpToErdEntity = useWorkflowUi((s) => s.jumpToErdEntity);
  const setPanel = useWorkflowUi((s) => s.setPanel);
  const basePackage = useDiagramStore((s) => s.basePackage);
  const targetFramework = useDiagramStore((s) => s.targetFramework);
  const [copiedPath, setCopiedPath] = useState<string | null>(null);

  const def = getNodeDef(node.data.kind);
  const color = CATEGORY_META[def.category].color;
  const Icon = ICONS[def.icon];
  const stateMachines = useMemo(
    () => collectStateMachines(workflows, projectStateMachines),
    [workflows, projectStateMachines],
  );
  const scope = useMemo(() => (wf ? scopeFor(wf, node.id, entities) : []), [wf, node.id, entities]);
  const vars = useMemo(() => varOptions(scope, entities), [scope, entities]);
  const stepEntities = useMemo(
    () => (wf ? analyzeStepEntities(wf, node, entities, stateMachines) : []),
    [wf, node, entities, stateMachines],
  );
  const snippet = useMemo(
    () =>
      wf && targetFramework === 'SPRING_BOOT'
        ? generateServiceStepSnippet(wf, activeService, node.id, entities, basePackage, stateMachines, services, workflows)
        : null,
    [wf, activeService, node.id, entities, basePackage, targetFramework, stateMachines, services, workflows],
  );
  const set = (patch: Partial<NodeConfig>) => updateConfig(node.id, patch);
  const trigger = isTrigger(node.data.kind);

  const copyVar = async (path: string) => {
    try {
      await navigator.clipboard.writeText(`{{${path}}}`);
      setCopiedPath(path);
      setTimeout(() => setCopiedPath((prev) => (prev === path ? null : prev)), 1200);
    } catch {
      /* clipboard permission denied */
    }
  };

  return (
    <div className="flex h-full flex-col">
      <div className="flex items-start gap-3 border-b border-border px-4 py-3">
        <span
          className="mt-1 flex h-8 w-8 shrink-0 items-center justify-center rounded-md"
          style={{ background: `${color}1f`, color }}
        >
          <Icon size={16} aria-hidden="true" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="mb-1 text-[0.62rem] font-semibold uppercase tracking-wider text-subtle">
            Step settings · {def.label}
          </div>
          <input
            aria-label="Step name"
            value={node.data.title}
            onChange={(e) => updateTitle(node.id, e.target.value)}
            title="Click to rename step"
            className="w-full rounded border border-border/60 bg-surface-2/40 px-2 py-0.5 text-sm font-semibold text-content outline-none transition-colors hover:border-border-strong focus:border-border-focus focus:bg-surface"
          />
          <p className="mt-1 text-xs text-muted">{def.description}</p>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close panel"
          className="rounded p-1 text-subtle hover:bg-surface-hover hover:text-content"
        >
          <X size={16} aria-hidden="true" />
        </button>
      </div>

      <div className="scroll-thin flex-1 space-y-4 overflow-y-auto px-4 py-4">
        {issues.length > 0 && (
          <ul className="space-y-1.5 rounded-md border border-danger/30 bg-danger/5 p-2.5" aria-label="Problems with this step">
            {issues.map((i, k) => (
              <li key={k} className="text-xs">
                <div className={`flex gap-1.5 ${i.level === 'error' ? 'text-danger' : 'text-warning'}`}>
                  <AlertTriangle size={12} className="mt-0.5 shrink-0" aria-hidden="true" />
                  <span>{i.message}</span>
                </div>
                {wf && i.fix && <IssueQuickFixBar issue={i} workflowId={wf.id} entities={entities} />}
              </li>
            ))}
          </ul>
        )}

        {/* Step-scoped ERD entity & fields summary */}
        {stepEntities.length > 0 && (
          <div
            data-testid="step-entity-summary"
            className="rounded-md border border-border bg-surface-2/50 px-2.5 py-2"
          >
            <div className="mb-1.5 flex items-center gap-1.5 text-[0.65rem] font-semibold uppercase tracking-wider text-subtle">
              <Database size={11} aria-hidden="true" />
              <span>Entity used by this step</span>
            </div>
            <div className="space-y-1.5">
              {stepEntities.map((u) => {
                const hasWarn = !u.exists || u.missingFields.length > 0;
                return (
                  <div key={u.name} className="flex flex-wrap items-center justify-between gap-1.5">
                    <button
                      type="button"
                      onClick={() => jumpToErdEntity(u.name)}
                      title={
                        !u.exists
                          ? `${u.name} is missing from the ERD — click to open ERD Designer`
                          : u.missingFields.length > 0
                            ? `Missing fields: ${u.missingFields.join(', ')} — click to open ERD Designer`
                            : `Inspect ${u.name} in ERD Designer`
                      }
                      className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[0.7rem] font-medium transition-colors ${
                        hasWarn
                          ? 'border-warning/45 bg-warning/10 text-warning hover:bg-warning/15'
                          : 'border-border bg-surface text-content hover:border-accent hover:text-accent'
                      }`}
                    >
                      {hasWarn && <AlertTriangle size={10} aria-hidden="true" />}
                      <span>{u.name}</span>
                      <ArrowUpRight size={10} className="opacity-70" aria-hidden="true" />
                    </button>
                    {u.fieldsUsed.length > 0 && (
                      <div className="flex flex-wrap gap-1">
                        {u.fieldsUsed.slice(0, 5).map((f) => {
                          const isMissing = u.missingFields.includes(f);
                          return (
                            <span
                              key={f}
                              className={`rounded px-1.5 py-0.5 font-mono text-[0.62rem] ${
                                isMissing ? 'bg-warning/15 text-warning' : 'bg-surface-3 text-muted'
                              }`}
                            >
                              .{f}
                            </span>
                          );
                        })}
                        {u.fieldsUsed.length > 5 && (
                          <span className="font-mono text-[0.62rem] text-subtle">+{u.fieldsUsed.length - 5}</span>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {node.data.kind === 'entry.method' && wf ? (
          <MethodSignatureEditor wf={wf} entities={entities} />
        ) : (
          <>
            {trigger && (
              <div>
                <label className="field-label mb-1.5 block" htmlFor="trigger-kind">
                  Trigger type
                </label>
                <select
                  id="trigger-kind"
                  className="select"
                  value={node.data.kind}
                  onChange={(e) => changeTrigger(e.target.value as WFNode['data']['kind'])}
                >
                  {NODE_DEFS.filter((d) => isTrigger(d.kind) && d.kind !== 'entry.method').map((d) => (
                    <option key={d.kind} value={d.kind}>
                      {d.label}: {d.description}
                    </option>
                  ))}
                </select>
              </div>
            )}

            {def.fields
              .filter((f) => !f.showIf || f.showIf(node.data.config))
              .map((f) => (
                <div key={String(f.key)}>
                  <label className="field-label mb-1.5 block" htmlFor={`f-${String(f.key)}`}>
                    {f.label}
                    {f.required && <span className="text-danger"> *</span>}
                  </label>
                  <FieldEditor
                    field={f}
                    nodeKind={node.data.kind}
                    config={node.data.config}
                    set={set}
                    entities={entities}
                    scope={scope}
                    vars={vars}
                    stateMachines={stateMachines}
                  />
                  {f.help && <p className="mt-1 text-xs text-muted">{f.help}</p>}
                </div>
              ))}
          </>
        )}

        {vars.length > 0 && !trigger && (
          <details className="rounded-md border border-border bg-surface-2/50 px-3 py-2 text-xs">
            <summary className="cursor-pointer select-none font-medium text-content">
              Variables available here ({vars.length})
            </summary>
            <p className="mt-1 text-[0.68rem] text-subtle">Click any variable to copy its template token.</p>
            <ul className="mt-2 space-y-1">
              {vars.map((v) => {
                const isCopied = copiedPath === v.path;
                return (
                  <li key={v.path}>
                    <button
                      type="button"
                      onClick={() => copyVar(v.path)}
                      title={`Copy {{${v.path}}} (${v.hint})`}
                      className="flex w-full items-center justify-between gap-2 rounded px-1.5 py-1 text-left transition-colors hover:bg-surface-hover"
                    >
                      <code className="shrink-0 whitespace-nowrap font-mono text-[0.72rem] text-content">
                        {`{{${v.path}}}`}
                      </code>
                      <span className="min-w-0 truncate text-[0.68rem] text-muted">{v.hint}</span>
                      <span className="inline-flex shrink-0 items-center gap-1 rounded border border-border bg-surface px-1.5 py-0.5 font-mono text-[0.6rem] text-subtle">
                        {isCopied ? (
                          <>
                            <Check size={10} className="text-success" aria-hidden="true" />
                            <span className="text-success">Copied</span>
                          </>
                        ) : (
                          <span>{v.typeBadge}</span>
                        )}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </details>
        )}

        {snippet && (
          <details
            data-testid="step-java-snippet"
            className="rounded-md border border-border bg-surface-2/50 text-xs"
          >
            <summary className="flex cursor-pointer select-none items-center justify-between gap-2 px-3 py-2 font-medium text-content">
              <span className="inline-flex items-center gap-1.5">
                <Code2 size={13} className="text-accent" aria-hidden="true" />
                <span>Generated Java snippet</span>
              </span>
              <span className="font-mono text-[0.65rem] text-subtle">{snippet.methodName}()</span>
            </summary>
            <div className="border-t border-border">
              <div className="flex items-center justify-between gap-2 border-b border-border/70 bg-surface px-2.5 py-1 text-[0.65rem] text-muted">
                <span className="truncate font-mono" title={snippet.filePath}>
                  {snippet.filePath.split('/').pop()}
                  {snippet.lineRange ? ` · L${snippet.lineRange.startLine}–L${snippet.lineRange.endLine}` : ''}
                </span>
                <button
                  type="button"
                  onClick={() => setPanel('code')}
                  className="shrink-0 font-medium text-accent hover:underline"
                >
                  Open full code
                </button>
              </div>
              <div className="max-h-56 overflow-hidden">
                <CodeHighlight code={snippet.code} filePath={snippet.filePath} compact />
              </div>
            </div>
          </details>
        )}
      </div>

      {!trigger && (
        <div className="flex gap-2 border-t border-border px-4 py-3">
          <button
            type="button"
            onClick={() => duplicateNode(node.id)}
            className="btn btn-secondary btn-sm flex-1"
          >
            <Copy size={13} aria-hidden="true" />
            Duplicate step
          </button>
          <button
            type="button"
            onClick={() => deleteNode(node.id)}
            className="btn btn-danger btn-sm flex-1"
          >
            <Trash2 size={13} aria-hidden="true" />
            Delete step
          </button>
        </div>
      )}
    </div>
  );
};
