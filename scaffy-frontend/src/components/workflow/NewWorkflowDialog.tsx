import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Box,
  Check,
  Database,
  GitBranch,
  Layers,
  Plus,
  Sparkles,
  X,
} from 'lucide-react';
import { describeCron } from '../../workflow/nodeDefs';
import type {
  ExposureKind,
  HttpMethod,
  MethodParam,
  NodeKind,
  OperationExposure,
} from '../../workflow/model';
import {
  buildCustomOperation,
  standaloneBasePath,
  toMethodName,
} from '../../workflow/defaultCrudService';
import { WORKFLOW_TEMPLATES, type WorkflowTemplate } from '../../workflow/templates';
import { applyTemplate, CREATE_NEW_ENTITY } from '../../workflow/applyTemplate';
import { buildEntityRecipes } from '../../workflow/recipes';
import useWorkflowStore from '../../store/useWorkflowStore';
import { useToast } from '../../hooks/useToast';
import { useErdEntities, useWorkflowUi } from './shared';

const CRON_PRESETS = [
  { label: 'Daily 09:00', cron: '0 0 9 * * *' },
  { label: 'Hourly', cron: '0 0 * * * *' },
  { label: 'Every 15m', cron: '0 */15 * * * *' },
  { label: 'Mon 08:00', cron: '0 0 8 * * 1' },
];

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
  initialServiceId?: string;
  initialMode?: 'operation' | 'service';
  initialTrigger?: NodeKind;
}

export const NewWorkflowDialog: React.FC<NewWorkflowDialogProps> = ({
  open,
  onClose,
  initialEntity,
  initialServiceId,
  initialMode,
}) => {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const pressedOutsideRef = useRef(false);
  const services = useWorkflowStore((s) => s.services);
  const addWorkflow = useWorkflowStore((s) => s.addWorkflow);
  const createStandaloneService = useWorkflowStore((s) => s.createStandaloneService);
  const addOperationToService = useWorkflowStore((s) => s.addOperationToService);
  const setPanel = useWorkflowUi((s) => s.setPanel);
  const entities = useErdEntities();
  const { showToast } = useToast();

  const enabledServices = useMemo(() => services.filter((s) => s.enabled), [services]);
  const defaultTargetServiceId = useMemo(() => {
    if (initialServiceId && enabledServices.some((s) => s.id === initialServiceId)) return initialServiceId;
    if (initialEntity) {
      const found = enabledServices.find((s) => s.kind === 'entity' && s.entityName === initialEntity);
      if (found) return found.id;
    }
    return enabledServices[0]?.id ?? '';
  }, [initialServiceId, initialEntity, enabledServices]);

  const [mode, setMode] = useState<'operation' | 'service'>(
    initialMode ?? (enabledServices.length > 0 ? 'operation' : 'service'),
  );

  // Add Method state
  const [targetServiceId, setTargetServiceId] = useState(defaultTargetServiceId);
  const [methodName, setMethodName] = useState('');
  const [exposureKind, setExposureKind] = useState<ExposureKind>('rest');
  const [httpMethod, setHttpMethod] = useState<HttpMethod>('POST');
  const [subPath, setSubPath] = useState('');
  const [includeIdParam, setIncludeIdParam] = useState(true);
  const [cron, setCron] = useState('0 0 9 * * *');
  const [webhookPath, setWebhookPath] = useState('/webhooks/incoming');
  const [eventType, setEventType] = useState<'created' | 'updated' | 'deleted'>('created');

  // New Standalone Service state
  const [newServiceName, setNewServiceName] = useState('');
  const [newServiceBasePath, setNewServiceBasePath] = useState('');
  const [firstMethodName, setFirstMethodName] = useState('execute');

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
  const selectedService = enabledServices.find((s) => s.id === targetServiceId) ?? enabledServices[0];
  const selectedBoundEntity = selectedService?.entityName ? erdMap.get(selectedService.entityName) : undefined;

  const activeRecipeEntityName =
    (recipeEntityOverride && erdMap.has(recipeEntityOverride) ? recipeEntityOverride : null) ??
    (selectedService?.entityName && erdMap.has(selectedService.entityName) ? selectedService.entityName : null) ??
    entities[0]?.name ??
    null;
  const activeRecipeEntity = activeRecipeEntityName ? erdMap.get(activeRecipeEntityName) ?? null : null;

  const entityRecipes = useMemo(
    () => (activeRecipeEntity ? buildEntityRecipes(activeRecipeEntity, entities) : []),
    [activeRecipeEntity, entities],
  );

  if (!open) return null;

  const buildExposure = (cleanMethod: string): OperationExposure => {
    switch (exposureKind) {
      case 'rest': {
        const defaultSub =
          selectedBoundEntity && includeIdParam ? `/{id}/${cleanMethod}` : `/${cleanMethod}`;
        const rawSub = subPath.trim() || defaultSub;
        return {
          kind: 'rest',
          httpMethod,
          subPath: rawSub.startsWith('/') ? rawSub : `/${rawSub}`,
          statusCode: httpMethod === 'DELETE' ? 204 : 200,
        };
      }
      case 'schedule':
        return { kind: 'schedule', cron: cron.trim() || '0 0 9 * * *' };
      case 'webhook': {
        const raw = webhookPath.trim();
        return {
          kind: 'webhook',
          webhookPath: raw ? (raw.startsWith('/') ? raw : `/${raw}`) : `/webhooks/${cleanMethod}`,
        };
      }
      case 'entityEvent':
        return {
          kind: 'entityEvent',
          eventEntity: selectedBoundEntity?.name || entities[0]?.name || '',
          eventType,
        };
      default:
        return { kind: 'internal' };
    }
  };

  const handleSubmitOperation = (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedService) return;
    const rawName = methodName.trim() || 'customAction';
    const cleanMethod = toMethodName(rawName);
    const exposure = buildExposure(cleanMethod);

    const params: MethodParam[] = [];
    if (exposure.kind === 'rest' && selectedBoundEntity && includeIdParam) {
      const pkType = selectedBoundEntity.attributes.find((a) => a.primaryKey)?.type || 'Long';
      params.push({ name: 'id', type: pkType, source: 'path', required: true });
    } else if (exposure.kind === 'entityEvent' && exposure.eventEntity) {
      params.push({ name: 'record', type: exposure.eventEntity, source: 'internal', required: true });
    }

    const returnType =
      selectedBoundEntity && exposure.kind === 'rest' && httpMethod !== 'DELETE'
        ? `${selectedBoundEntity.name}ResponseDto`
        : 'void';

    const op = buildCustomOperation({
      service: selectedService,
      name: cleanMethod,
      methodName: cleanMethod,
      exposure,
      params,
      returnType,
      readOnly: exposure.kind === 'rest' && httpMethod === 'GET',
      entity: selectedBoundEntity,
    });
    addOperationToService(selectedService.id, op);
    showToast(`Added ${selectedService.name}.${cleanMethod}()`, 'success');
    setPanel(null);
    onClose();
  };

  const handleSubmitStandaloneService = (e: React.FormEvent) => {
    e.preventDefault();
    const rawSvc = newServiceName.trim() || 'ApplicationService';
    const base = newServiceBasePath.trim() || standaloneBasePath(rawSvc);
    const serviceId = createStandaloneService(rawSvc, base);
    const createdSvc = useWorkflowStore.getState().services.find((s) => s.id === serviceId);
    if (createdSvc) {
      const cleanMethod = toMethodName(firstMethodName.trim() || 'execute');
      const op = buildCustomOperation({
        service: createdSvc,
        name: cleanMethod,
        methodName: cleanMethod,
        exposure: {
          kind: 'rest',
          httpMethod: 'POST',
          subPath: `/${cleanMethod}`,
          statusCode: 200,
        },
        params: [],
        returnType: 'Map<String, Object>',
      });
      addOperationToService(serviceId, op);
      showToast(`Created ${createdSvc.name}`, 'success');
    }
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
      <div className="flex h-[min(800px,88vh)] max-h-[90vh] flex-col">
        <div className="flex shrink-0 items-center justify-between border-b border-border px-5 py-3.5">
          <div>
            <h2 id="new-wf-title" className="text-base font-semibold text-content">
              {mode === 'service' ? 'New Application Service' : 'Add Service Method'}
            </h2>
            <p className="mt-0.5 text-xs text-muted">
              {mode === 'service'
                ? 'Create a standalone orchestration service (e.g. CheckoutService, ReportingService).'
                : selectedService
                  ? `Adding a custom operation to ${selectedService.name}`
                  : 'Add custom REST endpoints, internal methods, schedules, or event listeners.'}
            </p>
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
          {/* Left column: Add Method OR New Application Service */}
          <div className="scroll-thin space-y-4 overflow-y-auto border-b border-border p-5 md:border-b-0 md:border-r">
            <div className="grid grid-cols-2 gap-1 rounded-lg border border-border bg-surface-2 p-1" role="tablist" aria-label="Creation mode">
              <button
                type="button"
                role="tab"
                aria-selected={mode === 'operation'}
                disabled={enabledServices.length === 0}
                onClick={() => setMode('operation')}
                className={`flex items-center justify-center gap-1.5 rounded-md px-2 py-1.5 text-xs font-medium transition-colors disabled:opacity-45 ${
                  mode === 'operation' ? 'bg-surface text-accent shadow-xs' : 'text-muted hover:text-content'
                }`}
              >
                <Layers size={13} aria-hidden="true" />
                <span>Add Method</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={mode === 'service'}
                onClick={() => setMode('service')}
                className={`flex items-center justify-center gap-1.5 rounded-md px-2 py-1.5 text-xs font-medium transition-colors ${
                  mode === 'service' ? 'bg-surface text-accent shadow-xs' : 'text-muted hover:text-content'
                }`}
              >
                <Box size={13} aria-hidden="true" />
                <span>New Service</span>
              </button>
            </div>

            {mode === 'operation' && selectedService ? (
              <form onSubmit={handleSubmitOperation} className="space-y-3.5">
                <div>
                  <label className="field-label mb-1 block" htmlFor="op-service">
                    Target Service
                  </label>
                  <select
                    id="op-service"
                    className="select !py-1.5 !text-xs"
                    value={selectedService.id}
                    onChange={(e) => {
                      setTargetServiceId(e.target.value);
                      const next = enabledServices.find((s) => s.id === e.target.value);
                      if (next?.entityName) setRecipeEntityOverride(next.entityName);
                    }}
                  >
                    {enabledServices.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name} {s.basePath ? `(${s.basePath})` : ''}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="field-label mb-1 block" htmlFor="op-method-name">
                    Method Name
                  </label>
                  <input
                    id="op-method-name"
                    autoFocus
                    className="input font-mono !text-xs"
                    value={methodName}
                    onChange={(e) => setMethodName(e.target.value)}
                    placeholder="e.g. cancelOrder, approveRefund"
                  />
                </div>

                <div>
                  <label className="field-label mb-1 block" htmlFor="op-exposure">
                    Exposure
                  </label>
                  <select
                    id="op-exposure"
                    className="select !py-1.5 !text-xs"
                    value={exposureKind}
                    onChange={(e) => setExposureKind(e.target.value as ExposureKind)}
                  >
                    <option value="rest">REST Endpoint ({selectedService.basePath || '/api/...'})</option>
                    <option value="internal">Internal Service Method (no REST route)</option>
                    <option value="schedule">Scheduled Job (@Scheduled)</option>
                    <option value="webhook">Webhook Endpoint (POST)</option>
                    <option value="entityEvent">Entity Lifecycle Event</option>
                  </select>
                </div>

                {exposureKind === 'rest' && (
                  <div className="space-y-2.5 rounded-lg border border-border bg-surface-2/60 p-3">
                    <div className="flex gap-1.5">
                      <select
                        aria-label="HTTP method"
                        className="select !w-24 !bg-surface !py-1.5 font-mono !text-xs font-semibold"
                        value={httpMethod}
                        onChange={(e) => setHttpMethod(e.target.value as HttpMethod)}
                      >
                        {(['POST', 'GET', 'PUT', 'PATCH', 'DELETE'] as const).map((m) => (
                          <option key={m} value={m}>{m}</option>
                        ))}
                      </select>
                      <input
                        aria-label="Sub-path"
                        className="input flex-1 !bg-surface !py-1.5 font-mono !text-xs"
                        value={subPath}
                        onChange={(e) => setSubPath(e.target.value)}
                        placeholder={
                          selectedBoundEntity && includeIdParam
                            ? `/{id}/${toMethodName(methodName || 'action')}`
                            : `/${toMethodName(methodName || 'action')}`
                        }
                      />
                    </div>
                    {selectedBoundEntity && (
                      <label className="flex cursor-pointer items-center gap-2 text-xs text-content">
                        <input
                          type="checkbox"
                          checked={includeIdParam}
                          onChange={(e) => setIncludeIdParam(e.target.checked)}
                          className="h-3.5 w-3.5 accent-accent"
                        />
                        <span>Pre-load <code className="font-mono text-[0.7rem]">{selectedBoundEntity.name}</code> by <code className="font-mono text-[0.7rem]">{'{id}'}</code></span>
                      </label>
                    )}
                  </div>
                )}

                {exposureKind === 'schedule' && (
                  <div className="space-y-2 rounded-lg border border-border bg-surface-2/60 p-3">
                    <div className="flex flex-wrap gap-1">
                      {CRON_PRESETS.map((p) => (
                        <button
                          key={p.cron}
                          type="button"
                          onClick={() => setCron(p.cron)}
                          className={`rounded border px-2 py-0.5 text-[0.68rem] font-medium ${
                            cron === p.cron
                              ? 'border-accent bg-accent/15 text-accent'
                              : 'border-border bg-surface text-muted hover:text-content'
                          }`}
                        >
                          {p.label}
                        </button>
                      ))}
                    </div>
                    <input
                      aria-label="Cron expression"
                      className="input !bg-surface !py-1.5 font-mono !text-xs"
                      value={cron}
                      onChange={(e) => setCron(e.target.value)}
                    />
                    <p className="text-[0.68rem] text-muted">{describeCron(cron)}</p>
                  </div>
                )}

                {exposureKind === 'webhook' && (
                  <div className="rounded-lg border border-border bg-surface-2/60 p-3">
                    <label className="field-label mb-1 block" htmlFor="op-webhook-path">Webhook path</label>
                    <input
                      id="op-webhook-path"
                      className="input !bg-surface !py-1.5 font-mono !text-xs"
                      value={webhookPath}
                      onChange={(e) => setWebhookPath(e.target.value)}
                      placeholder="/webhooks/payment"
                    />
                  </div>
                )}

                {exposureKind === 'entityEvent' && (
                  <div className="rounded-lg border border-border bg-surface-2/60 p-3">
                    <label className="field-label mb-1 block" htmlFor="op-event-type">Trigger when record is</label>
                    <select
                      id="op-event-type"
                      className="select !bg-surface !py-1.5 !text-xs"
                      value={eventType}
                      onChange={(e) => setEventType(e.target.value as 'created' | 'updated' | 'deleted')}
                    >
                      <option value="created">Created (after insert)</option>
                      <option value="updated">Updated (after update)</option>
                      <option value="deleted">Deleted (after delete)</option>
                    </select>
                  </div>
                )}

                <button type="submit" data-testid="confirm-add-operation" className="btn btn-accent w-full">
                  Add Method to {selectedService.name}
                </button>
              </form>
            ) : (
              <form onSubmit={handleSubmitStandaloneService} className="space-y-3.5">
                <div>
                  <label className="field-label mb-1 block" htmlFor="new-svc-name">
                    Service Name
                  </label>
                  <input
                    id="new-svc-name"
                    autoFocus
                    className="input font-mono !text-xs"
                    value={newServiceName}
                    onChange={(e) => setNewServiceName(e.target.value)}
                    placeholder="e.g. CheckoutService, ReportingService"
                  />
                </div>
                <div>
                  <label className="field-label mb-1 block" htmlFor="new-svc-path">
                    Controller Base Path
                  </label>
                  <input
                    id="new-svc-path"
                    className="input font-mono !text-xs"
                    value={newServiceBasePath}
                    onChange={(e) => setNewServiceBasePath(e.target.value)}
                    placeholder={standaloneBasePath(newServiceName || 'CheckoutService')}
                  />
                </div>
                <div>
                  <label className="field-label mb-1 block" htmlFor="new-svc-op">
                    First Operation Name
                  </label>
                  <input
                    id="new-svc-op"
                    className="input font-mono !text-xs"
                    value={firstMethodName}
                    onChange={(e) => setFirstMethodName(e.target.value)}
                    placeholder="checkout"
                  />
                </div>
                <button type="submit" data-testid="confirm-create-service" className="btn btn-accent w-full">
                  Create Application Service
                </button>
              </form>
            )}
          </div>

          {/* Right column: Entity-Aware Recipes + Starter Templates */}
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
                    Reuse existing ERD entities instead of creating duplicates. Missing fields are appended cleanly.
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
                      <div key={req.name} className="rounded-lg border border-border bg-surface-2/60 p-3 text-xs">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-1.5">
                            <Database size={13} className="text-accent" aria-hidden="true" />
                            <span className="font-semibold text-content">{req.name}</span>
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
                            <span>Will add a new {req.name} entity and {req.name}Service.</span>
                          ) : fieldsToAdd.length === 0 ? (
                            <span className="text-success">All required fields already exist on {selectedTarget}.</span>
                          ) : (
                            <span>
                              Will append {fieldsToAdd.length} field(s) to <strong>{selectedTarget}</strong>:{' '}
                              <code className="font-mono text-content">{fieldsToAdd.map((f) => f.name).join(', ')}</code>
                            </span>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>

                <div className="flex justify-end gap-2 pt-2">
                  <button type="button" onClick={() => setMappingTemplate(null)} className="btn btn-secondary btn-sm">
                    Cancel
                  </button>
                  <button type="button" onClick={confirmMappedTemplate} className="btn btn-accent btn-sm">
                    Apply with mapping
                    <ArrowRight size={13} aria-hidden="true" />
                  </button>
                </div>
              </div>
            ) : (
              <>
                {activeRecipeEntity && entityRecipes.length > 0 && (
                  <section data-testid="entity-recipes-section" className="space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5">
                        <Sparkles size={14} className="text-accent" aria-hidden="true" />
                        <h3 className="text-sm font-semibold text-content">
                          Service Recipes for {activeRecipeEntity.name}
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
                      Adds a pre-wired method straight into <strong className="text-content">{activeRecipeEntity.name}Service</strong> using your entity&apos;s actual fields and enums.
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
                              {activeRecipeEntity.name}Service
                            </span>
                          </div>
                          <h4 className="text-xs font-semibold text-content">{recipe.title}</h4>
                          <p className="mt-1 flex-1 text-[0.72rem] leading-relaxed text-muted">
                            {recipe.description}
                          </p>
                          <div className="mt-2.5 flex justify-end">
                            <button
                              type="button"
                              aria-label={`Use recipe ${recipe.title}`}
                              onClick={() => {
                                const { workflow } = recipe.build();
                                const targetSvc = services.find(
                                  (s) => s.kind === 'entity' && s.entityName === activeRecipeEntity.name && s.enabled,
                                );
                                if (targetSvc) {
                                  addOperationToService(targetSvc.id, workflow);
                                } else {
                                  addWorkflow(workflow);
                                }
                                showToast(`Added "${workflow.name}" to ${activeRecipeEntity.name}Service`, 'success');
                                setPanel(null);
                                onClose();
                              }}
                              className="btn btn-accent btn-sm !py-1"
                            >
                              Add to service <ArrowRight size={12} aria-hidden="true" />
                            </button>
                          </div>
                        </article>
                      ))}
                    </div>
                  </section>
                )}

                <section className="space-y-2.5">
                  <div>
                    <h3 className="text-sm font-semibold text-content">Starter Application Service Templates</h3>
                    <p className="mt-0.5 text-xs text-muted">
                      Multi-step domain flows ready to map onto your ERD entities.
                    </p>
                  </div>
                  <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
                    {WORKFLOW_TEMPLATES.map((t) => {
                      const matchedEntities: string[] = [];
                      const addedEntities: string[] = [];
                      for (const req of t.entities) {
                        if (erdMap.has(req.name)) matchedEntities.push(req.name);
                        else addedEntities.push(req.name);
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
                          <div className="mt-2 flex flex-wrap gap-1.5 border-t border-border/70 pt-2 text-[0.66rem]">
                            {matchedEntities.length > 0 && (
                              <span className="inline-flex items-center gap-1 rounded border border-success/35 bg-success/10 px-1.5 py-0.5 font-medium text-success">
                                <Check size={10} aria-hidden="true" />
                                Uses: {matchedEntities.join(', ')}
                              </span>
                            )}
                            {addedEntities.length > 0 && (
                              <span className="inline-flex items-center gap-1 rounded border border-accent/35 bg-accent/10 px-1.5 py-0.5 font-medium text-accent">
                                <Plus size={10} aria-hidden="true" />
                                Adds: {addedEntities.join(', ')}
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
