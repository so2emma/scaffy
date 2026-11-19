import React, { useEffect, useState } from 'react';
import { ArrowRight, Check, Database, Plus, X } from 'lucide-react';
import { NODE_DEFS, describeCron, isTrigger } from '../../workflow/nodeDefs';
import type { NodeConfig, NodeKind } from '../../workflow/model';
import { WORKFLOW_TEMPLATES } from '../../workflow/templates';
import { applyTemplate } from '../../workflow/applyTemplate';
import useWorkflowStore from '../../store/useWorkflowStore';
import { useToast } from '../../hooks/useToast';
import { ICONS, useErdEntities, useWorkflowUi } from './shared';

const CRON_PRESETS = [
  { label: 'Daily 09:00', cron: '0 0 9 * * *' },
  { label: 'Hourly', cron: '0 0 * * * *' },
  { label: 'Every 15m', cron: '0 */15 * * * *' },
  { label: 'Mon 08:00', cron: '0 0 8 * * 1' },
];

function slugifyPath(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

export interface NewWorkflowDialogProps {
  open: boolean;
  onClose: () => void;
  initialEntity?: string;
  initialTrigger?: NodeKind;
}

export const NewWorkflowDialog: React.FC<NewWorkflowDialogProps> = ({
  open,
  onClose,
  initialEntity,
  initialTrigger,
}) => {
  const createWorkflow = useWorkflowStore((s) => s.createWorkflow);
  const setPanel = useWorkflowUi((s) => s.setPanel);
  const entities = useErdEntities();
  const { showToast } = useToast();

  const [name, setName] = useState('');
  const [trigger, setTrigger] = useState<NodeKind>(initialTrigger ?? (initialEntity ? 'trigger.entity' : 'trigger.manual'));
  const [entity, setEntity] = useState(initialEntity ?? '');
  const [event, setEvent] = useState<'created' | 'updated' | 'deleted'>('created');
  const [apiPath, setApiPath] = useState('');
  const [webhookPath, setWebhookPath] = useState('/webhooks/incoming');
  const [cron, setCron] = useState('0 0 9 * * *');

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  const suggestedName =
    trigger === 'trigger.entity' && entity ? `On ${entity} ${event}` : 'e.g. Approve refunds';

  const createBlank = (e: React.FormEvent) => {
    e.preventDefault();
    const resolvedName =
      name.trim() || (trigger === 'trigger.entity' && entity ? `On ${entity} ${event}` : 'Untitled workflow');

    const initialConfig: Partial<NodeConfig> = {};
    if (trigger === 'trigger.entity') {
      initialConfig.entity = entity;
      initialConfig.event = event;
    } else if (trigger === 'trigger.manual') {
      const cleanPath = slugifyPath(apiPath.trim() || name.trim()) || 'run-workflow';
      initialConfig.path = cleanPath;
    } else if (trigger === 'trigger.schedule') {
      initialConfig.cron = cron.trim() || '0 0 9 * * *';
    } else if (trigger === 'trigger.webhook') {
      const raw = webhookPath.trim();
      initialConfig.path = raw ? (raw.startsWith('/') ? raw : `/${raw}`) : '/webhooks/incoming';
    }

    createWorkflow(resolvedName, trigger, initialConfig);
    setPanel(null);
    onClose();
  };

  const erdMap = new Map(entities.map((e) => [e.name, e]));

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-sm"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="new-wf-title"
        className="flex max-h-[90vh] w-full max-w-4xl flex-col overflow-hidden rounded-xl border border-border bg-surface shadow-2xl"
      >
        <div className="flex items-center justify-between border-b border-border px-5 py-4">
          <div>
            <h2 id="new-wf-title" className="text-base font-semibold text-content">
              New workflow
            </h2>
            {initialEntity && (
              <p className="mt-0.5 text-xs text-muted">
                Pre-bound to ERD entity <strong className="text-content">{initialEntity}</strong>
              </p>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="rounded p-1 text-subtle hover:bg-surface-hover hover:text-content"
          >
            <X size={18} aria-hidden="true" />
          </button>
        </div>

        <div className="grid min-h-0 flex-1 grid-cols-1 overflow-y-auto md:grid-cols-[340px_1fr] md:overflow-hidden">
          <form
            onSubmit={createBlank}
            className="scroll-thin space-y-4 overflow-y-auto border-b border-border p-5 md:border-b-0 md:border-r"
          >
            <h3 className="text-sm font-semibold text-content">Start blank</h3>

            <div>
              <label className="field-label mb-1.5 block" htmlFor="wf-name">
                Name
              </label>
              <input
                id="wf-name"
                autoFocus
                className="input"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={suggestedName}
              />
            </div>

            <fieldset>
              <legend className="field-label mb-1.5">Starts when</legend>
              <div className="space-y-1.5">
                {NODE_DEFS.filter((d) => isTrigger(d.kind)).map((d) => {
                  const Icon = ICONS[d.icon];
                  const on = trigger === d.kind;
                  return (
                    <label
                      key={d.kind}
                      className={`flex cursor-pointer items-start gap-2.5 rounded-md border p-2.5 transition-colors ${
                        on ? 'border-accent bg-accent/10' : 'border-border hover:bg-surface-hover'
                      }`}
                    >
                      <input
                        type="radio"
                        name="trigger"
                        className="sr-only"
                        checked={on}
                        onChange={() => setTrigger(d.kind)}
                      />
                      <Icon size={16} className={on ? 'mt-0.5 shrink-0 text-accent' : 'mt-0.5 shrink-0 text-muted'} aria-hidden="true" />
                      <span>
                        <span className="block text-sm font-medium text-content">{d.label}</span>
                        <span className="block text-xs text-muted">{d.description}</span>
                      </span>
                    </label>
                  );
                })}
              </div>
            </fieldset>

            {/* Inline trigger configuration */}
            <div className="space-y-3 rounded-lg border border-border bg-surface-2/60 p-3">
              <div className="text-[0.68rem] font-semibold uppercase tracking-wider text-subtle">
                Trigger setup
              </div>

              {trigger === 'trigger.entity' && (
                <>
                  <div>
                    <label className="field-label mb-1 block" htmlFor="wf-trigger-entity">
                      Target entity
                    </label>
                    <select
                      id="wf-trigger-entity"
                      className="select !bg-surface !py-1.5 !text-xs"
                      value={entity}
                      onChange={(e) => setEntity(e.target.value)}
                    >
                      <option value="">Select an entity…</option>
                      {entity && !erdMap.has(entity) && <option value={entity}>{entity} (missing)</option>}
                      {entities.map((ent) => (
                        <option key={ent.name} value={ent.name}>
                          {ent.name}
                        </option>
                      ))}
                    </select>
                    {entities.length === 0 && (
                      <p className="mt-1 text-[0.7rem] text-muted">
                        No ERD entities yet — add one in ERD Designer or pick a template on the right.
                      </p>
                    )}
                  </div>
                  <div>
                    <label className="field-label mb-1 block" htmlFor="wf-trigger-event">
                      Event
                    </label>
                    <select
                      id="wf-trigger-event"
                      className="select !bg-surface !py-1.5 !text-xs"
                      value={event}
                      onChange={(e) => setEvent(e.target.value as 'created' | 'updated' | 'deleted')}
                    >
                      <option value="created">When created</option>
                      <option value="updated">When updated</option>
                      <option value="deleted">When deleted</option>
                    </select>
                  </div>
                </>
              )}

              {trigger === 'trigger.manual' && (
                <div>
                  <label className="field-label mb-1 block" htmlFor="wf-trigger-path">
                    Endpoint path
                  </label>
                  <div className="flex items-center overflow-hidden rounded-md border border-border bg-surface focus-within:border-border-focus">
                    <span className="shrink-0 border-r border-border bg-surface-2 px-2 py-1.5 font-mono text-[0.68rem] text-subtle">
                      /api/workflows/
                    </span>
                    <input
                      id="wf-trigger-path"
                      className="min-w-0 flex-1 bg-transparent px-2 py-1.5 font-mono text-xs text-content outline-none placeholder:text-subtle"
                      value={apiPath}
                      onChange={(e) => setApiPath(e.target.value)}
                      placeholder={slugifyPath(name) || 'run-workflow'}
                    />
                  </div>
                </div>
              )}

              {trigger === 'trigger.schedule' && (
                <div className="space-y-2">
                  <div className="flex flex-wrap gap-1">
                    {CRON_PRESETS.map((p) => (
                      <button
                        key={p.cron}
                        type="button"
                        onClick={() => setCron(p.cron)}
                        className={`rounded border px-2 py-0.5 text-[0.68rem] font-medium transition-colors ${
                          cron === p.cron
                            ? 'border-accent bg-accent/15 text-accent'
                            : 'border-border bg-surface text-muted hover:text-content'
                        }`}
                      >
                        {p.label}
                      </button>
                    ))}
                  </div>
                  <div>
                    <label className="field-label mb-1 block" htmlFor="wf-trigger-cron">
                      Cron expression (6 fields)
                    </label>
                    <input
                      id="wf-trigger-cron"
                      className="input !bg-surface !py-1.5 font-mono !text-xs"
                      value={cron}
                      onChange={(e) => setCron(e.target.value)}
                      placeholder="0 0 9 * * *"
                    />
                    <p className="mt-1 text-[0.68rem] text-muted">{describeCron(cron)}</p>
                  </div>
                </div>
              )}

              {trigger === 'trigger.webhook' && (
                <div>
                  <label className="field-label mb-1 block" htmlFor="wf-trigger-webhook">
                    Webhook path
                  </label>
                  <input
                    id="wf-trigger-webhook"
                    className="input !bg-surface !py-1.5 font-mono !text-xs"
                    value={webhookPath}
                    onChange={(e) => setWebhookPath(e.target.value)}
                    placeholder="/webhooks/payment"
                  />
                </div>
              )}
            </div>

            <button type="submit" className="btn btn-accent w-full">
              Create workflow
            </button>
          </form>

          <div className="scroll-thin min-h-0 overflow-y-auto p-5">
            <h3 className="mb-1 text-sm font-semibold text-content">Start from a template</h3>
            <p className="mb-3 text-xs text-muted">
              Fully configured, tested flows. Matching ERD entities are reused automatically; missing entities or fields are added cleanly.
            </p>
            <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
              {WORKFLOW_TEMPLATES.map((t) => {
                const matchedEntities: string[] = [];
                const addedEntities: string[] = [];
                const addedFields: string[] = [];

                for (const req of t.entities) {
                  const existing = erdMap.get(req.name);
                  if (!existing) {
                    addedEntities.push(req.name);
                  } else {
                    matchedEntities.push(req.name);
                    const existingAttrs = new Set(existing.attributes.map((a) => a.name));
                    for (const a of req.attributes) {
                      if (!existingAttrs.has(a.name)) addedFields.push(`${req.name}.${a.name}`);
                    }
                  }
                }

                const steps = t.build().nodes.length;
                return (
                  <article key={t.id} className="flex flex-col rounded-lg border border-border bg-surface-2/40 p-3.5">
                    <div className="mb-1 flex items-center justify-between gap-2">
                      <span className="text-[0.65rem] font-semibold uppercase tracking-wider text-accent">
                        {t.category}
                      </span>
                      <span className="font-mono text-[0.65rem] text-subtle">{steps} steps</span>
                    </div>
                    <h4 className="text-sm font-semibold text-content">{t.name}</h4>
                    <p className="mt-1 flex-1 text-xs leading-relaxed text-muted">{t.description}</p>
                    <div className="mt-2 flex flex-wrap gap-1">
                      {t.highlights.map((h) => (
                        <span key={h} className="rounded bg-surface-3 px-1.5 py-0.5 text-[0.65rem] text-muted">
                          {h}
                        </span>
                      ))}
                    </div>

                    {/* Clear ERD impact breakdown */}
                    <div className="mt-2.5 flex flex-wrap gap-1.5 border-t border-border/70 pt-2 text-[0.66rem]">
                      {matchedEntities.length > 0 && (
                        <span className="inline-flex items-center gap-1 rounded border border-success/35 bg-success/10 px-1.5 py-0.5 font-medium text-success">
                          <Check size={10} aria-hidden="true" />
                          Matches: {matchedEntities.join(', ')}
                        </span>
                      )}
                      {addedEntities.length > 0 && (
                        <span className="inline-flex items-center gap-1 rounded border border-accent/35 bg-accent/10 px-1.5 py-0.5 font-medium text-accent">
                          <Plus size={10} aria-hidden="true" />
                          Adds entities: {addedEntities.join(', ')}
                        </span>
                      )}
                      {addedFields.length > 0 && (
                        <span className="inline-flex items-center gap-1 rounded border border-warning/35 bg-warning/10 px-1.5 py-0.5 font-medium text-warning">
                          <Database size={10} aria-hidden="true" />
                          Adds fields: {addedFields.slice(0, 3).join(', ')}
                          {addedFields.length > 3 ? ` +${addedFields.length - 3}` : ''}
                        </span>
                      )}
                    </div>

                    <div className="mt-3 flex items-center justify-end">
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        aria-label={`Use template ${t.name}`}
                        onClick={() => {
                          const r = applyTemplate(t);
                          const extra = [...r.addedEntities.map((e) => `entity ${e}`), ...r.addedFields].join(', ');
                          showToast(`Created "${t.name}"${extra ? `. Added to ERD: ${extra}` : ''}`, 'success', 5000);
                          setPanel(null);
                          onClose();
                        }}
                      >
                        Use <ArrowRight size={13} aria-hidden="true" />
                      </button>
                    </div>
                  </article>
                );
              })}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
