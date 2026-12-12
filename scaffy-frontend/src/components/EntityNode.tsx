import React, { useMemo, useState } from 'react';
import { Handle, Position, NodeProps } from '@xyflow/react';
import {
  AlertTriangle,
  Copy,
  Database,
  KeyRound,
  Plus,
  Settings,
  SlidersHorizontal,
  Table2,
  Trash2,
} from 'lucide-react';
import { entityErrorTarget, useDiagramStore, Attribute } from '../store/useDiagramStore';
import { EnumValuesInput, NumericConstraintInput } from './EnumValuesInput';

export const ATTRIBUTE_TYPES = [
  'String',
  'Integer',
  'Long',
  'UUID',
  'Boolean',
  'LocalDate',
  'LocalDateTime',
  'BigDecimal',
  'Enum',
] as const;

export const EntityNode: React.FC<NodeProps> = ({ id, selected }) => {
  const node = useDiagramStore((state) => state.nodes.find((n) => n.id === id));
  const edges = useDiagramStore((state) => state.edges);
  const validationErrors = useDiagramStore((state) => state.validationErrors);
  const compactMode = useDiagramStore((state) => state.compactMode);
  const selectedNodeId = useDiagramStore((state) => state.selectedNodeId);
  const selectedEdgeId = useDiagramStore((state) => state.selectedEdgeId);
  const hoveredNodeId = useDiagramStore((state) => state.hoveredNodeId);
  const hoveredEdgeId = useDiagramStore((state) => state.hoveredEdgeId);

  const updateEntityName = useDiagramStore((state) => state.updateEntityName);
  const updateEntityTableName = useDiagramStore((state) => state.updateEntityTableName);
  const updateEntitySoftDelete = useDiagramStore((state) => state.updateEntitySoftDelete);
  const removeEntity = useDiagramStore((state) => state.removeEntity);
  const duplicateEntity = useDiagramStore((state) => state.duplicateEntity);
  const setSelectedNodeId = useDiagramStore((state) => state.setSelectedNodeId);
  const setHoveredNodeId = useDiagramStore((state) => state.setHoveredNodeId);
  const commitEditSession = useDiagramStore((state) => state.commitEditSession);

  const addAttribute = useDiagramStore((state) => state.addAttribute);
  const updateAttribute = useDiagramStore((state) => state.updateAttribute);
  const removeAttribute = useDiagramStore((state) => state.removeAttribute);
  const updateAttributeValidation = useDiagramStore((state) => state.updateAttributeValidation);

  const [expandedAttrId, setExpandedAttrId] = useState<string | null>(null);

  const focusState = useMemo(() => {
    const activeEdgeId = hoveredEdgeId || selectedEdgeId;
    const activeNodeId = hoveredNodeId || selectedNodeId;
    if (!activeEdgeId && !activeNodeId) {
      return { isFocused: false, isConnected: false, isDimmed: false };
    }

    if (activeEdgeId) {
      const edge = edges.find((e) => e.id === activeEdgeId);
      if (!edge) return { isFocused: false, isConnected: false, isDimmed: false };
      const isEndpoint = edge.source === id || edge.target === id;
      return { isFocused: false, isConnected: isEndpoint, isDimmed: !isEndpoint };
    }

    if (activeNodeId === id) {
      return { isFocused: true, isConnected: true, isDimmed: false };
    }

    const isNeighbor = edges.some(
      (e) =>
        (e.source === activeNodeId && e.target === id) ||
        (e.target === activeNodeId && e.source === id),
    );
    return { isFocused: false, isConnected: isNeighbor, isDimmed: !isNeighbor };
  }, [edges, hoveredEdgeId, hoveredNodeId, id, selectedEdgeId, selectedNodeId]);

  if (!node) return null;

  const { name, tableName, attributes } = node.data;
  const nodeErrors = validationErrors.filter((e) => entityErrorTarget(e) === name.trim());
  const hasError = nodeErrors.length > 0;
  const isSelected = Boolean(selected || selectedNodeId === id);

  const handleAttributeChange = (index: number, key: keyof Attribute, val: unknown) => {
    updateAttribute(id, index, { [key]: val } as Partial<Attribute>);
  };

  const flagBtn = (active: boolean, kind: 'pk' | 'flag') =>
    `nodrag nopan rounded px-1 py-0.5 text-[10px] font-semibold leading-tight transition-colors disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-accent ${
      active
        ? kind === 'pk'
          ? 'bg-[var(--key)]/10 text-[var(--key)] border border-[var(--key)]/30'
          : 'bg-surface-3 text-content border border-border-strong'
        : 'text-subtle hover:bg-surface-hover hover:text-content border border-transparent'
    }`;

  const cardBorderClass = hasError
    ? 'border-danger'
    : isSelected
      ? 'border-accent'
      : focusState.isConnected
        ? 'border-accent/60'
        : 'border-border-strong hover:border-muted';

  return (
    <div
      onMouseEnter={() => setHoveredNodeId(id)}
      onMouseLeave={() => setHoveredNodeId(null)}
      data-entity-id={id}
      data-entity-name={name}
      data-compact-mode={compactMode ? 'true' : 'false'}
      data-selected={isSelected}
      className={`diagram-card relative border bg-surface transition-colors duration-150 ${
        compactMode ? 'w-[300px]' : 'w-[368px]'
      } ${cardBorderClass} ${focusState.isDimmed ? 'opacity-55' : 'opacity-100'}`}
    >
      {/* 4-sided connection ports (used with ConnectionMode.Loose so every side works as source or target) */}
      <Handle type="source" position={Position.Top} id="top" />
      <Handle type="source" position={Position.Right} id="right" />
      <Handle type="source" position={Position.Bottom} id="bottom" />
      <Handle type="source" position={Position.Left} id="left" />

      {hasError && (
        <div
          className="nodrag nopan absolute -right-2 -top-2 z-10 flex h-5 w-5 items-center justify-center rounded-full bg-danger text-white shadow-sm"
          title={nodeErrors.map((e) => e.message).join('\n')}
          aria-label={`${nodeErrors.length} validation error${nodeErrors.length > 1 ? 's' : ''}`}
        >
          <AlertTriangle size={12} aria-hidden="true" />
        </div>
      )}

      {compactMode ? (
        /* Compact Schema Overview Card */
        <div>
          <div className="flex items-center justify-between gap-2 rounded-t-[9px] border-b border-border bg-surface-2 px-3 py-2">
            <div className="flex min-w-0 items-center gap-1.5">
              <Database
                size={13}
                className="shrink-0 cursor-grab text-content active:cursor-grabbing"
                aria-hidden="true"
              />
              <div className="min-w-0">
                <div className="truncate text-sm font-semibold text-content">
                  {name || 'Unnamed Entity'}
                </div>
                {tableName && (
                  <div className="truncate font-mono text-[10px] text-muted">{tableName}</div>
                )}
              </div>
            </div>
            <div className="nodrag nopan flex shrink-0 items-center gap-1">
              {node.data.softDelete && (
                <span
                  className="rounded border border-border bg-surface px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-wide text-muted"
                  title="Soft-Delete enabled (deletedAt)"
                >
                  SD
                </span>
              )}
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setSelectedNodeId(id, true);
                }}
                title="Edit entity in Inspector"
                aria-label={`Inspect ${name}`}
                className="rounded p-1 text-subtle transition-colors hover:bg-surface-hover hover:text-accent"
              >
                <SlidersHorizontal size={13} aria-hidden="true" />
              </button>
            </div>
          </div>

          <div className="divide-y divide-border/60 px-3 py-1.5">
            {attributes.length === 0 ? (
              <div className="py-2 text-center text-xs text-subtle">No attributes</div>
            ) : (
              attributes.map((attr, index) => {
                const attrKey = attr.id || `${id}-attr-${index}`;
                return (
                  <div
                    key={attrKey}
                    className="flex items-center justify-between gap-2 py-1 text-xs"
                  >
                    <div className="flex min-w-0 items-center gap-1.5">
                      {attr.primaryKey ? (
                        <KeyRound size={11} className="shrink-0 text-[var(--key)]" aria-hidden="true" />
                      ) : (
                        <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-border-strong" />
                      )}
                      <span className="truncate font-mono font-medium text-content">
                        {attr.name || 'unnamed'}
                      </span>
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                      <span className="font-mono text-[11px] text-muted">
                        {attr.type === 'Enum'
                          ? `Enum(${attr.enumValues?.length ?? 0})`
                          : attr.type}
                      </span>
                      {attr.primaryKey && (
                        <span className="rounded bg-[var(--key)]/10 px-1 py-0.5 text-[9px] font-semibold text-[var(--key)]">
                          PK
                        </span>
                      )}
                      {!attr.nullable && !attr.primaryKey && (
                        <span className="rounded bg-surface-3 px-1 py-0.5 text-[9px] font-semibold text-muted">
                          NN
                        </span>
                      )}
                      {attr.unique && !attr.primaryKey && (
                        <span className="rounded bg-surface-3 px-1 py-0.5 text-[9px] font-semibold text-muted">
                          UQ
                        </span>
                      )}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      ) : (
        /* Full Inline-Editing Card */
        <>
          {/* Header (outer strip is draggable; inputs and buttons use nodrag nopan) */}
          <div className="flex flex-col gap-2 rounded-t-[9px] border-b border-border bg-surface-2 px-3.5 py-2.5">
            <div className="flex items-center gap-1.5">
              <Database
                size={17}
                className="shrink-0 cursor-grab text-content active:cursor-grabbing"
                aria-hidden="true"
              />
              <input
                type="text"
                aria-label="Entity name"
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                className="nodrag nopan min-w-0 flex-1 rounded border border-transparent bg-transparent px-1.5 py-0.5 text-[15px] font-semibold text-content outline-none transition-colors hover:bg-surface-hover focus:border-accent focus:bg-surface"
                value={name}
                onChange={(e) => updateEntityName(id, e.target.value)}
                onBlur={() => commitEditSession()}
                placeholder="EntityName"
              />
              <div className="nodrag nopan flex shrink-0 items-center gap-0.5">
                <button
                  type="button"
                  className="nodrag nopan rounded p-1.5 text-subtle transition-colors hover:bg-surface-hover hover:text-accent focus-visible:outline-2 focus-visible:outline-accent"
                  onClick={(e) => {
                    e.stopPropagation();
                    setSelectedNodeId(id, true);
                  }}
                  title="Open in Entity Inspector"
                  aria-label={`Inspect ${name}`}
                >
                  <SlidersHorizontal size={14} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className="nodrag nopan rounded p-1.5 text-subtle transition-colors hover:bg-surface-hover hover:text-content focus-visible:outline-2 focus-visible:outline-accent"
                  onClick={(e) => {
                    e.stopPropagation();
                    duplicateEntity(id);
                  }}
                  title="Duplicate Entity"
                  aria-label={`Duplicate ${name}`}
                >
                  <Copy size={14} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className="nodrag nopan rounded p-1.5 text-subtle transition-colors hover:bg-danger/15 hover:text-danger focus-visible:outline-2 focus-visible:outline-danger"
                  onClick={(e) => {
                    e.stopPropagation();
                    removeEntity(id);
                  }}
                  title="Delete Entity"
                  aria-label={`Delete ${name}`}
                >
                  <Trash2 size={14} aria-hidden="true" />
                </button>
              </div>
            </div>

            <div className="flex items-center gap-2">
              <div className="nodrag nopan relative min-w-0 flex-1">
                <Table2
                  size={12}
                  className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-subtle"
                  aria-hidden="true"
                />
                <input
                  type="text"
                  aria-label="Database table name"
                  autoCorrect="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  className="nodrag nopan input !bg-surface !py-1 !pl-6 !pr-2 font-mono !text-xs"
                  value={tableName}
                  onChange={(e) => updateEntityTableName(id, e.target.value)}
                  onBlur={() => commitEditSession()}
                  placeholder="table_name (optional)"
                />
              </div>
              <label
                htmlFor={`softdelete-${id}`}
                title="Soft-Delete (adds deletedAt)"
                className="nodrag nopan inline-flex shrink-0 cursor-pointer select-none items-center gap-1.5 rounded-md border border-border bg-surface px-2 py-1 text-[11px] font-medium text-muted transition-colors hover:border-border-strong hover:text-content"
              >
                <input
                  type="checkbox"
                  id={`softdelete-${id}`}
                  checked={!!node.data.softDelete}
                  onChange={(e) => updateEntitySoftDelete(id, e.target.checked)}
                  className="nodrag nopan h-3.5 w-3.5 cursor-pointer rounded accent-primary"
                />
                <span>Soft-Delete</span>
              </label>
            </div>
          </div>

          {/* Attributes CSS Grid */}
          <div className="px-3 py-2.5">
            <div className="grid grid-cols-[minmax(0,1fr)_110px_80px_46px] items-center gap-1 pb-1 text-[10px] font-semibold uppercase tracking-wider text-subtle">
              <span>Field</span>
              <span>Type</span>
              <span className="text-center">Flags</span>
              <span className="w-[46px]" aria-hidden="true" />
            </div>

            <div className="divide-y divide-border/70">
              {attributes.map((attr, index) => {
                const attrKey = attr.id || `${id}-attr-${index}`;
                const isExpanded = expandedAttrId === attrKey;
                const hasValidation = Boolean(
                  attr.validation?.required ||
                    attr.validation?.email ||
                    attr.validation?.minSize !== null && attr.validation?.minSize !== undefined ||
                    attr.validation?.maxSize !== null && attr.validation?.maxSize !== undefined,
                );

                return (
                  <div key={attrKey} className="py-1">
                    <div className="grid grid-cols-[minmax(0,1fr)_110px_80px_46px] items-center gap-1">
                      {/* Field Name */}
                      <div className="flex min-w-0 items-center gap-1">
                        {attr.primaryKey && (
                          <KeyRound
                            size={11}
                            className="shrink-0 text-[var(--key)]"
                            aria-hidden="true"
                          />
                        )}
                        <input
                          type="text"
                          aria-label={`Attribute ${index + 1} name`}
                          autoCorrect="off"
                          autoCapitalize="none"
                          spellCheck={false}
                          className="nodrag nopan min-w-0 w-full rounded border border-transparent bg-transparent px-1 py-1 font-mono text-xs text-content outline-none transition-colors hover:bg-surface-hover focus:border-accent focus:bg-surface-2"
                          value={attr.name}
                          onChange={(e) => handleAttributeChange(index, 'name', e.target.value)}
                          onBlur={() => commitEditSession()}
                          placeholder="fieldName"
                        />
                      </div>

                      {/* Data Type */}
                      <select
                        aria-label={`Attribute ${attr.name || index + 1} type`}
                        className="nodrag nopan select w-[110px] !border-transparent !bg-surface-2 hover:!border-border-strong focus:!border-accent !px-1 !py-1 font-mono !text-[11px] tracking-tight text-content"
                        value={attr.type}
                        onChange={(e) => {
                          handleAttributeChange(index, 'type', e.target.value);
                          if (e.target.value !== 'String') {
                            updateAttributeValidation(id, index, {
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

                      {/* Constraints */}
                      <div className="nodrag nopan flex items-center justify-end gap-0.5">
                        <button
                          type="button"
                          aria-pressed={attr.primaryKey}
                          className={flagBtn(attr.primaryKey, 'pk')}
                          onClick={() => {
                            const nextPk = !attr.primaryKey;
                            updateAttribute(
                              id,
                              index,
                              nextPk ? { primaryKey: true, nullable: false } : { primaryKey: false },
                            );
                          }}
                          title="Primary Key"
                        >
                          PK
                        </button>
                        <button
                          type="button"
                          aria-pressed={!attr.nullable}
                          className={flagBtn(!attr.nullable, 'flag')}
                          disabled={attr.primaryKey}
                          onClick={() => handleAttributeChange(index, 'nullable', !attr.nullable)}
                          title="Not Null"
                        >
                          NN
                        </button>
                        <button
                          type="button"
                          aria-pressed={attr.unique}
                          className={flagBtn(attr.unique, 'flag')}
                          onClick={() => handleAttributeChange(index, 'unique', !attr.unique)}
                          title="Unique"
                        >
                          UQ
                        </button>
                      </div>

                      {/* Row Actions */}
                      <div className="nodrag nopan flex items-center justify-end gap-0.5">
                        <button
                          type="button"
                          aria-expanded={isExpanded}
                          className={`nodrag nopan rounded border p-1 transition-colors focus-visible:outline-2 focus-visible:outline-accent ${
                            isExpanded
                              ? 'border-accent/50 bg-accent/10 text-accent'
                              : hasValidation
                                ? 'border-transparent text-accent hover:bg-surface-hover'
                                : 'border-transparent text-subtle hover:bg-surface-hover hover:text-content'
                          }`}
                          onClick={() => setExpandedAttrId(isExpanded ? null : attrKey)}
                          title="Validation Settings"
                          aria-label={`Validation settings for ${attr.name || 'attribute'}`}
                        >
                          <Settings size={12} aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          className="nodrag nopan rounded p-1 text-subtle transition-colors hover:bg-danger/10 hover:text-danger focus-visible:outline-2 focus-visible:outline-danger"
                          onClick={() => {
                            if (expandedAttrId === attrKey) setExpandedAttrId(null);
                            removeAttribute(id, index);
                          }}
                          title="Delete Attribute"
                          aria-label={`Delete attribute ${attr.name || index + 1}`}
                        >
                          <Trash2 size={12} aria-hidden="true" />
                        </button>
                      </div>
                    </div>

                    {/* Inline Validation Panel */}
                    {isExpanded && (
                      <div className="nodrag nopan mt-1.5 rounded-md border border-border bg-surface-2 px-2.5 py-2">
                        <div className="mb-1.5 flex items-center justify-between">
                          <span className="text-[10px] font-semibold uppercase tracking-wider text-muted">
                            Validation · {attr.name || 'field'}
                          </span>
                        </div>
                        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                          <label className="nodrag nopan flex cursor-pointer items-center gap-1.5 text-xs text-content">
                            <input
                              type="checkbox"
                              checked={!!attr.validation?.required}
                              onChange={(e) =>
                                updateAttributeValidation(id, index, { required: e.target.checked })
                              }
                              className="nodrag nopan h-3.5 w-3.5 rounded accent-primary"
                            />
                            <span>Required</span>
                          </label>

                          {attr.type === 'String' && (
                            <label className="nodrag nopan flex cursor-pointer items-center gap-1.5 text-xs text-content">
                              <input
                                type="checkbox"
                                checked={!!attr.validation?.email}
                                onChange={(e) =>
                                  updateAttributeValidation(id, index, { email: e.target.checked })
                                }
                                className="nodrag nopan h-3.5 w-3.5 rounded accent-primary"
                              />
                              <span>Email</span>
                            </label>
                          )}
                        </div>

                        {attr.type === 'String' && (
                          <div className="mt-2 grid grid-cols-2 gap-2">
                            <label className="flex items-center gap-1.5 text-xs text-muted">
                              <span className="shrink-0">Min:</span>
                              <NumericConstraintInput
                                value={attr.validation?.minSize ?? null}
                                onChange={(minSize) =>
                                  updateAttributeValidation(id, index, { minSize })
                                }
                                onCommit={() => commitEditSession()}
                                ariaLabel={`Minimum length for ${attr.name || 'field'}`}
                                placeholder="0"
                                className="!h-6 !px-2 !py-0.5 !text-xs"
                              />
                            </label>
                            <label className="flex items-center gap-1.5 text-xs text-muted">
                              <span className="shrink-0">Max:</span>
                              <NumericConstraintInput
                                value={attr.validation?.maxSize ?? null}
                                onChange={(maxSize) =>
                                  updateAttributeValidation(id, index, { maxSize })
                                }
                                onCommit={() => commitEditSession()}
                                ariaLabel={`Maximum length for ${attr.name || 'field'}`}
                                placeholder="255"
                                className="!h-6 !px-2 !py-0.5 !text-xs"
                              />
                            </label>
                          </div>
                        )}
                      </div>
                    )}

                    {/* Inline Enum Values Editor directly beneath its owning Enum attribute */}
                    {attr.type === 'Enum' && (
                      <div className="nodrag nopan mt-1.5 rounded-md border border-border bg-surface-2 px-2.5 py-2">
                        <div className="mb-1 flex items-center justify-between text-[10px] font-semibold uppercase tracking-wider text-muted">
                          <span>Enum values · {attr.name || 'enum'}</span>
                          <span className="font-mono font-normal text-subtle">
                            {attr.enumValues?.length ?? 0}
                          </span>
                        </div>
                        <EnumValuesInput
                          values={attr.enumValues}
                          onChange={(enumValues) => updateAttribute(id, index, { enumValues })}
                          onCommit={() => commitEditSession()}
                          ariaLabel={`Enum values for ${attr.name || 'field'}`}
                          placeholder="PENDING, SHIPPED, DELIVERED"
                        />
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            <button
              type="button"
              className="nodrag nopan mt-2.5 flex w-full items-center justify-center gap-1.5 rounded-md border border-border bg-surface-2 py-1.5 text-xs font-medium text-muted transition-colors hover:border-accent hover:bg-surface-hover hover:text-accent focus-visible:outline-2 focus-visible:outline-accent"
              onClick={() => addAttribute(id)}
            >
              <Plus size={13} aria-hidden="true" />
              <span>Add Attribute</span>
            </button>
          </div>
        </>
      )}
    </div>
  );
};
