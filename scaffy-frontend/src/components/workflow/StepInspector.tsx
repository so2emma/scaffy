import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, Braces, Plus, Trash2, X } from 'lucide-react';
import type { NodeConfig, WFNode } from '../../workflow/model';
import {
  CATEGORY_META,
  FILTER_OPS,
  NODE_DEFS,
  getNodeDef,
  isTrigger,
  opTakesValue,
  type FieldDef,
} from '../../workflow/nodeDefs';
import { scopeFor, type ErdEntity, type Issue, type ScopeVar } from '../../workflow/graph';
import useWorkflowStore, { useActiveWorkflow } from '../../store/useWorkflowStore';
import { ICONS } from './shared';

// ───────────────────────── Variable-aware input ─────────────────────────

interface VarOption {
  path: string;
  label: string;
  hint: string;
}

function varOptions(scope: ScopeVar[], entities: ErdEntity[]): VarOption[] {
  const out: VarOption[] = [];
  for (const v of scope) {
    out.push({ path: v.name, label: v.name, hint: v.description });
    const ent = v.entity && entities.find((e) => e.name === v.entity);
    if (ent && v.shape === 'record') {
      ent.attributes.forEach((a) => out.push({ path: `${v.name}.${a.name}`, label: `${v.name}.${a.name}`, hint: a.type }));
    }
    if (v.shape === 'list') out.push({ path: `${v.name}.size`, label: `${v.name}.size`, hint: 'Number of items' });
    if (v.shape === 'response') {
      out.push({ path: `${v.name}.status`, label: `${v.name}.status`, hint: 'HTTP status code' });
      out.push({ path: `${v.name}.body`, label: `${v.name}.body`, hint: 'Parsed response body' });
    }
  }
  return out;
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
    const h = (e: MouseEvent) => ref.current && !ref.current.contains(e.target as Node) && onClose();
    window.addEventListener('mousedown', h);
    return () => window.removeEventListener('mousedown', h);
  }, [onClose]);
  const list = options.filter((o) => o.label.toLowerCase().includes(q.toLowerCase()));
  const left = Math.min(anchor.right - 260, window.innerWidth - 268);
  const top = anchor.bottom + 260 > window.innerHeight ? anchor.top - 264 : anchor.bottom + 4;
  return createPortal(
    <div ref={ref} className="fixed z-[110] w-[260px] overflow-hidden rounded-lg border border-border bg-surface shadow-2xl" style={{ left, top }}>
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
      <div className="max-h-56 overflow-y-auto py-1">
        {list.length === 0 && <div className="px-3 py-3 text-xs text-muted">No variables available here yet. Earlier steps create them.</div>}
        {list.map((o) => (
          <button
            key={o.path}
            onClick={() => onPick(o.path)}
            className="flex w-full items-baseline justify-between gap-2 px-3 py-1 text-left hover:bg-surface-hover"
          >
            <code className="truncate text-xs text-content">{o.label}</code>
            <span className="shrink-0 truncate text-[0.65rem] text-muted">{o.hint}</span>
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
        <Braces size={13} />
      </button>
      {menu && <VarMenu anchor={menu} options={options} onPick={insert} onClose={() => setMenu(null)} />}
    </div>
  );
};

// ───────────────────────── Field editors ─────────────────────────

const RowButton: React.FC<{ onClick: () => void; label: string }> = ({ onClick, label }) => (
  <button type="button" onClick={onClick} aria-label={label} title={label} className="shrink-0 rounded p-1.5 text-subtle hover:bg-danger/10 hover:text-danger">
    <Trash2 size={13} />
  </button>
);

const AddRow: React.FC<{ onClick: () => void; children: React.ReactNode }> = ({ onClick, children }) => (
  <button type="button" onClick={onClick} className="btn btn-ghost btn-sm !px-1.5 text-accent">
    <Plus size={13} />
    {children}
  </button>
);

interface EditorProps {
  field: FieldDef;
  config: NodeConfig;
  set: (patch: Partial<NodeConfig>) => void;
  entities: ErdEntity[];
  vars: VarOption[];
  stateMachines?: import('../../workflow/model').StateMachine[];
}

function FieldEditor({ field, config, set, entities, vars, stateMachines = [] }: EditorProps) {
  const v = config[field.key];
  const entityName = (field.entityKey ? config[field.entityKey] : config.entity) as string | undefined;
  const entity = entities.find((e) => e.name === entityName);
  const attrs = entity?.attributes ?? [];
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
        <input id={id} className="input" value={(v as string) ?? ''} placeholder={field.placeholder} onChange={(e) => set({ [field.key]: e.target.value })} />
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
        <select id={id} className="select" value={(v as string) ?? field.options?.[0]?.value} onChange={(e) => set({ [field.key]: e.target.value })}>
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
            onChange={(e) => set({ [field.key]: e.target.value, ...(config.filters ? { filters: [] } : {}), ...(config.fields ? { fields: [] } : {}), ...(config.sortField !== undefined ? { sortField: '' } : {}) })}
          >
            <option value="">Select an entity…</option>
            {v && !entity && <option value={v as string}>{v as string} (missing)</option>}
            {entities.map((e) => (
              <option key={e.name} value={e.name}>
                {e.name}
              </option>
            ))}
          </select>
          {entities.length === 0 && <p className="mt-1 text-xs text-warning">Your ERD has no entities yet. Add them in the ERD Designer tab.</p>}
        </>
      );
    case 'entityField':
      return (
        <select id={id} className="select" value={(v as string) ?? ''} onChange={(e) => set({ [field.key]: e.target.value })} disabled={!entity}>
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
        <select id={id} className="select" value={(v as string) ?? ''} onChange={(e) => set({ [field.key]: e.target.value, toState: '' })}>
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
        <select id={id} className="select" value={(v as string) ?? ''} onChange={(e) => set({ [field.key]: e.target.value })} disabled={!sm}>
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
      const upd = (i: number, p: Partial<(typeof list)[number]>) => set({ filters: list.map((f, j) => (j === i ? { ...f, ...p } : f)) });
      return (
        <div className="space-y-2">
          {list.length === 0 && <p className="text-xs text-muted">No filters: every record matches.</p>}
          {list.map((f, i) => (
            <div key={i} className="space-y-1.5 rounded-md border border-border bg-surface-2/50 p-2">
              <div className="flex gap-1.5">
                <select aria-label="Filter field" className="select !py-1.5 !text-xs" value={f.field} onChange={(e) => upd(i, { field: e.target.value })}>
                  <option value="">Field…</option>
                  {attrs.map((a) => (
                    <option key={a.name} value={a.name}>
                      {a.name}
                    </option>
                  ))}
                </select>
                <select aria-label="Filter operator" className="select !w-28 !py-1.5 !text-xs" value={f.op} onChange={(e) => upd(i, { op: e.target.value as typeof f.op })}>
                  {FILTER_OPS.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </select>
                <RowButton label="Remove filter" onClick={() => set({ filters: list.filter((_, j) => j !== i) })} />
              </div>
              {opTakesValue(f.op) && (
                <EnumAwareValue attr={attrs.find((a) => a.name === f.field)} value={f.value} onChange={(x) => upd(i, { value: x })} vars={vars} />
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
      const upd = (i: number, p: Partial<{ name: string; value: string }>) => set({ [key]: list.map((f, j) => (j === i ? { ...f, ...p } : f)) });
      const byEntity = !!field.entityKey;
      const used = new Set(list.map((l) => l.name));
      return (
        <div className="space-y-2">
          {list.map((f, i) => (
            <div key={i} className="space-y-1.5 rounded-md border border-border bg-surface-2/50 p-2">
              <div className="flex gap-1.5">
                {byEntity ? (
                  <select aria-label="Field" className="select !py-1.5 !text-xs" value={f.name} onChange={(e) => upd(i, { name: e.target.value })}>
                    <option value="">Field…</option>
                    {attrs.map((a) => (
                      <option key={a.name} value={a.name} disabled={used.has(a.name) && a.name !== f.name}>
                        {a.name} · {a.type}
                        {a.primaryKey ? ' (PK)' : ''}
                      </option>
                    ))}
                  </select>
                ) : (
                  <input aria-label="Variable name" className="input !py-1.5 font-mono !text-xs" value={f.name} placeholder="name" onChange={(e) => upd(i, { name: e.target.value })} />
                )}
                <RowButton label="Remove" onClick={() => set({ [key]: list.filter((_, j) => j !== i) })} />
              </div>
              <EnumAwareValue attr={byEntity ? attrs.find((a) => a.name === f.name) : undefined} value={f.value} onChange={(x) => upd(i, { value: x })} vars={vars} />
            </div>
          ))}
          {byEntity && !entity ? (
            <p className="text-xs text-muted">Select an entity first.</p>
          ) : (
            <AddRow onClick={() => set({ [key]: [...list, { name: '', value: '' }] })}>{byEntity ? 'Set a field' : 'Add variable'}</AddRow>
          )}
        </div>
      );
    }
    case 'conditions': {
      const list = config.conditions ?? [];
      const upd = (i: number, p: Partial<(typeof list)[number]>) => set({ conditions: list.map((f, j) => (j === i ? { ...f, ...p } : f)) });
      return (
        <div className="space-y-2">
          {list.map((c, i) => (
            <div key={i} className="space-y-1.5 rounded-md border border-border bg-surface-2/50 p-2">
              <div className="flex items-start gap-1.5">
                <div className="flex-1">
                  <VarInput ariaLabel="Value to check" value={c.left} onChange={(x) => upd(i, { left: x })} options={vars} placeholder="{{record.status}}" />
                </div>
                <RowButton label="Remove condition" onClick={() => set({ conditions: list.filter((_, j) => j !== i) })} />
              </div>
              <div className="flex gap-1.5">
                <select aria-label="Operator" className="select !w-28 !py-1.5 !text-xs" value={c.op} onChange={(e) => upd(i, { op: e.target.value as typeof c.op })}>
                  {FILTER_OPS.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </select>
                {opTakesValue(c.op) && (
                  <div className="flex-1">
                    <VarInput ariaLabel="Compare with" value={c.right} onChange={(x) => upd(i, { right: x })} options={vars} placeholder="PAID" />
                  </div>
                )}
              </div>
            </div>
          ))}
          <AddRow onClick={() => set({ conditions: [...list, { left: '', op: 'eq', right: '' }] })}>Add condition</AddRow>
        </div>
      );
    }
    case 'headers': {
      const list = config.headers ?? [];
      const upd = (i: number, p: Partial<(typeof list)[number]>) => set({ headers: list.map((f, j) => (j === i ? { ...f, ...p } : f)) });
      return (
        <div className="space-y-2">
          {list.map((h, i) => (
            <div key={i} className="flex gap-1.5">
              <input aria-label="Header name" className="input !w-32 !py-1.5 !text-xs" value={h.name} placeholder="Authorization" onChange={(e) => upd(i, { name: e.target.value })} />
              <div className="flex-1">
                <VarInput ariaLabel="Header value" value={h.value} onChange={(x) => upd(i, { value: x })} options={vars} placeholder="Bearer …" />
              </div>
              <RowButton label="Remove header" onClick={() => set({ headers: list.filter((_, j) => j !== i) })} />
            </div>
          ))}
          <AddRow onClick={() => set({ headers: [...list, { name: '', value: '' }] })}>Add header</AddRow>
        </div>
      );
    }
  }
}

/** Value editor that offers a dropdown for enum fields and booleans, but still allows variables. */
const EnumAwareValue: React.FC<{ attr?: { type: string; enumValues?: string[] }; value: string; onChange: (v: string) => void; vars: VarOption[] }> = ({
  attr,
  value,
  onChange,
  vars,
}) => {
  const choices = attr?.type === 'Enum' ? attr.enumValues ?? [] : attr?.type === 'Boolean' ? ['true', 'false'] : null;
  const [free, setFree] = useState(false);
  if (!free && choices && choices.length && (value === '' || choices.includes(value))) {
    return (
      <div className="flex gap-1.5">
        <select aria-label="Value" className="select !py-1.5 !text-xs" value={value} onChange={(e) => onChange(e.target.value)}>
          <option value="">Choose…</option>
          {choices.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </select>
        <button type="button" className="btn btn-ghost btn-sm !px-2" title="Use a variable instead" aria-label="Use a variable instead" onClick={() => setFree(true)}>
          <Braces size={13} />
        </button>
      </div>
    );
  }
  return <VarInput ariaLabel="Value" value={value} onChange={onChange} options={vars} placeholder={attr ? attr.type : 'value or {{variable}}'} />;
};

// ───────────────────────── Inspector ─────────────────────────

export const StepInspector: React.FC<{ node: WFNode; issues: Issue[]; entities: ErdEntity[]; onClose: () => void }> = ({
  node,
  issues,
  entities,
  onClose,
}) => {
  const wf = useActiveWorkflow();
  const updateConfig = useWorkflowStore((s) => s.updateConfig);
  const updateTitle = useWorkflowStore((s) => s.updateTitle);
  const deleteNode = useWorkflowStore((s) => s.deleteNode);
  const changeTrigger = useWorkflowStore((s) => s.changeTrigger);
  const def = getNodeDef(node.data.kind);
  const color = CATEGORY_META[def.category].color;
  const Icon = ICONS[def.icon];
  const vars = useMemo(() => (wf ? varOptions(scopeFor(wf, node.id), entities) : []), [wf, node.id, entities]);
  const set = (patch: Partial<NodeConfig>) => updateConfig(node.id, patch);
  const trigger = isTrigger(node.data.kind);
  const stateMachines = wf?.stateMachines ?? [];

  return (
    <div className="flex h-full flex-col">
      <div className="flex items-start gap-3 border-b border-border px-4 py-3">
        <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-md" style={{ background: `${color}1f`, color }}>
          <Icon size={16} />
        </span>
        <div className="min-w-0 flex-1">
          <input
            aria-label="Step name"
            value={node.data.title}
            onChange={(e) => updateTitle(node.id, e.target.value)}
            className="w-full rounded border border-transparent bg-transparent px-1 py-0.5 text-sm font-semibold text-content outline-none hover:border-border focus:border-border-focus"
          />
          <p className="px-1 text-xs text-muted">{def.description}</p>
        </div>
        <button onClick={onClose} aria-label="Close panel" className="rounded p-1 text-subtle hover:bg-surface-hover hover:text-content">
          <X size={16} />
        </button>
      </div>

      <div className="flex-1 space-y-4 overflow-y-auto px-4 py-4">
        {issues.length > 0 && (
          <ul className="space-y-1 rounded-md border border-danger/30 bg-danger/5 p-2.5" aria-label="Problems with this step">
            {issues.map((i, k) => (
              <li key={k} className={`flex gap-1.5 text-xs ${i.level === 'error' ? 'text-danger' : 'text-warning'}`}>
                <AlertTriangle size={12} className="mt-0.5 shrink-0" />
                {i.message}
              </li>
            ))}
          </ul>
        )}

        {trigger && (
          <div>
            <label className="field-label mb-1.5 block" htmlFor="trigger-kind">
              Trigger type
            </label>
            <select id="trigger-kind" className="select" value={node.data.kind} onChange={(e) => changeTrigger(e.target.value as WFNode['data']['kind'])}>
              {NODE_DEFS.filter((d) => isTrigger(d.kind)).map((d) => (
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
              <FieldEditor field={f} config={node.data.config} set={set} entities={entities} vars={vars} stateMachines={stateMachines} />
              {f.help && <p className="mt-1 text-xs text-muted">{f.help}</p>}
            </div>
          ))}

        {vars.length > 0 && !trigger && (
          <details className="rounded-md border border-border bg-surface-2/50 px-3 py-2 text-xs">
            <summary className="cursor-pointer select-none font-medium text-content">Variables available here ({vars.length})</summary>
            <ul className="mt-2 space-y-0.5">
              {vars.map((v) => (
                <li key={v.path} className="flex justify-between gap-2">
                  <code className="text-content">{`{{${v.path}}}`}</code>
                  <span className="truncate text-muted">{v.hint}</span>
                </li>
              ))}
            </ul>
          </details>
        )}
      </div>

      {!trigger && (
        <div className="border-t border-border px-4 py-3">
          <button onClick={() => deleteNode(node.id)} className="btn btn-danger btn-sm w-full">
            <Trash2 size={14} />
            Delete step
          </button>
        </div>
      )}
    </div>
  );
};
