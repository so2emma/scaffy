import React, { useId, useState } from 'react';
import {
  AlertTriangle,
  ArrowDown,
  ArrowRight,
  ArrowUp,
  ArrowUpRight,
  Copy,
  Crosshair,
  KeyRound,
  Layers,
  Link2,
  Plus,
  Trash2,
} from 'lucide-react';
import {
  entityErrorTarget,
  useDiagramStore,
  Attribute,
  RelationshipConfig,
} from '../store/useDiagramStore';
import useWorkflowStore from '../store/useWorkflowStore';
import { erdEntitiesFromGraph } from '../workflow/codegen/download';
import { useWorkflowUi } from './workflow/shared';
import { ATTRIBUTE_TYPES } from './EntityNode';
import { EnumValuesInput, NumericConstraintInput } from './EnumValuesInput';
import { EDGE_LABELS, RelationshipType, getRelationshipColor } from './RelationshipEdge';

export const EntityInspectorPanel: React.FC = () => {
  const idPrefix = useId();
  const nodes = useDiagramStore((state) => state.nodes);
  const edges = useDiagramStore((state) => state.edges);
  const theme = useDiagramStore((state) => state.theme);
  const selectedNodeId = useDiagramStore((state) => state.selectedNodeId);
  const validationErrors = useDiagramStore((state) => state.validationErrors);

  const updateEntityName = useDiagramStore((state) => state.updateEntityName);
  const updateEntityTableName = useDiagramStore((state) => state.updateEntityTableName);
  const updateEntitySoftDelete = useDiagramStore((state) => state.updateEntitySoftDelete);
  const duplicateEntity = useDiagramStore((state) => state.duplicateEntity);
  const removeEntity = useDiagramStore((state) => state.removeEntity);
  const focusEntity = useDiagramStore((state) => state.focusEntity);

  const addAttribute = useDiagramStore((state) => state.addAttribute);
  const updateAttribute = useDiagramStore((state) => state.updateAttribute);
  const updateAttributeValidation = useDiagramStore((state) => state.updateAttributeValidation);
  const moveAttribute = useDiagramStore((state) => state.moveAttribute);
  const removeAttribute = useDiagramStore((state) => state.removeAttribute);
  const commitEditSession = useDiagramStore((state) => state.commitEditSession);

  const addRelationship = useDiagramStore((state) => state.addRelationship);
  const setSelectedEdgeId = useDiagramStore((state) => state.setSelectedEdgeId);
  const setInspectorTab = useDiagramStore((state) => state.setInspectorTab);
  const services = useWorkflowStore((state) => state.services);
  const workflows = useWorkflowStore((state) => state.workflows);
  const setActiveWorkflow = useWorkflowStore((state) => state.setActive);
  const enableEntityService = useWorkflowStore((state) => state.enableEntityService);
  const openNewWorkflowForEntity = useWorkflowUi((state) => state.openNewWorkflowForEntity);
  const openNewOperationForService = useWorkflowUi((state) => state.openNewOperationForService);
  const requestWorkflowTab = useWorkflowUi((state) => state.requestWorkflowTab);

  const [isAddRelOpen, setIsAddRelOpen] = useState(false);
  const [relTargetId, setRelTargetId] = useState('');
  const [relType, setRelType] = useState<RelationshipConfig['type']>('ONE_TO_MANY');

  const node = nodes.find((n) => n.id === selectedNodeId);

  if (!node) {
    return (
      <div className="flex flex-col items-center justify-center gap-3 rounded-lg border border-dashed border-border bg-surface-2 px-4 py-10 text-center">
        <p className="text-sm font-medium text-content">No entity selected</p>
        <p className="text-xs text-muted">
          Click any entity card on the canvas or pick one from the Schema Details list to inspect
          and edit it here.
        </p>
        <button
          type="button"
          onClick={() => setInspectorTab('details')}
          className="btn btn-secondary btn-sm mt-1"
        >
          Browse Entities
        </button>
      </div>
    );
  }

  const { name, tableName, attributes } = node.data;
  const entityErrors = validationErrors.filter((e) => entityErrorTarget(e) === name.trim());
  const connectedEdges = edges.filter((e) => e.source === node.id || e.target === node.id);
  const entityService = name
    ? services.find((svc) => svc.kind === 'entity' && svc.entityName === name)
    : undefined;
  const serviceOps = entityService
    ? workflows.filter((wf) => wf.serviceId === entityService.id)
    : [];

  const handleAttrChange = (index: number, key: keyof Attribute, value: unknown) => {
    updateAttribute(node.id, index, { [key]: value } as Partial<Attribute>);
  };

  const handleQuickConnect = (e: React.FormEvent) => {
    e.preventDefault();
    const targetId = relTargetId || nodes.find((n) => n.id !== node.id)?.id || node.id;
    if (!targetId) return;
    addRelationship(node.id, targetId, relType);
    setIsAddRelOpen(false);
    setRelTargetId('');
  };

  return (
    <div className="flex flex-col gap-5">
      {/* Quick Action Bar */}
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="truncate text-base font-semibold text-content">
            {name || 'Unnamed Entity'}
          </div>
          <div className="text-xs text-muted">
            {attributes.length} attribute{attributes.length === 1 ? '' : 's'} ·{' '}
            {connectedEdges.length} relation{connectedEdges.length === 1 ? '' : 's'}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={() => focusEntity(node.id, true)}
            title="Center entity on canvas"
            aria-label="Center entity on canvas"
            className="rounded-md border border-border bg-surface-2 p-1.5 text-muted transition-colors hover:border-accent hover:text-accent"
          >
            <Crosshair size={14} aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={() => duplicateEntity(node.id)}
            title="Duplicate entity"
            aria-label="Duplicate entity"
            className="rounded-md border border-border bg-surface-2 p-1.5 text-muted transition-colors hover:border-border-strong hover:text-content"
          >
            <Copy size={14} aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={() => removeEntity(node.id)}
            title="Delete entity"
            aria-label="Delete entity"
            className="rounded-md border border-danger/30 bg-danger/10 p-1.5 text-danger transition-colors hover:bg-danger/20"
          >
            <Trash2 size={14} aria-hidden="true" />
          </button>
        </div>
      </div>

      {/* Validation Errors for this Entity */}
      {entityErrors.length > 0 && (
        <div
          role="alert"
          className="flex flex-col gap-1.5 rounded-lg border border-danger/35 bg-danger/10 p-3 text-xs text-danger"
        >
          <div className="flex items-center gap-1.5 font-semibold">
            <AlertTriangle size={14} aria-hidden="true" />
            <span>
              {entityErrors.length} validation issue{entityErrors.length === 1 ? '' : 's'}
            </span>
          </div>
          <ul className="flex flex-col gap-1 pl-4 list-disc text-content">
            {entityErrors.map((err, i) => (
              <li key={i}>
                {err.property ? <strong className="font-mono">{err.property}: </strong> : null}
                {err.message}
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Entity Metadata */}
      <section className="flex flex-col gap-3 rounded-lg border border-border bg-surface-2 p-3.5">
        <div className="flex flex-col gap-1">
          <label htmlFor={`${idPrefix}-name`} className="field-label">
            Entity Name
          </label>
          <input
            id={`${idPrefix}-name`}
            type="text"
            autoCorrect="off"
            autoCapitalize="none"
            spellCheck={false}
            className="input !bg-surface !py-1.5 !text-sm font-medium"
            value={name}
            onChange={(e) => updateEntityName(node.id, e.target.value)}
            onBlur={() => commitEditSession()}
            placeholder="EntityName"
          />
        </div>

        <div className="flex flex-col gap-1">
          <label htmlFor={`${idPrefix}-table`} className="field-label">
            Table Name (optional)
          </label>
          <input
            id={`${idPrefix}-table`}
            type="text"
            autoCorrect="off"
            autoCapitalize="none"
            spellCheck={false}
            className="input !bg-surface !py-1.5 font-mono !text-xs"
            value={tableName}
            onChange={(e) => updateEntityTableName(node.id, e.target.value)}
            onBlur={() => commitEditSession()}
            placeholder="e.g. user_accounts"
          />
        </div>

        <label
          htmlFor={`${idPrefix}-softdelete`}
          className="flex cursor-pointer items-center justify-between rounded-md border border-border bg-surface px-3 py-2 text-xs text-content transition-colors hover:border-border-strong"
        >
          <span className="font-medium">Soft-Delete (adds deletedAt)</span>
          <input
            id={`${idPrefix}-softdelete`}
            type="checkbox"
            checked={!!node.data.softDelete}
            onChange={(e) => updateEntitySoftDelete(node.id, e.target.checked)}
            className="h-4 w-4 cursor-pointer rounded accent-primary"
          />
        </label>
      </section>

      {/* Attributes */}
      <section className="flex flex-col gap-3">
        <div className="flex items-center justify-between">
          <h4 className="section-label mb-0">Attributes ({attributes.length})</h4>
          <button
            type="button"
            onClick={() => addAttribute(node.id)}
            className="btn btn-secondary btn-sm !py-1 !px-2.5"
          >
            <Plus size={13} aria-hidden="true" />
            <span>Add Field</span>
          </button>
        </div>

        <div className="flex flex-col gap-2.5">
          {attributes.map((attr, index) => {
            const attrKey = attr.id || `${node.id}-insp-attr-${index}`;
            const fieldId = `${idPrefix}-attr-${attrKey}`;

            return (
              <div
                key={attrKey}
                className="flex flex-col gap-2.5 rounded-lg border border-border bg-surface-2 p-3"
              >
                {/* Row 1: Name + Reorder + Delete */}
                <div className="flex items-center gap-1.5">
                  {attr.primaryKey && (
                    <KeyRound size={13} className="shrink-0 text-accent" aria-hidden="true" />
                  )}
                  <input
                    id={`${fieldId}-name`}
                    type="text"
                    aria-label={`Attribute ${index + 1} name`}
                    autoCorrect="off"
                    autoCapitalize="none"
                    spellCheck={false}
                    className="input min-w-0 flex-1 !bg-surface !px-2 !py-1 font-mono !text-xs font-medium"
                    value={attr.name}
                    onChange={(e) => handleAttrChange(index, 'name', e.target.value)}
                    onBlur={() => commitEditSession()}
                    placeholder="fieldName"
                  />
                  <div className="flex shrink-0 items-center gap-0.5">
                    <button
                      type="button"
                      disabled={index === 0}
                      onClick={() => moveAttribute(node.id, index, index - 1)}
                      title="Move attribute up"
                      aria-label={`Move ${attr.name || 'attribute'} up`}
                      className="rounded p-1 text-subtle transition-colors hover:bg-surface-hover hover:text-content disabled:opacity-30"
                    >
                      <ArrowUp size={13} aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      disabled={index === attributes.length - 1}
                      onClick={() => moveAttribute(node.id, index, index + 1)}
                      title="Move attribute down"
                      aria-label={`Move ${attr.name || 'attribute'} down`}
                      className="rounded p-1 text-subtle transition-colors hover:bg-surface-hover hover:text-content disabled:opacity-30"
                    >
                      <ArrowDown size={13} aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      onClick={() => removeAttribute(node.id, index)}
                      title="Delete attribute"
                      aria-label={`Delete ${attr.name || 'attribute'}`}
                      className="rounded p-1 text-subtle transition-colors hover:bg-danger/10 hover:text-danger"
                    >
                      <Trash2 size={13} aria-hidden="true" />
                    </button>
                  </div>
                </div>

                {/* Row 2: Type + Default Value */}
                <div className="grid grid-cols-2 gap-2">
                  <div className="flex flex-col gap-1">
                    <label htmlFor={`${fieldId}-type`} className="text-[10px] font-medium uppercase tracking-wide text-subtle">
                      Type
                    </label>
                    <select
                      id={`${fieldId}-type`}
                      className="select !bg-surface !px-2 !py-1 font-mono !text-xs"
                      value={attr.type}
                      onChange={(e) => {
                        handleAttrChange(index, 'type', e.target.value);
                        if (e.target.value !== 'String') {
                          updateAttributeValidation(node.id, index, {
                            email: false,
                            minSize: null,
                            maxSize: null,
                          });
                        }
                      }}
                    >
                      {ATTRIBUTE_TYPES.map((t) => (
                        <option key={t} value={t}>
                          {t}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="flex flex-col gap-1">
                    <label htmlFor={`${fieldId}-default`} className="text-[10px] font-medium uppercase tracking-wide text-subtle">
                      Default
                    </label>
                    <input
                      id={`${fieldId}-default`}
                      type="text"
                      autoCorrect="off"
                      autoCapitalize="none"
                      spellCheck={false}
                      className="input !bg-surface !px-2 !py-1 font-mono !text-xs"
                      value={attr.defaultValue ?? ''}
                      onChange={(e) =>
                        handleAttrChange(index, 'defaultValue', e.target.value || null)
                      }
                      onBlur={() => commitEditSession()}
                      placeholder="none"
                    />
                  </div>
                </div>

                {/* Row 3: Constraint Toggles */}
                <div className="flex flex-wrap gap-1.5">
                  <button
                    type="button"
                    aria-pressed={attr.primaryKey}
                    onClick={() => {
                      const nextPk = !attr.primaryKey;
                      updateAttribute(
                        node.id,
                        index,
                        nextPk ? { primaryKey: true, nullable: false } : { primaryKey: false },
                      );
                    }}
                    className={`rounded-md border px-2 py-1 text-[11px] font-semibold transition-colors ${
                      attr.primaryKey
                        ? 'border-accent/40 bg-accent/15 text-accent'
                        : 'border-border bg-surface text-muted hover:text-content'
                    }`}
                  >
                    Primary Key
                  </button>
                  <button
                    type="button"
                    aria-pressed={!attr.nullable}
                    disabled={attr.primaryKey}
                    onClick={() => handleAttrChange(index, 'nullable', !attr.nullable)}
                    className={`rounded-md border px-2 py-1 text-[11px] font-semibold transition-colors disabled:opacity-45 ${
                      !attr.nullable
                        ? 'border-border-strong bg-surface-3 text-content'
                        : 'border-border bg-surface text-muted hover:text-content'
                    }`}
                  >
                    Not Null
                  </button>
                  <button
                    type="button"
                    aria-pressed={attr.unique}
                    onClick={() => handleAttrChange(index, 'unique', !attr.unique)}
                    className={`rounded-md border px-2 py-1 text-[11px] font-semibold transition-colors ${
                      attr.unique
                        ? 'border-border-strong bg-surface-3 text-content'
                        : 'border-border bg-surface text-muted hover:text-content'
                    }`}
                  >
                    Unique
                  </button>
                </div>

                {/* Enum Values with Chip Tags */}
                {attr.type === 'Enum' && (
                  <div className="flex flex-col gap-1.5 border-t border-border/70 pt-2">
                    <label htmlFor={`${fieldId}-enum`} className="text-[10px] font-semibold uppercase tracking-wide text-muted">
                      Enum Values (comma separated)
                    </label>
                    <EnumValuesInput
                      id={`${fieldId}-enum`}
                      values={attr.enumValues}
                      onChange={(enumValues) => updateAttribute(node.id, index, { enumValues })}
                      onCommit={() => commitEditSession()}
                      showChips={true}
                      className="!bg-surface"
                    />
                  </div>
                )}

                {/* Validation Rules */}
                <div className="flex flex-col gap-2 border-t border-border/70 pt-2">
                  <div className="flex flex-wrap items-center gap-4">
                    <label className="flex cursor-pointer items-center gap-1.5 text-xs text-content">
                      <input
                        type="checkbox"
                        checked={!!attr.validation?.required}
                        onChange={(e) =>
                          updateAttributeValidation(node.id, index, { required: e.target.checked })
                        }
                        className="h-3.5 w-3.5 rounded accent-primary"
                      />
                      <span>Required</span>
                    </label>

                    {attr.type === 'String' && (
                      <label className="flex cursor-pointer items-center gap-1.5 text-xs text-content">
                        <input
                          type="checkbox"
                          checked={!!attr.validation?.email}
                          onChange={(e) =>
                            updateAttributeValidation(node.id, index, { email: e.target.checked })
                          }
                          className="h-3.5 w-3.5 rounded accent-primary"
                        />
                        <span>Email format</span>
                      </label>
                    )}
                  </div>

                  {attr.type === 'String' && (
                    <div className="grid grid-cols-2 gap-2">
                      <div className="flex flex-col gap-1">
                        <label htmlFor={`${fieldId}-min`} className="text-[10px] font-medium uppercase tracking-wide text-subtle">
                          Min Length
                        </label>
                        <NumericConstraintInput
                          id={`${fieldId}-min`}
                          value={attr.validation?.minSize ?? null}
                          onChange={(minSize) =>
                            updateAttributeValidation(node.id, index, { minSize })
                          }
                          onCommit={() => commitEditSession()}
                          ariaLabel={`Minimum length for ${attr.name || 'attribute'}`}
                          placeholder="0"
                          className="!bg-surface !px-2 !py-1 !text-xs"
                        />
                      </div>
                      <div className="flex flex-col gap-1">
                        <label htmlFor={`${fieldId}-max`} className="text-[10px] font-medium uppercase tracking-wide text-subtle">
                          Max Length
                        </label>
                        <NumericConstraintInput
                          id={`${fieldId}-max`}
                          value={attr.validation?.maxSize ?? null}
                          onChange={(maxSize) =>
                            updateAttributeValidation(node.id, index, { maxSize })
                          }
                          onCommit={() => commitEditSession()}
                          ariaLabel={`Maximum length for ${attr.name || 'attribute'}`}
                          placeholder="255"
                          className="!bg-surface !px-2 !py-1 !text-xs"
                        />
                      </div>
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {/* Connected Relationships + Quick-Connect */}
      <section className="flex flex-col gap-2.5 border-t border-border pt-4">
        <div className="flex items-center justify-between">
          <h4 className="section-label mb-0 flex items-center gap-1.5">
            <Link2 size={13} aria-hidden="true" />
            <span>Relationships ({connectedEdges.length})</span>
          </h4>
          {nodes.length >= 1 && (
            <button
              type="button"
              onClick={() => {
                const defaultTarget = nodes.find((n) => n.id !== node.id)?.id ?? node.id;
                setRelTargetId(defaultTarget);
                setIsAddRelOpen((prev) => !prev);
              }}
              aria-expanded={isAddRelOpen}
              className="btn btn-secondary btn-sm !py-1 !px-2"
            >
              <Plus size={12} aria-hidden="true" />
              <span>Connect</span>
            </button>
          )}
        </div>

        {isAddRelOpen && (
          <form
            onSubmit={handleQuickConnect}
            className="flex flex-col gap-2.5 rounded-lg border border-accent/35 bg-surface-2 p-3"
          >
            <div className="flex flex-col gap-1">
              <label htmlFor={`${idPrefix}-rel-target`} className="field-label">
                Target Entity
              </label>
              <select
                id={`${idPrefix}-rel-target`}
                value={relTargetId}
                onChange={(e) => setRelTargetId(e.target.value)}
                className="select !bg-surface !py-1.5 !text-xs"
              >
                {nodes.map((n) => (
                  <option key={n.id} value={n.id}>
                    {n.data.name}
                    {n.id === node.id ? ' (self-reference)' : ''}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex flex-col gap-1">
              <label htmlFor={`${idPrefix}-rel-type`} className="field-label">
                Cardinality
              </label>
              <select
                id={`${idPrefix}-rel-type`}
                value={relType}
                onChange={(e) => setRelType(e.target.value as RelationshipConfig['type'])}
                className="select !bg-surface !py-1.5 !text-xs"
              >
                <option value="ONE_TO_MANY">One to Many (1:N)</option>
                <option value="MANY_TO_ONE">Many to One (N:1)</option>
                <option value="ONE_TO_ONE">One to One (1:1)</option>
                <option value="MANY_TO_MANY">Many to Many (M:N)</option>
              </select>
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setIsAddRelOpen(false)}
                className="btn btn-ghost btn-sm"
              >
                Cancel
              </button>
              <button type="submit" className="btn btn-accent btn-sm">
                Create Relation
              </button>
            </div>
          </form>
        )}

        {connectedEdges.length === 0 ? (
          <div className="rounded-md border border-dashed border-border bg-surface-2 px-3 py-4 text-center text-xs text-muted">
            No relationships yet. Drag from any edge port or click Connect above.
          </div>
        ) : (
          <div className="flex flex-col gap-1.5">
            {connectedEdges.map((edge) => {
              const cfg = (edge.data ?? {}) as Partial<RelationshipConfig>;
              const rType = (cfg.type || 'ONE_TO_MANY') as RelationshipType;
              const color = getRelationshipColor(rType, theme);
              const sourceEntity = nodes.find((n) => n.id === edge.source)?.data.name ?? '?';
              const targetEntity = nodes.find((n) => n.id === edge.target)?.data.name ?? '?';

              return (
                <button
                  key={edge.id}
                  type="button"
                  onClick={() => setSelectedEdgeId(edge.id, true)}
                  className="flex items-center justify-between gap-2 rounded-md border border-border bg-surface-2 px-2.5 py-2 text-left text-xs transition-colors hover:border-accent hover:bg-surface-hover"
                >
                  <div className="flex min-w-0 items-center gap-1.5">
                    <span
                      style={{ color, borderColor: color }}
                      className="shrink-0 rounded border px-1.5 py-0.5 font-mono text-[10px] font-semibold"
                    >
                      {EDGE_LABELS[rType]}
                    </span>
                    <span className="truncate font-medium text-content">{sourceEntity}</span>
                    <ArrowRight size={11} className="shrink-0 text-subtle" aria-hidden="true" />
                    <span className="truncate font-medium text-content">{targetEntity}</span>
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </section>

      {/* Generated Service & Endpoints for this Entity */}
      <section className="flex flex-col gap-2.5 border-t border-border pt-4">
        <div className="flex items-center justify-between gap-2">
          <h4 className="section-label mb-0 flex items-center gap-1.5">
            <Layers size={13} aria-hidden="true" />
            <span>{entityService?.name || `${name || 'Entity'}Service`}</span>
          </h4>
          {entityService && (
            <span
              className={`rounded-full border px-2 py-0.5 text-[0.62rem] font-semibold ${
                entityService.enabled
                  ? 'border-success/35 bg-success/10 text-success'
                  : 'border-border bg-surface-2 text-subtle'
              }`}
            >
              {entityService.enabled ? `${serviceOps.length} op${serviceOps.length === 1 ? '' : 's'}` : 'Disabled'}
            </span>
          )}
        </div>

        {entityService?.enabled && serviceOps.length > 0 && (
          <>
            {entityService.basePath && (
              <div className="font-mono text-[0.68rem] text-muted">{entityService.basePath}</div>
            )}
            <div className="flex flex-wrap gap-1.5">
              {serviceOps.map((op) => {
                const exp = op.exposure;
                const badge =
                  exp?.kind === 'rest'
                    ? exp.httpMethod ?? 'POST'
                    : exp?.kind === 'internal'
                      ? 'INT'
                      : exp?.kind === 'schedule'
                        ? 'CRON'
                        : exp?.kind === 'webhook'
                          ? 'HOOK'
                          : 'EVT';
                return (
                  <button
                    key={op.id}
                    type="button"
                    onClick={() => {
                      setActiveWorkflow(op.id);
                      requestWorkflowTab();
                    }}
                    className="inline-flex items-center gap-1 rounded-md border border-border bg-surface-2 px-2 py-1 text-[0.68rem] font-medium text-content transition-colors hover:border-accent hover:bg-surface-hover"
                    title={`Open ${entityService.name}.${op.methodName ?? op.name} in Services`}
                  >
                    <span className="font-mono text-[0.6rem] font-bold text-accent">{badge}</span>
                    <span>{op.methodName ?? op.name}</span>
                    {op.crudRole && op.customized && (
                      <span className="h-1.5 w-1.5 rounded-full bg-warning" title="Customized" aria-hidden="true" />
                    )}
                  </button>
                );
              })}
            </div>
          </>
        )}

        {entityService && !entityService.enabled && (
          <p className="rounded-md border border-dashed border-border bg-surface-2 px-2.5 py-2 text-xs text-muted">
            Service &amp; Controller generation is disabled for <strong>{name}</strong> (Entity &amp; Repository remain generated).
          </p>
        )}

        <div className="flex gap-1.5">
          <button
            type="button"
            data-testid="erd-customize-service"
            disabled={!name}
            onClick={() => {
              if (!name) return;
              if (entityService?.enabled && serviceOps[0]) {
                setActiveWorkflow(serviceOps[0].id);
                requestWorkflowTab();
              } else {
                const erdEnt = erdEntitiesFromGraph(nodes, edges).find((e) => e.name === name);
                if (erdEnt) enableEntityService(erdEnt);
                requestWorkflowTab();
              }
            }}
            className="btn btn-primary btn-sm flex-1 justify-center"
          >
            <span>{entityService?.enabled ? 'Customize Service' : 'Enable Service'}</span>
            <ArrowUpRight size={13} aria-hidden="true" />
          </button>
          <button
            type="button"
            data-testid="erd-new-workflow-for-entity"
            disabled={!name}
            onClick={() => {
              if (!name) return;
              if (entityService) openNewOperationForService(entityService.id, name);
              else openNewWorkflowForEntity(name);
            }}
            className="btn btn-secondary btn-sm"
            title={`Add custom method to ${name || 'Entity'}Service`}
          >
            <Plus size={13} aria-hidden="true" />
            <span>Method</span>
          </button>
        </div>
      </section>
    </div>
  );
};
