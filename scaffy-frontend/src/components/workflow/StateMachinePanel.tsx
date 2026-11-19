import React, { useState } from 'react';
import { AlertTriangle, GitCommit, Plus, Trash2, X } from 'lucide-react';
import type { StateMachine, Workflow } from '../../workflow/model';
import type { ErdEntity, Issue } from '../../workflow/graph';
import useWorkflowStore from '../../store/useWorkflowStore';

interface StateMachinePanelProps {
  wf: Workflow;
  entities: ErdEntity[];
  issues: Issue[];
  onClose: () => void;
}

export const StateMachinePanel: React.FC<StateMachinePanelProps> = ({ wf, entities, issues, onClose }) => {
  const addStateMachine = useWorkflowStore((s) => s.addStateMachine);
  const updateStateMachine = useWorkflowStore((s) => s.updateStateMachine);
  const deleteStateMachine = useWorkflowStore((s) => s.deleteStateMachine);
  const stateMachines = wf.stateMachines ?? [];
  const [expanded, setExpanded] = useState<string | null>(stateMachines[0]?.id ?? null);

  const handleAdd = () => {
    const id = addStateMachine(wf.id, {
      name: 'New State Machine',
      entity: '',
      field: '',
      states: [],
      transitions: [],
    });
    setExpanded(id);
  };

  const handleDelete = (smId: string) => {
    if (window.confirm('Delete this state machine? Workflow steps using it will break.')) {
      deleteStateMachine(wf.id, smId);
      if (expanded === smId) setExpanded(null);
    }
  };

  const smIssues = issues.filter((i) => i.nodeId === null);

  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center gap-3 border-b border-border px-4 py-3">
        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-indigo-500/15 text-indigo-500">
          <GitCommit size={16} />
        </span>
        <div className="min-w-0 flex-1">
          <h2 className="text-sm font-semibold text-content">State Machines</h2>
          <p className="text-xs text-muted">Define allowed state transitions for entities</p>
        </div>
        <button onClick={onClose} aria-label="Close panel" className="rounded p-1 text-subtle hover:bg-surface-hover hover:text-content">
          <X size={16} />
        </button>
      </div>

      <div className="flex-1 space-y-3 overflow-y-auto px-4 py-4">
        {smIssues.length > 0 && (
          <ul className="space-y-1 rounded-md border border-danger/30 bg-danger/5 p-2.5" aria-label="State machine problems">
            {smIssues.map((i, k) => (
              <li key={k} className={`flex gap-1.5 text-xs ${i.level === 'error' ? 'text-danger' : 'text-warning'}`}>
                <AlertTriangle size={12} className="mt-0.5 shrink-0" />
                {i.message}
              </li>
            ))}
          </ul>
        )}

        {stateMachines.length === 0 && (
          <div className="rounded-md border border-border bg-surface-2/50 p-4 text-center">
            <p className="text-sm text-muted">
              No state machines yet. State machines let you define valid transitions between enum values on your entities.
            </p>
          </div>
        )}

        {stateMachines.map((sm) => (
          <StateMachineEditor
            key={sm.id}
            sm={sm}
            wf={wf}
            entities={entities}
            expanded={expanded === sm.id}
            onToggle={() => setExpanded(expanded === sm.id ? null : sm.id)}
            onUpdate={(patch) => updateStateMachine(wf.id, sm.id, patch)}
            onDelete={() => handleDelete(sm.id)}
          />
        ))}
      </div>

      <div className="border-t border-border px-4 py-3">
        <button onClick={handleAdd} className="btn btn-accent btn-sm w-full">
          <Plus size={14} />
          Add State Machine
        </button>
      </div>
    </div>
  );
};

interface StateMachineEditorProps {
  sm: StateMachine;
  wf: Workflow;
  entities: ErdEntity[];
  expanded: boolean;
  onToggle: () => void;
  onUpdate: (patch: Partial<StateMachine>) => void;
  onDelete: () => void;
}

const StateMachineEditor: React.FC<StateMachineEditorProps> = ({ sm, entities, expanded, onToggle, onUpdate, onDelete }) => {
  const entity = entities.find((e) => e.name === sm.entity);
  const field = entity?.attributes.find((a) => a.name === sm.field);

  // States are derived from the chosen enum attribute in handleFieldChange.
  const handleEntityChange = (entityName: string) => {
    onUpdate({ entity: entityName, field: '', states: [], initialState: undefined });
  };

  const handleFieldChange = (fieldName: string) => {
    const newField = entities.find((e) => e.name === sm.entity)?.attributes.find((a) => a.name === fieldName);
    const newStates = newField?.type === 'Enum' && newField.enumValues ? newField.enumValues : [];
    onUpdate({ field: fieldName, states: newStates, initialState: newStates[0] });
  };

  const handleTransitionAdd = () => {
    onUpdate({ transitions: [...sm.transitions, { from: sm.states[0] ?? '', to: sm.states[0] ?? '' }] });
  };

  const handleTransitionUpdate = (index: number, patch: Partial<StateMachine['transitions'][number]>) => {
    const transitions = [...sm.transitions];
    transitions[index] = { ...transitions[index], ...patch };
    onUpdate({ transitions });
  };

  const handleTransitionDelete = (index: number) => {
    onUpdate({ transitions: sm.transitions.filter((_, i) => i !== index) });
  };

  return (
    <div className="rounded-md border border-border bg-surface">
      <div
        onClick={onToggle}
        className="flex w-full cursor-pointer items-center justify-between gap-2 px-3 py-2.5 text-left hover:bg-surface-hover"
        role="button"
        tabIndex={0}
        aria-expanded={expanded}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            onToggle();
          }
        }}
      >
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm font-medium text-content">{sm.name || 'Unnamed'}</div>
          <div className="truncate text-xs text-muted">
            {sm.entity && sm.field ? `${sm.entity}.${sm.field}` : 'Not configured'}
          </div>
        </div>
        <button
          onClick={(e) => {
            e.stopPropagation();
            onDelete();
          }}
          className="rounded p-1 text-subtle hover:bg-danger/10 hover:text-danger"
          title="Delete state machine"
          aria-label={`Delete ${sm.name}`}
        >
          <Trash2 size={13} />
        </button>
      </div>

      {expanded && (
        <div className="space-y-3 border-t border-border p-3">
          <div>
            <label className="field-label mb-1.5 block" htmlFor={`sm-name-${sm.id}`}>
              Name
            </label>
            <input
              id={`sm-name-${sm.id}`}
              className="input"
              value={sm.name}
              onChange={(e) => onUpdate({ name: e.target.value })}
              placeholder="Order Status"
            />
          </div>

          <div>
            <label className="field-label mb-1.5 block" htmlFor={`sm-entity-${sm.id}`}>
              Entity <span className="text-danger">*</span>
            </label>
            <select
              id={`sm-entity-${sm.id}`}
              className="select"
              value={sm.entity}
              onChange={(e) => handleEntityChange(e.target.value)}
            >
              <option value="">Select an entity…</option>
              {entities.map((e) => (
                <option key={e.name} value={e.name}>
                  {e.name}
                </option>
              ))}
            </select>
            {entities.length === 0 && (
              <p className="mt-1 text-xs text-warning">Your ERD has no entities yet. Add them in the ERD Designer tab.</p>
            )}
          </div>

          <div>
            <label className="field-label mb-1.5 block" htmlFor={`sm-field-${sm.id}`}>
              Status Field (Enum) <span className="text-danger">*</span>
            </label>
            <select
              id={`sm-field-${sm.id}`}
              className="select"
              value={sm.field}
              onChange={(e) => handleFieldChange(e.target.value)}
              disabled={!entity}
            >
              <option value="">{entity ? 'Select a field…' : 'Select an entity first'}</option>
              {entity?.attributes
                .filter((a) => a.type === 'Enum')
                .map((a) => (
                  <option key={a.name} value={a.name}>
                    {a.name}
                  </option>
                ))}
            </select>
            {entity && !entity.attributes.some((a) => a.type === 'Enum') && (
              <p className="mt-1 text-xs text-warning">
                {entity.name} has no Enum fields. Add one in the ERD Designer.
              </p>
            )}
          </div>

          {sm.states.length > 0 && (
            <>
              <div>
                <label className="field-label mb-1.5 block" htmlFor={`sm-initial-${sm.id}`}>
                  Initial State
                </label>
                <select
                  id={`sm-initial-${sm.id}`}
                  className="select"
                  value={sm.initialState ?? ''}
                  onChange={(e) => onUpdate({ initialState: e.target.value || undefined })}
                >
                  <option value="">None (must be set manually)</option>
                  {sm.states.map((state) => (
                    <option key={state} value={state}>
                      {state}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="field-label mb-1.5 block">
                  Allowed Transitions
                </label>
                <div className="space-y-2">
                  {sm.transitions.map((t, i) => (
                    <div key={i} className="flex gap-1.5 rounded-md border border-border bg-surface-2/50 p-2">
                      <select
                        aria-label="From state"
                        className="select !py-1.5 !text-xs"
                        value={t.from}
                        onChange={(e) => handleTransitionUpdate(i, { from: e.target.value })}
                      >
                        {sm.states.map((state) => (
                          <option key={state} value={state}>
                            {state}
                          </option>
                        ))}
                      </select>
                      <span className="flex items-center px-1 text-xs text-subtle">→</span>
                      <select
                        aria-label="To state"
                        className="select !py-1.5 !text-xs"
                        value={t.to}
                        onChange={(e) => handleTransitionUpdate(i, { to: e.target.value })}
                      >
                        {sm.states.map((state) => (
                          <option key={state} value={state}>
                            {state}
                          </option>
                        ))}
                      </select>
                      <button
                        onClick={() => handleTransitionDelete(i)}
                        className="shrink-0 rounded p-1.5 text-subtle hover:bg-danger/10 hover:text-danger"
                        aria-label="Remove transition"
                        title="Remove transition"
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                  ))}
                  {sm.transitions.length === 0 && (
                    <p className="text-xs text-muted">No transitions yet. Add at least one to make the state machine useful.</p>
                  )}
                  <button
                    onClick={handleTransitionAdd}
                    disabled={sm.states.length === 0}
                    className="btn btn-ghost btn-sm !px-1.5 text-accent"
                  >
                    <Plus size={13} />
                    Add Transition
                  </button>
                </div>
              </div>

              <details className="rounded-md border border-border bg-surface-2/50 px-3 py-2 text-xs">
                <summary className="cursor-pointer select-none font-medium text-content">
                  Available States ({sm.states.length})
                </summary>
                <ul className="mt-2 space-y-0.5">
                  {sm.states.map((state) => (
                    <li key={state} className="text-content">
                      <code>{state}</code>
                    </li>
                  ))}
                </ul>
              </details>
            </>
          )}
        </div>
      )}
    </div>
  );
};
