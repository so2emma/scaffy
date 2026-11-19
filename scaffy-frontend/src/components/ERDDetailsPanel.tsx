import React, { useMemo, useState } from 'react';
import {
  AlertCircle,
  Check,
  ChevronRight,
  Database,
  FileCheck,
  Link,
  Search,
  X,
} from 'lucide-react';
import { useDiagramStore } from '../store/useDiagramStore';
import { EDGE_LABELS, RelationshipType, getRelationshipColor } from './RelationshipEdge';

export const ERDDetailsPanel: React.FC = () => {
  const nodes = useDiagramStore((state) => state.nodes);
  const edges = useDiagramStore((state) => state.edges);
  const theme = useDiagramStore((state) => state.theme);
  const validationErrors = useDiagramStore((state) => state.validationErrors);
  const selectedNodeId = useDiagramStore((state) => state.selectedNodeId);
  const focusEntity = useDiagramStore((state) => state.focusEntity);
  const setSelectedEdgeId = useDiagramStore((state) => state.setSelectedEdgeId);

  const [entityQuery, setEntityQuery] = useState('');

  const entityCount = nodes.length;
  const relationshipCount = edges.length;
  const attributeCount = nodes.reduce((total, node) => total + node.data.attributes.length, 0);

  const relationshipsByType = useMemo(() => {
    return edges.reduce(
      (acc, edge) => {
        const edgeData = edge.data as Record<string, unknown> | undefined;
        const type = ((edgeData?.type as RelationshipType) || 'ONE_TO_MANY') as RelationshipType;
        acc[type] = (acc[type] || 0) + 1;
        return acc;
      },
      {} as Record<string, number>,
    );
  }, [edges]);

  const filteredNodes = useMemo(() => {
    const q = entityQuery.trim().toLowerCase();
    if (!q) return nodes;
    return nodes.filter(
      (n) =>
        n.data.name.toLowerCase().includes(q) ||
        (n.data.tableName && n.data.tableName.toLowerCase().includes(q)),
    );
  }, [nodes, entityQuery]);

  const handleJumpToTarget = (targetName: string) => {
    const matchingNode = nodes.find(
      (n) => n.data.name.toLowerCase() === targetName.toLowerCase(),
    );
    if (matchingNode) {
      focusEntity(matchingNode.id, true);
      return;
    }
    const matchingEdge = edges.find((e) => {
      const src = nodes.find((n) => n.id === e.source)?.data.name ?? '';
      const tgt = nodes.find((n) => n.id === e.target)?.data.name ?? '';
      return targetName.includes(src) && targetName.includes(tgt);
    });
    if (matchingEdge) {
      setSelectedEdgeId(matchingEdge.id, true);
    }
  };

  return (
    <div className="flex flex-col gap-4">
      {/* Schema Statistics */}
      <section className="flex flex-col gap-3 rounded-lg border border-border bg-surface-2 p-3.5">
        <h4 className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-muted">
          <FileCheck size={14} className="text-accent" aria-hidden="true" />
          <span>Schema Statistics</span>
        </h4>
        <div className="grid grid-cols-3 gap-2">
          <div className="flex flex-col items-center rounded-md border border-border bg-surface p-2.5">
            <div className="text-xl font-bold text-content">{entityCount}</div>
            <div className="text-[11px] text-muted">Entities</div>
          </div>
          <div className="flex flex-col items-center rounded-md border border-border bg-surface p-2.5">
            <div className="text-xl font-bold text-content">{relationshipCount}</div>
            <div className="text-[11px] text-muted">Relations</div>
          </div>
          <div className="flex flex-col items-center rounded-md border border-border bg-surface p-2.5">
            <div className="text-xl font-bold text-content">{attributeCount}</div>
            <div className="text-[11px] text-muted">Attributes</div>
          </div>
        </div>
      </section>

      {/* Validation Status */}
      <section className="flex flex-col gap-2.5 rounded-lg border border-border bg-surface-2 p-3.5">
        <h4 className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-muted">
          <AlertCircle size={14} className="text-accent" aria-hidden="true" />
          <span>Validation Status</span>
        </h4>
        {validationErrors.length === 0 ? (
          <div className="flex items-center gap-2 rounded-md border border-border bg-surface px-3 py-2 text-xs">
            <Check size={14} className="text-success" aria-hidden="true" />
            <span className="text-content">No validation errors</span>
          </div>
        ) : (
          <div className="flex flex-col gap-2">
            <div className="flex items-center gap-2 rounded-md border border-danger/30 bg-danger/10 px-3 py-2 text-xs font-medium text-danger">
              <X size={14} aria-hidden="true" />
              <span>
                {validationErrors.length} issue{validationErrors.length > 1 ? 's' : ''} found
              </span>
            </div>
            <div className="scroll-thin flex max-h-40 flex-col gap-1.5 overflow-y-auto">
              {validationErrors.map((error, idx) => (
                <button
                  key={idx}
                  type="button"
                  onClick={() => handleJumpToTarget(error.target)}
                  className="rounded-md border border-border bg-surface px-2.5 py-2 text-left text-xs transition-colors hover:border-danger/60 hover:bg-surface-hover"
                >
                  <div className="font-semibold text-content">
                    {error.target}
                    {error.property ? (
                      <span className="font-mono font-normal text-muted">.{error.property}</span>
                    ) : null}
                  </div>
                  <div className="mt-0.5 text-muted">{error.message}</div>
                </button>
              ))}
            </div>
          </div>
        )}
      </section>

      {/* Relationship Summary */}
      <section className="flex flex-col gap-2.5 rounded-lg border border-border bg-surface-2 p-3.5">
        <h4 className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-muted">
          <Link size={14} className="text-accent" aria-hidden="true" />
          <span>Relationship Summary</span>
        </h4>
        {relationshipCount === 0 ? (
          <div className="rounded-md border border-dashed border-border bg-surface p-3 text-center text-xs text-muted">
            No relationships defined
          </div>
        ) : (
          <div className="flex flex-col gap-1.5">
            {Object.entries(relationshipsByType).map(([type, count]) => {
              const relType = type as RelationshipType;
              const color = getRelationshipColor(relType, theme);
              const badge = EDGE_LABELS[relType] || type;
              return (
                <div
                  key={type}
                  className="flex items-center justify-between rounded-md border border-border bg-surface px-3 py-2 text-xs"
                >
                  <div className="flex items-center gap-2">
                    <span
                      style={{ color, borderColor: color }}
                      className="rounded border px-1.5 py-0.5 font-mono text-[10px] font-semibold"
                    >
                      {badge}
                    </span>
                    <span className="text-content">{type.replace(/_/g, ' ')}</span>
                  </div>
                  <span className="rounded-full bg-surface-2 px-2 py-0.5 font-mono text-xs font-semibold text-muted">
                    {count}
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Entity List */}
      <section className="flex flex-col gap-2.5 rounded-lg border border-border bg-surface-2 p-3.5">
        <div className="flex items-center justify-between">
          <h4 className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-muted">
            <Database size={14} className="text-accent" aria-hidden="true" />
            <span>Entity List</span>
          </h4>
          <span className="rounded-full bg-surface px-2 py-0.5 text-xs font-semibold text-muted">
            {entityCount}
          </span>
        </div>

        {nodes.length > 4 && (
          <search>
            <div className="relative">
              <Search
                size={13}
                className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-subtle"
                aria-hidden="true"
              />
              <input
                type="search"
                aria-label="Filter entities"
                value={entityQuery}
                onChange={(e) => setEntityQuery(e.target.value)}
                placeholder="Filter entities..."
                className="input !bg-surface !py-1.5 !pl-8 !text-xs"
              />
            </div>
          </search>
        )}

        {nodes.length === 0 ? (
          <div className="rounded-md border border-dashed border-border bg-surface p-4 text-center text-xs text-muted">
            No entities yet. Add one to start building.
          </div>
        ) : filteredNodes.length === 0 ? (
          <div className="rounded-md border border-dashed border-border bg-surface p-4 text-center text-xs text-muted">
            No entities match &ldquo;{entityQuery}&rdquo;
          </div>
        ) : (
          <div className="flex flex-col gap-1.5">
            {filteredNodes.map((node) => {
              const isSelected = node.id === selectedNodeId;
              return (
                <button
                  key={node.id}
                  type="button"
                  onClick={() => focusEntity(node.id, true)}
                  className={`group flex items-center justify-between rounded-md border px-3 py-2 text-left transition-colors ${
                    isSelected
                      ? 'border-accent bg-accent/10'
                      : 'border-border bg-surface hover:border-accent hover:bg-surface-hover'
                  }`}
                >
                  <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span className="truncate text-sm font-semibold text-content group-hover:text-accent">
                      {node.data.name}
                    </span>
                    <div className="flex items-center gap-2 text-[11px] text-muted">
                      <span>
                        {node.data.attributes.length} attr
                        {node.data.attributes.length !== 1 ? 's' : ''}
                      </span>
                      {node.data.tableName && (
                        <span className="truncate font-mono text-subtle">
                          · {node.data.tableName}
                        </span>
                      )}
                      {node.data.softDelete && (
                        <span className="rounded bg-surface-2 px-1.5 py-0.5 text-[9px] font-semibold uppercase text-muted">
                          Soft-Delete
                        </span>
                      )}
                    </div>
                  </div>
                  <ChevronRight
                    size={15}
                    className="shrink-0 text-subtle group-hover:text-accent"
                    aria-hidden="true"
                  />
                </button>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
};
