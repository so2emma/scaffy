import React, { useEffect, useRef } from 'react';
import { Database, Link2, SlidersHorizontal, X } from 'lucide-react';
import { useDiagramStore, InspectorTab } from '../store/useDiagramStore';
import { EntityInspectorPanel } from './EntityInspectorPanel';
import { RelationshipPanel } from './RelationshipPanel';
import { ERDDetailsPanel } from './ERDDetailsPanel';

export const InspectorDrawer: React.FC = () => {
  const inspectorOpen = useDiagramStore((state) => state.inspectorOpen);
  const inspectorTab = useDiagramStore((state) => state.inspectorTab);
  const selectedNodeId = useDiagramStore((state) => state.selectedNodeId);
  const selectedEdgeId = useDiagramStore((state) => state.selectedEdgeId);
  const setInspectorOpen = useDiagramStore((state) => state.setInspectorOpen);
  const setInspectorTab = useDiagramStore((state) => state.setInspectorTab);
  const bodyRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (bodyRef.current) bodyRef.current.scrollTop = 0;
  }, [selectedNodeId, selectedEdgeId, inspectorTab]);

  if (!inspectorOpen) return null;

  const tabs: Array<{
    id: InspectorTab;
    label: string;
    icon: React.FC<{ size?: number; className?: string }>;
    hasSelection?: boolean;
  }> = [
    { id: 'entity', label: 'Entity', icon: SlidersHorizontal, hasSelection: !!selectedNodeId },
    { id: 'relationship', label: 'Relation', icon: Link2, hasSelection: !!selectedEdgeId },
    { id: 'details', label: 'Details', icon: Database },
  ];

  return (
    <aside
      aria-label="Schema inspector"
      data-testid="inspector-drawer"
      className="max-md:absolute max-md:inset-y-0 max-md:right-0 max-md:z-30 flex h-full w-80 max-w-full shrink-0 flex-col border-l border-border bg-surface xl:w-[344px]"
    >
      {/* Tab Header */}
      <div className="flex h-11 shrink-0 items-center justify-between gap-2 border-b border-border px-2.5">
        <div
          role="tablist"
          aria-label="Inspector sections"
          className="flex flex-1 items-center gap-1 rounded-md bg-surface-2 p-0.5"
        >
          {tabs.map(({ id, label, icon: Icon, hasSelection }) => {
            const active = inspectorTab === id;
            return (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setInspectorTab(id)}
                className={`relative flex flex-1 items-center justify-center gap-1.5 rounded px-2 py-1 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-accent ${
                  active
                    ? 'bg-surface text-content shadow-xs'
                    : 'text-muted hover:text-content'
                }`}
              >
                <Icon size={13} aria-hidden="true" />
                <span>{label}</span>
                {hasSelection && !active && (
                  <span
                    className="h-1.5 w-1.5 rounded-full bg-accent"
                    aria-hidden="true"
                  />
                )}
              </button>
            );
          })}
        </div>

        <button
          type="button"
          onClick={() => setInspectorOpen(false)}
          title="Close Inspector"
          aria-label="Close Inspector"
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-muted transition-colors hover:bg-surface-hover hover:text-content focus-visible:outline-2 focus-visible:outline-accent"
        >
          <X size={15} aria-hidden="true" />
        </button>
      </div>

      {/* Tab Body */}
      <div ref={bodyRef} className="scroll-thin min-h-0 flex-1 overflow-y-auto p-4">
        {inspectorTab === 'entity' && <EntityInspectorPanel />}
        {inspectorTab === 'relationship' && <RelationshipPanel />}
        {inspectorTab === 'details' && <ERDDetailsPanel />}
      </div>
    </aside>
  );
};
