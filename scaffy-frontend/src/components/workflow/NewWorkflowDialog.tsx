import React, { useEffect, useState } from 'react';
import { ArrowRight, X } from 'lucide-react';
import { NODE_DEFS, isTrigger } from '../../workflow/nodeDefs';
import type { NodeKind } from '../../workflow/model';
import { WORKFLOW_TEMPLATES } from '../../workflow/templates';
import { applyTemplate } from '../../workflow/applyTemplate';
import useWorkflowStore from '../../store/useWorkflowStore';
import { useToast } from '../../hooks/useToast';
import { ICONS, useErdEntities, useWorkflowUi } from './shared';

export const NewWorkflowDialog: React.FC<{ open: boolean; onClose: () => void }> = ({ open, onClose }) => {
  const createWorkflow = useWorkflowStore((s) => s.createWorkflow);
  const setPanel = useWorkflowUi((s) => s.setPanel);
  const entities = useErdEntities();
  const { showToast } = useToast();
  const [name, setName] = useState('');
  const [trigger, setTrigger] = useState<NodeKind>('trigger.manual');

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  const createBlank = (e: React.FormEvent) => {
    e.preventDefault();
    createWorkflow(name.trim() || 'Untitled workflow', trigger);
    setPanel(null);
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-sm" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div role="dialog" aria-modal="true" aria-labelledby="new-wf-title" className="flex max-h-[90vh] w-full max-w-4xl flex-col overflow-hidden rounded-xl border border-border bg-surface shadow-2xl">
        <div className="flex items-center justify-between border-b border-border px-5 py-4">
          <h2 id="new-wf-title" className="text-base font-semibold text-content">
            New workflow
          </h2>
          <button onClick={onClose} aria-label="Close" className="rounded p-1 text-subtle hover:bg-surface-hover hover:text-content">
            <X size={18} />
          </button>
        </div>
        <div className="grid min-h-0 flex-1 grid-cols-1 overflow-y-auto md:grid-cols-[320px_1fr] md:overflow-hidden">
          <form onSubmit={createBlank} className="space-y-4 border-b border-border p-5 md:border-b-0 md:border-r">
            <h3 className="text-sm font-semibold text-content">Start blank</h3>
            <div>
              <label className="field-label mb-1.5 block" htmlFor="wf-name">
                Name
              </label>
              <input id="wf-name" autoFocus className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Approve refunds" />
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
                      className={`flex cursor-pointer items-start gap-2.5 rounded-md border p-2.5 transition-colors ${on ? 'border-accent bg-accent/10' : 'border-border hover:bg-surface-hover'}`}
                    >
                      <input type="radio" name="trigger" className="sr-only" checked={on} onChange={() => setTrigger(d.kind)} />
                      <Icon size={16} className={on ? 'mt-0.5 text-accent' : 'mt-0.5 text-muted'} />
                      <span>
                        <span className="block text-sm font-medium text-content">{d.label}</span>
                        <span className="block text-xs text-muted">{d.description}</span>
                      </span>
                    </label>
                  );
                })}
              </div>
            </fieldset>
            <button type="submit" className="btn btn-accent w-full">
              Create workflow
            </button>
          </form>

          <div className="min-h-0 overflow-y-auto p-5">
            <h3 className="mb-1 text-sm font-semibold text-content">Start from a template</h3>
            <p className="mb-3 text-xs text-muted">Fully configured, tested flows. Entities they need are added to your ERD automatically.</p>
            <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
              {WORKFLOW_TEMPLATES.map((t) => {
                const missing = t.entities.filter((e) => !entities.some((x) => x.name === e.name)).map((e) => e.name);
                const steps = t.build().nodes.length;
                return (
                  <article key={t.id} className="flex flex-col rounded-lg border border-border bg-surface-2/40 p-3.5">
                    <div className="mb-1 text-[0.65rem] font-semibold uppercase tracking-wider text-accent">{t.category}</div>
                    <h4 className="text-sm font-semibold text-content">{t.name}</h4>
                    <p className="mt-1 flex-1 text-xs leading-relaxed text-muted">{t.description}</p>
                    <div className="mt-2 flex flex-wrap gap-1">
                      {t.highlights.map((h) => (
                        <span key={h} className="rounded bg-surface-3 px-1.5 py-0.5 text-[0.65rem] text-muted">
                          {h}
                        </span>
                      ))}
                    </div>
                    <div className="mt-3 flex items-center justify-between gap-2">
                      <span className="text-[0.7rem] text-subtle">
                        {steps} steps{missing.length ? ` · adds ${missing.join(', ')}` : ''}
                      </span>
                      <button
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
                        Use <ArrowRight size={13} />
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
