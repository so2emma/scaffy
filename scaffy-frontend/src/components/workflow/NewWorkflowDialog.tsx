import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Check,
  Database,
  GitBranch,
  Plus,
  Sparkles,
  X,
} from 'lucide-react';
import { NODE_DEFS, describeCron, isTrigger } from '../../workflow/nodeDefs';
import type { NodeConfig, NodeKind } from '../../workflow/model';
import { WORKFLOW_TEMPLATES, type WorkflowTemplate } from '../../workflow/templates';
import { applyTemplate, CREATE_NEW_ENTITY } from '../../workflow/applyTemplate';
import { buildEntityRecipes } from '../../workflow/recipes';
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

/** Suggests a default mapping from a template entity role (e.g. PurchaseOrder) to an existing ERD entity (e.g. Order). */
function suggestEntityMapping(tpl: WorkflowTemplate, erdNames: string[]): Record<string, string> {
  const mapping: Record<string, string> = {};
  const lowerMap = new Map(erdNames.map((n) => [n.toLowerCase(), n]));
  for (const req of tpl.entities) {
    const exact = lowerMap.get(req.name.toLowerCase());
    if (exact) {
      mapping[req.name] = exact;
      continue;
    }
    // Fuzzy match: e.g. PurchaseOrder <-> Order, SalesReport <-> Report
    const reqLower = req.name.toLowerCase();
    const fuzzy = erdNames.find((e) => {
      const el = e.toLowerCase();
      return el.length >= 3 && (reqLower.includes(el) || el.includes(reqLower));
    });
    mapping[req.name] = fuzzy ?? CREATE_NEW_ENTITY;
  }
  return mapping;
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
  const dialogRef = useRef<HTMLDialogElement>(null);
  const pressedOutsideRef = useRef(false);
  const createWorkflow = useWorkflowStore((s) => s.createWorkflow);
  const addWorkflow = useWorkflowStore((s) => s.addWorkflow);
  const setPanel = useWorkflowUi((s) => s.setPanel);
  const entities = useErdEntities();
  const { showToast } = useToast();

  const [name, setName] = useState('');
  const [trigger, setTrigger] = useState<NodeKind>(
    initialTrigger ?? (initialEntity ? 'trigger.entity' : 'trigger.manual'),
  );
  const [entity, setEntity] = useState(initialEntity ?? '');
  const [event, setEvent] = useState<'created' | 'updated' | 'deleted'>('created');
  const [apiPath, setApiPath] = useState('');
  const [webhookPath, setWebhookPath] = useState('/webhooks/incoming');
  const [cron, setCron] = useState('0 0 9 * * *');

  // Entity recipe selection
  const [recipeEntityOverride, setRecipeEntityOverride] = useState<string | null>(initialEntity ?? null);

  // Optional template entity mapping step
  const [mappingTemplate, setMappingTemplate] = useState<WorkflowTemplate | null>(null);
  const [entityMapping, setEntityMapping] = useState<Record<string, string>>({});

  useEffect(() => {
    const dlg = dialogRef.current;
    if (!dlg) return;
    if (open && !dlg.open) {
      dlg.showModal();
    } else if (!open && dlg.open) {
      dlg.close();
    }
  }, [open]);

  const erdMap = useMemo(() => new Map(entities.map((e) => [e.name, e])), [entities]);
  const activeRecipeEntityName =
    (recipeEntityOverride && erdMap.has(recipeEntityOverride) ? recipeEntityOverride : null) ??
    (entity && erdMap.has(entity) ? entity : null) ??
    entities[0]?.name ??
    null;
  const activeRecipeEntity = activeRecipeEntityName ? erdMap.get(activeRecipeEntityName) ?? null : null;

  const entityRecipes = useMemo(
    () => (activeRecipeEntity ? buildEntityRecipes(activeRecipeEntity, entities) : []),
    [activeRecipeEntity, entities],
  );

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

  const openMappingFor = (tpl: WorkflowTemplate) => {
    setMappingTemplate(tpl);
    setEntityMapping(
      suggestEntityMapping(
        tpl,
        entities.map((e) => e.name),
      ),
    );
  };

  const confirmMappedTemplate = () => {
    if (!mappingTemplate) return;
    const r = applyTemplate(mappingTemplate, entityMapping);
    const notes: string[] = [];
    const mappedPairs = Object.entries(r.mappedEntities).map(([from, to]) => `${from}→${to}`);
    if (mappedPairs.length) notes.push(`Mapped ${mappedPairs.join(', ')}`);
    const added = [...r.addedEntities.map((e) => `entity ${e}`), ...r.addedFields];
    if (added.length) notes.push(`Added to ERD: ${added.join(', ')}`);
    showToast(
      `Created "${mappingTemplate.name}"${notes.length ? `. ${notes.join(' · ')}` : ''}`,
      'success',
      5000,
    );
    setMappingTemplate(null);
    setPanel(null);
    onClose();
  };

  const isOutsideDialog = (e: React.PointerEvent<HTMLDialogElement>, dlg: HTMLDialogElement) => {
    const r = dlg.getBoundingClientRect();
    return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
  };

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="new-wf-title"
      {...({ closedby: 'any' } as Record<string, string>)}
      onClose={() => onClose()}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onPointerDown={(e) => {
        if (dialogRef.current) pressedOutsideRef.current = isOutsideDialog(e, dialogRef.current);
      }}
      onPointerUp={(e) => {
        if (
          !('closedBy' in HTMLDialogElement.prototype) &&
          pressedOutsideRef.current &&
          dialogRef.current &&
          isOutsideDialog(e, dialogRef.current)
        ) {
          onClose();
        }
        pressedOutsideRef.current = false;
      }}
      className="m-auto max-h-[90vh] w-[min(58rem,calc(100vw-2rem))] overflow-hidden rounded-xl border border-border bg-surface p-0 text-content shadow-2xl"
    >
      <div className="flex h-[min(820px,88vh)] max-h-[90vh] flex-col">
        <div className="flex shrink-0 items-center justify-between border-b border-border px-5 py-3.5">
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

        <div className="grid min-h-0 flex-1 grid-cols-1 overflow-y-auto md:grid-cols-[320px_1fr] md:overflow-hidden">
          {/* Left column: Start blank */}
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
                      <Icon
                        size={16}
                        className={on ? 'mt-0.5 shrink-0 text-accent' : 'mt-0.5 shrink-0 text-muted'}
                        aria-hidden="true"
                      />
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
                      onChange={(e) => {
                        setEntity(e.target.value);
                        if (e.target.value) setRecipeEntityOverride(e.target.value);
                      }}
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

          {/* Right column: Entity-Aware Recipes + Built-in Templates (or Template Mapping view) */}
          <div className="scroll-thin min-h-0 space-y-5 overflow-y-auto p-5">
            {mappingTemplate ? (
              <div data-testid="template-entity-mapping" className="space-y-4">
                <div className="flex items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => setMappingTemplate(null)}
                    className="btn btn-ghost btn-sm !px-1.5"
                  >
                    <ArrowLeft size={13} aria-hidden="true" />
                    Back to templates
                  </button>
                  <span className="text-xs font-medium text-muted">Optional entity mapping</span>
                </div>

                <div>
                  <h3 className="text-sm font-semibold text-content">
                    Map entities for &ldquo;{mappingTemplate.name}&rdquo;
                  </h3>
                  <p className="mt-1 text-xs text-muted">
                    Reuse your existing ERD entities instead of creating duplicates. Any missing fields required by the
                    workflow will be appended cleanly to the mapped entity.
                  </p>
                </div>

                <div className="space-y-3">
                  {mappingTemplate.entities.map((req) => {
                    const selectedTarget = entityMapping[req.name] ?? CREATE_NEW_ENTITY;
                    const targetEnt =
                      selectedTarget !== CREATE_NEW_ENTITY ? erdMap.get(selectedTarget) : undefined;
                    const existingAttrs = new Set(targetEnt?.attributes.map((a) => a.name) ?? []);
                    const fieldsToAdd = targetEnt
                      ? req.attributes.filter((a) => !a.primaryKey && !existingAttrs.has(a.name))
                      : [];
                    return (
                      <div
                        key={req.name}
                        className="rounded-lg border border-border bg-surface-2/60 p-3 text-xs"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-1.5">
                            <Database size={13} className="text-accent" aria-hidden="true" />
                            <span className="font-semibold text-content">{req.name}</span>
                            <span className="text-[0.68rem] text-subtle">
                              ({req.attributes.length} fields)
                            </span>
                          </div>
                          <select
                            aria-label={`Map template entity ${req.name}`}
                            value={selectedTarget}
                            onChange={(e) =>
                              setEntityMapping((prev) => ({ ...prev, [req.name]: e.target.value }))
                            }
                            className="select !w-52 !bg-surface !py-1 !text-xs"
                          >
                            <option value={CREATE_NEW_ENTITY}>+ Create new entity &ldquo;{req.name}&rdquo;</option>
                            {entities.map((ent) => (
                              <option key={ent.name} value={ent.name}>
                                Use existing: {ent.name}
                              </option>
                            ))}
                          </select>
                        </div>
                        <div className="mt-2 text-[0.68rem] text-muted">
                          {selectedTarget === CREATE_NEW_ENTITY ? (
                            <span>Will add a new {req.name} entity to your ERD.</span>
                          ) : fieldsToAdd.length === 0 ? (
                            <span className="text-success">
                              All required fields already exist on {selectedTarget}.
                            </span>
                          ) : (
                            <span>
                              Will append {fieldsToAdd.length} field(s) to <strong>{selectedTarget}</strong>:{' '}
                              <code className="font-mono text-content">
                                {fieldsToAdd.map((f) => f.name).join(', ')}
                              </code>
                            </span>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>

                <div className="flex justify-end gap-2 pt-2">
                  <button
                    type="button"
                    onClick={() => setMappingTemplate(null)}
                    className="btn btn-secondary btn-sm"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={confirmMappedTemplate}
                    className="btn btn-accent btn-sm"
                  >
                    Apply with mapping
                    <ArrowRight size={13} aria-hidden="true" />
                  </button>
                </div>
              </div>
            ) : (
              <>
                {/* Entity-Aware Recipes generated directly from the user's ERD schema */}
                {activeRecipeEntity && entityRecipes.length > 0 && (
                  <section data-testid="entity-recipes-section" className="space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5">
                        <Sparkles size={14} className="text-accent" aria-hidden="true" />
                        <h3 className="text-sm font-semibold text-content">
                          Recipes for {activeRecipeEntity.name}
                        </h3>
                      </div>
                      {entities.length > 1 && (
                        <div className="flex flex-wrap items-center gap-1" role="group" aria-label="Choose entity for recipes">
                          {entities.map((ent) => (
                            <button
                              key={ent.name}
                              type="button"
                              aria-pressed={ent.name === activeRecipeEntity.name}
                              onClick={() => setRecipeEntityOverride(ent.name)}
                              className={`rounded-md border px-2 py-0.5 text-[0.68rem] font-medium transition-colors ${
                                ent.name === activeRecipeEntity.name
                                  ? 'border-accent bg-accent/15 text-accent'
                                  : 'border-border bg-surface-2 text-muted hover:text-content'
                              }`}
                            >
                              {ent.name}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                    <p className="text-xs text-muted">
                      Tailored to your <strong className="text-content">{activeRecipeEntity.name}</strong> schema
                      (fields, enums, dates &amp; relationships) — zero extra entities added.
                    </p>
                    <div className="grid grid-cols-1 gap-2.5 lg:grid-cols-2">
                      {entityRecipes.map((recipe) => (
                        <article
                          key={recipe.id}
                          className="flex flex-col rounded-lg border border-accent/25 bg-accent/5 p-3"
                        >
                          <div className="mb-1 flex items-center justify-between gap-2">
                            <span className="text-[0.64rem] font-semibold uppercase tracking-wider text-accent">
                              {recipe.badge}
                            </span>
                            <span className="font-mono text-[0.64rem] text-subtle">
                              {activeRecipeEntity.name}
                            </span>
                          </div>
                          <h4 className="text-xs font-semibold text-content">{recipe.title}</h4>
                          <p className="mt-1 flex-1 text-[0.72rem] leading-relaxed text-muted">
                            {recipe.description}
                          </p>
                          <div className="mt-2 flex flex-wrap gap-1">
                            {recipe.highlights.map((h) => (
                              <span
                                key={h}
                                className="rounded bg-surface px-1.5 py-0.5 text-[0.63rem] text-muted"
                              >
                                {h}
                              </span>
                            ))}
                          </div>
                          <div className="mt-2.5 flex justify-end">
                            <button
                              type="button"
                              aria-label={`Use recipe ${recipe.title}`}
                              onClick={() => {
                                const { workflow } = recipe.build();
                                addWorkflow(workflow);
                                showToast(`Created "${workflow.name}" for ${activeRecipeEntity.name}`, 'success');
                                setPanel(null);
                                onClose();
                              }}
                              className="btn btn-accent btn-sm !py-1"
                            >
                              Use recipe <ArrowRight size={12} aria-hidden="true" />
                            </button>
                          </div>
                        </article>
                      ))}
                    </div>
                  </section>
                )}

                {/* Built-in full templates */}
                <section className="space-y-2.5">
                  <div>
                    <h3 className="text-sm font-semibold text-content">Start from a template</h3>
                    <p className="mt-0.5 text-xs text-muted">
                      Fully configured, tested flows. Reuse matching ERD entities or map template roles to your
                      existing entities.
                    </p>
                  </div>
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
                      const canMapToExisting = entities.length > 0 && addedEntities.length > 0;
                      return (
                        <article
                          key={t.id}
                          className="flex flex-col rounded-lg border border-border bg-surface-2/40 p-3.5"
                        >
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
                              <span
                                key={h}
                                className="rounded bg-surface-3 px-1.5 py-0.5 text-[0.65rem] text-muted"
                              >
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

                          <div className="mt-3 flex items-center justify-end gap-1.5">
                            {canMapToExisting && (
                              <button
                                type="button"
                                className="btn btn-ghost btn-sm !px-2 !text-xs text-accent"
                                aria-label={`Map entities for ${t.name}`}
                                onClick={() => openMappingFor(t)}
                              >
                                <GitBranch size={12} aria-hidden="true" />
                                Map entities
                              </button>
                            )}
                            <button
                              type="button"
                              className="btn btn-secondary btn-sm"
                              aria-label={`Use template ${t.name}`}
                              onClick={() => {
                                const r = applyTemplate(t);
                                const extra = [
                                  ...r.addedEntities.map((e) => `entity ${e}`),
                                  ...r.addedFields,
                                ].join(', ');
                                showToast(
                                  `Created "${t.name}"${extra ? `. Added to ERD: ${extra}` : ''}`,
                                  'success',
                                  5000,
                                );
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
                </section>
              </>
            )}
          </div>
        </div>
      </div>
    </dialog>
  );
};
