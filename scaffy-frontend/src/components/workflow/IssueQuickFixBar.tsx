import React from 'react';
import { Wrench } from 'lucide-react';
import type { ErdEntity, Issue } from '../../workflow/graph';
import { useDiagramStore } from '../../store/useDiagramStore';
import useWorkflowStore from '../../store/useWorkflowStore';
import { useToast } from '../../hooks/useToast';

export const IssueQuickFixBar: React.FC<{
  issue: Issue;
  workflowId: string;
  entities: ErdEntity[];
  onFixed?: () => void;
}> = ({ issue, workflowId, entities, onFixed }) => {
  const addEntity = useDiagramStore((s) => s.addEntity);
  const addFieldToEntity = useDiagramStore((s) => s.addFieldToEntity);
  const markPrimaryKeyOnEntity = useDiagramStore((s) => s.markPrimaryKeyOnEntity);
  const rebindEntityInWorkflow = useWorkflowStore((s) => s.rebindEntityInWorkflow);
  const { showToast } = useToast();

  const fix = issue.fix;
  if (!fix) return null;

  if (fix.kind === 'add-field') {
    return (
      <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            const ok = addFieldToEntity(fix.entityName, {
              name: fix.fieldName,
              type: fix.suggestedType ?? 'String',
              enumValues: fix.enumValues,
            });
            if (ok) {
              showToast(`Added ${fix.fieldName} (${fix.suggestedType ?? 'String'}) to ${fix.entityName}`, 'success');
              onFixed?.();
            }
          }}
          className="inline-flex items-center gap-1 rounded border border-accent/40 bg-accent/10 px-2 py-0.5 text-[0.66rem] font-medium text-accent transition-colors hover:bg-accent/20"
        >
          <Wrench size={10} aria-hidden="true" />
          Add &ldquo;{fix.fieldName}&rdquo; to {fix.entityName}
        </button>
      </div>
    );
  }

  if (fix.kind === 'mark-pk') {
    return (
      <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            if (markPrimaryKeyOnEntity(fix.entityName)) {
              showToast(`Marked primary key on ${fix.entityName}`, 'success');
              onFixed?.();
            }
          }}
          className="inline-flex items-center gap-1 rounded border border-accent/40 bg-accent/10 px-2 py-0.5 text-[0.66rem] font-medium text-accent transition-colors hover:bg-accent/20"
        >
          <Wrench size={10} aria-hidden="true" />
          Mark PK on {fix.entityName}
        </button>
      </div>
    );
  }

  if (fix.kind === 'add-entity' || fix.kind === 'rebind-entity') {
    const missingName = fix.kind === 'add-entity' ? fix.entityName : fix.oldEntityName;
    const nodeId = fix.kind === 'rebind-entity' ? fix.nodeId : null;
    return (
      <div
        className="mt-1.5 flex flex-wrap items-center gap-1.5"
        onClick={(e) => e.stopPropagation()}
      >
        <button
          type="button"
          onClick={() => {
            addEntity(missingName);
            showToast(`Added "${missingName}" entity to ERD`, 'success');
            onFixed?.();
          }}
          className="inline-flex items-center gap-1 rounded border border-accent/40 bg-accent/10 px-2 py-0.5 text-[0.66rem] font-medium text-accent transition-colors hover:bg-accent/20"
        >
          <Wrench size={10} aria-hidden="true" />
          Create &ldquo;{missingName}&rdquo;
        </button>
        {entities.length > 0 && (
          <select
            aria-label={`Rebind ${missingName} to existing entity`}
            defaultValue=""
            onChange={(e) => {
              const target = e.target.value;
              if (!target) return;
              const count = rebindEntityInWorkflow(workflowId, missingName, target, nodeId);
              if (count > 0) {
                showToast(`Rebound ${missingName} → ${target}`, 'success');
                onFixed?.();
              }
            }}
            className="rounded border border-border bg-surface px-1.5 py-0.5 text-[0.66rem] font-medium text-content outline-none focus:border-accent"
          >
            <option value="">Rebind to…</option>
            {entities.map((ent) => (
              <option key={ent.name} value={ent.name}>
                {ent.name}
              </option>
            ))}
          </select>
        )}
      </div>
    );
  }

  return null;
};
