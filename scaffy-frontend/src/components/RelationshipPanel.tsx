import React, { useId } from 'react';
import { ArrowRight, Trash2 } from 'lucide-react';
import { useDiagramStore, RelationshipConfig } from '../store/useDiagramStore';
import { EDGE_LABELS, RelationshipType, getRelationshipColor } from './RelationshipEdge';

export const RelationshipPanel: React.FC = () => {
  const idPrefix = useId();
  const selectedEdgeId = useDiagramStore((state) => state.selectedEdgeId);
  const edges = useDiagramStore((state) => state.edges);
  const nodes = useDiagramStore((state) => state.nodes);
  const theme = useDiagramStore((state) => state.theme);
  const updateRelationship = useDiagramStore((state) => state.updateRelationship);
  const removeRelationship = useDiagramStore((state) => state.removeRelationship);
  const commitEditSession = useDiagramStore((state) => state.commitEditSession);
  const focusEntity = useDiagramStore((state) => state.focusEntity);
  const setInspectorTab = useDiagramStore((state) => state.setInspectorTab);

  const edge = edges.find((e) => e.id === selectedEdgeId);
  if (!edge) {
    return (
      <div className="flex flex-col items-center justify-center gap-3 rounded-lg border border-dashed border-border bg-surface-2 px-4 py-10 text-center">
        <p className="text-sm font-medium text-content">No relationship selected</p>
        <p className="text-xs text-muted">
          Click any relationship line or cardinality badge on the canvas to configure mappings,
          optionality, and cascade rules.
        </p>
        <button
          type="button"
          onClick={() => setInspectorTab('details')}
          className="btn btn-secondary btn-sm mt-1"
        >
          View Schema Details
        </button>
      </div>
    );
  }

  const sourceNode = nodes.find((n) => n.id === edge.source);
  const targetNode = nodes.find((n) => n.id === edge.target);
  const config = edge.data as unknown as RelationshipConfig;

  if (!sourceNode || !targetNode || !config) return null;

  const relType = (config.type || 'ONE_TO_MANY') as RelationshipType;
  const edgeColor = getRelationshipColor(relType, theme);

  const handleTypeChange = (type: RelationshipConfig['type']) =>
    updateRelationship(edge.id, { type });

  const handleFieldChange = (key: 'fromField' | 'toField' | 'joinTable', value: string) => {
    updateRelationship(edge.id, { [key]: value });
  };

  const handleNullableChange = (key: 'fromNullable' | 'toNullable', checked: boolean) => {
    updateRelationship(edge.id, { [key]: checked });
  };

  const handleCascadeToggle = (cascadeOption: string) => {
    const current = config.cascade || [];
    const updated = current.includes(cascadeOption)
      ? current.filter((c) => c !== cascadeOption)
      : [...current, cascadeOption];
    updateRelationship(edge.id, { cascade: updated });
  };

  return (
    <div className="flex flex-col gap-5">
      {/* Connected Endpoints */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-surface-2 px-3.5 py-2.5 text-xs">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => focusEntity(sourceNode.id, true)}
            className="rounded border border-border bg-surface px-2 py-0.5 font-semibold text-content transition-colors hover:border-accent hover:text-accent"
          >
            {sourceNode.data.name}
          </button>
          <ArrowRight size={13} className="text-subtle" aria-hidden="true" />
          <button
            type="button"
            onClick={() => focusEntity(targetNode.id, true)}
            className="rounded border border-border bg-surface px-2 py-0.5 font-semibold text-content transition-colors hover:border-accent hover:text-accent"
          >
            {targetNode.data.name}
          </button>
        </div>
        <span
          style={{ color: edgeColor, borderColor: edgeColor }}
          className="rounded border px-2 py-0.5 font-mono text-[11px] font-semibold"
        >
          {EDGE_LABELS[relType]}
        </span>
      </div>

      {/* Cardinality */}
      <div className="flex flex-col gap-1.5">
        <label htmlFor={`${idPrefix}-type`} className="field-label">
          Relationship Type
        </label>
        <select
          id={`${idPrefix}-type`}
          className="select !py-2 !text-sm"
          value={config.type}
          onChange={(e) => handleTypeChange(e.target.value as RelationshipConfig['type'])}
        >
          <option value="ONE_TO_ONE">One to One (1:1)</option>
          <option value="ONE_TO_MANY">One to Many (1:N)</option>
          <option value="MANY_TO_ONE">Many to One (N:1)</option>
          <option value="MANY_TO_MANY">Many to Many (M:N)</option>
        </select>
      </div>

      {/* Field Mappings */}
      <section className="flex flex-col gap-3 rounded-lg border border-border bg-surface-2 p-3.5">
        <h4 className="section-label mb-0">Field Mappings</h4>

        <div className="flex flex-col gap-1">
          <label htmlFor={`${idPrefix}-from`} className="text-xs font-medium text-muted">
            Field in <strong className="text-content">{sourceNode.data.name}</strong> (fromField)
          </label>
          <input
            id={`${idPrefix}-from`}
            type="text"
            autoCorrect="off"
            autoCapitalize="none"
            spellCheck={false}
            className="input !bg-surface !py-1.5 font-mono !text-xs"
            value={config.fromField}
            onChange={(e) => handleFieldChange('fromField', e.target.value)}
            onBlur={() => commitEditSession()}
            placeholder="e.g. orders"
          />
        </div>

        <div className="flex flex-col gap-1">
          <label htmlFor={`${idPrefix}-to`} className="text-xs font-medium text-muted">
            Field in <strong className="text-content">{targetNode.data.name}</strong> (toField —
            optional)
          </label>
          <input
            id={`${idPrefix}-to`}
            type="text"
            autoCorrect="off"
            autoCapitalize="none"
            spellCheck={false}
            className="input !bg-surface !py-1.5 font-mono !text-xs"
            value={config.toField || ''}
            onChange={(e) => handleFieldChange('toField', e.target.value)}
            onBlur={() => commitEditSession()}
            placeholder="Leave empty for unidirectional"
          />
        </div>
      </section>

      {/* Nullability / Crow's Foot Optionality */}
      <section className="flex flex-col gap-2.5 rounded-lg border border-border bg-surface-2 p-3.5">
        <h4 className="section-label mb-0">Nullability (FK Optionality)</h4>

        <label
          htmlFor={`${idPrefix}-from-null`}
          className="flex cursor-pointer items-center justify-between gap-2 rounded-md border border-border bg-surface px-3 py-2 transition-colors hover:border-border-strong"
        >
          <div className="flex flex-col">
            <span className="text-xs font-medium text-content">
              {sourceNode.data.name} reference nullable
            </span>
            <span className="text-[11px] text-muted">
              {config.fromNullable ? 'Optional (circle marker)' : 'Mandatory (bar marker)'}
            </span>
          </div>
          <input
            id={`${idPrefix}-from-null`}
            type="checkbox"
            className="h-4 w-4 cursor-pointer accent-accent"
            checked={config.fromNullable}
            onChange={(e) => handleNullableChange('fromNullable', e.target.checked)}
          />
        </label>

        <label
          htmlFor={`${idPrefix}-to-null`}
          className="flex cursor-pointer items-center justify-between gap-2 rounded-md border border-border bg-surface px-3 py-2 transition-colors hover:border-border-strong"
        >
          <div className="flex flex-col">
            <span className="text-xs font-medium text-content">
              {targetNode.data.name} reference nullable
            </span>
            <span className="text-[11px] text-muted">
              {config.toNullable ? 'Optional (circle marker)' : 'Mandatory (bar marker)'}
            </span>
          </div>
          <input
            id={`${idPrefix}-to-null`}
            type="checkbox"
            className="h-4 w-4 cursor-pointer accent-accent"
            checked={config.toNullable}
            onChange={(e) => handleNullableChange('toNullable', e.target.checked)}
          />
        </label>
      </section>

      {config.type === 'MANY_TO_MANY' && (
        <section className="flex flex-col gap-2 rounded-lg border border-border bg-surface-2 p-3.5">
          <label htmlFor={`${idPrefix}-join`} className="field-label">
            Join Table Name
          </label>
          <input
            id={`${idPrefix}-join`}
            type="text"
            autoCorrect="off"
            autoCapitalize="none"
            spellCheck={false}
            className="input !bg-surface !py-1.5 font-mono !text-xs"
            value={config.joinTable || ''}
            onChange={(e) => handleFieldChange('joinTable', e.target.value)}
            onBlur={() => commitEditSession()}
            placeholder="e.g. author_books"
          />
        </section>
      )}

      {/* JPA Cascade Policies */}
      <section className="flex flex-col gap-2">
        <span className="section-label mb-0">JPA Cascade Policies</span>
        <div className="flex flex-wrap gap-2">
          {['PERSIST', 'MERGE', 'REMOVE'].map((option) => {
            const isSelected = config.cascade?.includes(option);
            return (
              <button
                key={option}
                type="button"
                aria-pressed={!!isSelected}
                className={`rounded-md border px-3 py-1.5 text-[11px] font-semibold uppercase tracking-wide transition-colors ${
                  isSelected
                    ? 'border-accent bg-accent text-primary-fg'
                    : 'border-border bg-surface-2 text-muted hover:border-border-strong hover:text-content'
                }`}
                onClick={() => handleCascadeToggle(option)}
              >
                {option}
              </button>
            );
          })}
        </div>
      </section>

      <div className="pt-2">
        <button
          type="button"
          className="btn btn-danger w-full"
          onClick={() => removeRelationship(edge.id)}
        >
          <Trash2 size={15} aria-hidden="true" />
          <span>Delete Relationship</span>
        </button>
      </div>
    </div>
  );
};
