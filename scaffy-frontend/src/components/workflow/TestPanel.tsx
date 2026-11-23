import React, { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, CheckCircle2, ChevronRight, Mail, Globe, Play, RotateCcw, XCircle, X } from 'lucide-react';
import type { Workflow } from '../../workflow/model';
import { triggerOf, type ErdEntity, type Issue } from '../../workflow/graph';
import { entitiesUsed, sampleRows, sampleValue, simulate, type MockDb, type SimResult } from '../../workflow/simulate';
import { referencedPaths, stringify } from '../../workflow/expressions';
import useWorkflowStore, { collectStateMachines } from '../../store/useWorkflowStore';

/** Build a sample argument/request payload from service method params (entry.method) or legacy {{input.*}} paths. */
function sampleInput(wf: Workflow, entities: ErdEntity[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const trigger = triggerOf(wf);
  if (trigger?.data.kind === 'entry.method' && wf.params?.length) {
    for (const p of wf.params) {
      if (p.source === 'pageable') continue;
      if (p.type.endsWith('RequestDto')) {
        const entName = p.type.slice(0, -'RequestDto'.length);
        const ent = entities.find((e) => e.name === entName);
        if (ent) {
          const dtoObj: Record<string, unknown> = {};
          for (const a of ent.attributes) {
            if (!a.primaryKey) dtoObj[a.name] = sampleValue(a, 0);
          }
          for (const r of ent.relations ?? []) {
            if (!r.isCollection) dtoObj[`${r.fieldName}Id`] = 1;
          }
          out[p.name] = dtoObj;
          continue;
        }
        if (wf.customInputFields?.length) {
          const customObj: Record<string, unknown> = {};
          for (const f of wf.customInputFields) {
            if (f.name) customObj[f.name] = sampleValue({ name: f.name, type: f.type }, 0);
          }
          out[p.name] = customObj;
          continue;
        }
      }
      if (p.name === 'id' || p.name.endsWith('Id')) {
        out[p.name] = p.type === 'UUID' ? '00000000-0000-4000-8000-000000000001' : 1;
      } else {
        out[p.name] = sampleValue({ name: p.name, type: p.type }, 0);
      }
    }
    return out;
  }

  const json = JSON.stringify(wf.nodes.map((n) => n.data.config));
  for (const p of referencedPaths(json)) {
    const segs = p.split('.');
    if (segs[0] !== 'input' || segs.length < 2) continue;
    let cur = out;
    segs.slice(1).forEach((s, i) => {
      if (i === segs.length - 2) {
        if (!(s in cur)) cur[s] = /id$/i.test(s) ? 1 : /email/i.test(s) ? 'customer@example.com' : /qty|quantity|count/i.test(s) ? 1 : /amount|total|price/i.test(s) ? 100 : `sample ${s}`;
      } else {
        cur = (cur[s] = (cur[s] as Record<string, unknown>) ?? {}) as Record<string, unknown>;
      }
    });
  }
  return out;
}

function defaults(
  wf: Workflow,
  entities: ErdEntity[],
  sharedStateMachines: import('../../workflow/model').StateMachine[] = [],
  allWorkflows: Workflow[] = [],
) {
  const trigger = triggerOf(wf);
  const used = entitiesUsed(wf, sharedStateMachines, allWorkflows);
  const db: MockDb = {};
  for (const name of used) {
    const ent = entities.find((e) => e.name === name);
    if (ent) db[name] = sampleRows(ent, 3);
  }
  const recEntity =
    trigger?.data.kind === 'trigger.entity'
      ? trigger.data.config.entity
      : wf.exposure?.kind === 'entityEvent'
        ? wf.exposure.eventEntity
        : undefined;
  const record = recEntity ? (db[recEntity]?.[0] ?? {}) : null;
  return {
    input: JSON.stringify(sampleInput(wf, entities), null, 2),
    record: JSON.stringify(record, null, 2),
    db: JSON.stringify(db, null, 2),
    httpStatus: 200,
    httpBody: '{ "id": "ext_123", "status": "ok" }',
  };
}

const parse = (label: string, text: string): unknown => {
  try {
    return text.trim() ? JSON.parse(text) : null;
  } catch (e) {
    throw new Error(`${label} is not valid JSON: ${(e as Error).message}`);
  }
};

function mergeMissingTables(
  dbText: string,
  wf: Workflow,
  entities: ErdEntity[],
  sharedStateMachines: import('../../workflow/model').StateMachine[] = [],
  allWorkflows: Workflow[] = [],
): { text: string; added: string[] } {
  const parsed = safeJson(dbText);
  if (!parsed || Array.isArray(parsed)) return { text: dbText, added: [] };
  const next: Record<string, unknown> = { ...parsed };
  const added: string[] = [];
  for (const name of entitiesUsed(wf, sharedStateMachines, allWorkflows)) {
    if (name in next) continue;
    const ent = entities.find((e) => e.name === name);
    if (ent) {
      next[name] = sampleRows(ent, 3);
      added.push(name);
    }
  }
  return added.length > 0 ? { text: JSON.stringify(next, null, 2), added } : { text: dbText, added: [] };
}

export const TestPanel: React.FC<{ wf: Workflow; entities: ErdEntity[]; issues: Issue[]; onClose: () => void; onSelect: (id: string) => void }> = ({
  wf,
  entities,
  issues,
  onClose,
  onSelect,
}) => {
  const setHighlight = useWorkflowStore((s) => s.setHighlight);
  const workflows = useWorkflowStore((s) => s.workflows);
  const projectStateMachines = useWorkflowStore((s) => s.stateMachines);
  const sharedStateMachines = useMemo(
    () => collectStateMachines(workflows, projectStateMachines),
    [workflows, projectStateMachines],
  );
  const trigger = triggerOf(wf);
  const [form, setForm] = useState(() => defaults(wf, entities, sharedStateMachines, workflows));
  const [result, setResult] = useState<SimResult | null>(null);
  const [inputError, setInputError] = useState<string | null>(null);
  const [showDb, setShowDb] = useState(false);
  const usesHttp = wf.nodes.some((n) => n.data.kind === 'http.request');
  const errors = issues.filter((i) => i.level === 'error');
  const isEntityEvent = trigger?.data.kind === 'trigger.entity' || wf.exposure?.kind === 'entityEvent';
  const eventEntity =
    trigger?.data.kind === 'trigger.entity' ? trigger.data.config.entity : wf.exposure?.eventEntity;
  const eventType =
    trigger?.data.kind === 'trigger.entity' ? trigger.data.config.event : wf.exposure?.eventType;
  const hasEntryParams =
    !isEntityEvent &&
    trigger?.data.kind === 'entry.method' &&
    (wf.params ?? []).some((p) => p.source !== 'pageable');

  useEffect(() => () => setHighlight(null), [setHighlight]);

  // Merge newly referenced entity tables into Sample database without overwriting user-edited rows.
  const mergedDb = useMemo(
    () => mergeMissingTables(form.db, wf, entities, sharedStateMachines, workflows),
    [form.db, wf, entities, sharedStateMachines, workflows],
  );

  const dbChanges = useMemo(() => {
    if (!result) return [];
    let before: MockDb = {};
    try {
      before = JSON.parse(mergedDb.text || '{}');
    } catch {
      /* ignore */
    }
    return Object.keys({ ...before, ...result.db }).map((t) => ({
      table: t,
      before: before[t]?.length ?? 0,
      after: result.db[t]?.length ?? 0,
      changed: JSON.stringify(before[t] ?? []) !== JSON.stringify(result.db[t] ?? []),
    }));
  }, [result, mergedDb.text]);

  const run = () => {
    setInputError(null);
    try {
      const db = (parse('Sample database', mergedDb.text) as MockDb) ?? {};
      const r = simulate(wf, entities, {
        input:
          trigger?.data.kind === 'entry.method' ||
          trigger?.data.kind === 'trigger.manual' ||
          trigger?.data.kind === 'trigger.webhook'
            ? parse('Method arguments', form.input)
            : undefined,
        record: isEntityEvent ? (parse('Record', form.record) as Record<string, unknown>) : null,
        db,
        http: { status: Number(form.httpStatus) || 0, body: parse('HTTP response body', form.httpBody) },
        sharedStateMachines,
        allWorkflows: workflows,
      });
      // Failed runs roll back, like the generated @Transactional code.
      if (r.status === 'error') r.db = db;
      setResult(r);
      setHighlight({ visited: r.visited, edges: r.edges, failedNodeId: r.failedNodeId });
    } catch (e) {
      setInputError((e as Error).message);
    }
  };

  const area = (
    label: string,
    key: 'input' | 'record' | 'db' | 'httpBody',
    rows = 5,
    valueOverride?: string,
    hint?: string,
  ) => (
    <div>
      <label className="field-label mb-1.5 block" htmlFor={`t-${key}`}>
        {label}
      </label>
      <textarea
        id={`t-${key}`}
        spellCheck={false}
        rows={rows}
        value={valueOverride ?? form[key]}
        onChange={(e) => setForm({ ...form, [key]: e.target.value })}
        className="textarea resize-y font-mono !text-xs"
      />
      {hint && <p className="mt-1 text-[0.68rem] text-subtle">{hint}</p>}
    </div>
  );

  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center justify-between border-b border-border px-4 py-3">
        <div>
          <h3 className="text-sm font-semibold text-content">Test run</h3>
          <p className="text-xs text-muted">Runs the workflow in your browser against sample data. Nothing is sent.</p>
        </div>
        <button onClick={onClose} aria-label="Close panel" className="rounded p-1 text-subtle hover:bg-surface-hover hover:text-content">
          <X size={16} />
        </button>
      </div>

      <div className="flex-1 space-y-4 overflow-y-auto px-4 py-4">
        {errors.length > 0 && (
          <div className="flex gap-2 rounded-md border border-warning/40 bg-warning/10 p-2.5 text-xs text-warning">
            <AlertTriangle size={14} className="shrink-0" />
            {errors.length} problem(s) found. The test may stop early; fix them before generating code.
          </div>
        )}
        {(hasEntryParams || trigger?.data.kind === 'trigger.manual' || trigger?.data.kind === 'trigger.webhook') &&
          area(
            hasEntryParams
              ? `Method arguments (${(wf.params ?? []).filter((p) => p.source !== 'pageable').map((p) => p.name).join(', ')})`
              : 'Request body ({{input}})',
            'input',
            6,
          )}
        {isEntityEvent &&
          area(
            `${eventEntity || 'Record'} that was ${eventType || 'created'} ({{record}})`,
            'record',
            5,
            undefined,
            'Edited fields override the matching sample DB row for this run.',
          )}
        {(trigger?.data.kind === 'trigger.schedule' || wf.exposure?.kind === 'schedule') && (
          <p className="text-xs text-muted">The schedule fires immediately in a test run.</p>
        )}

        <div>
          <button
            type="button"
            onClick={() => setShowDb(!showDb)}
            className="flex items-center gap-1 text-xs font-medium text-content"
            aria-expanded={showDb}
          >
            <ChevronRight size={14} className={`transition-transform ${showDb ? 'rotate-90' : ''}`} />
            Sample database ({Object.keys(safeJson(mergedDb.text) ?? {}).join(', ') || 'empty'})
            {mergedDb.added.length > 0 && (
              <span className="ml-1 rounded bg-accent/15 px-1.5 py-0.5 text-[0.64rem] text-accent">
                +{mergedDb.added.join(', ')}
              </span>
            )}
          </button>
          {showDb && <div className="mt-2">{area('Rows per entity', 'db', 10, mergedDb.text)}</div>}
        </div>

        {usesHttp && (
          <div className="grid grid-cols-[88px_1fr] gap-2">
            <div>
              <label className="field-label mb-1.5 block" htmlFor="t-status">
                HTTP status
              </label>
              <input id="t-status" type="number" className="input" value={form.httpStatus} onChange={(e) => setForm({ ...form, httpStatus: Number(e.target.value) })} />
            </div>
            {area('Simulated HTTP response body', 'httpBody', 3)}
          </div>
        )}

        {inputError && <p className="text-xs text-danger">{inputError}</p>}

        <div className="flex gap-2">
          <button onClick={run} className="btn btn-accent flex-1">
            <Play size={15} />
            Run test
          </button>
          <button
            onClick={() => {
              setForm(defaults(wf, entities, sharedStateMachines, workflows));
              setResult(null);
              setHighlight(null);
            }}
            className="btn btn-secondary"
            title="Reset sample data"
            aria-label="Reset sample data"
          >
            <RotateCcw size={15} />
          </button>
        </div>

        {result && (
          <div className="space-y-3" aria-live="polite">
            <div
              data-testid="sim-result"
              className={`flex items-start gap-2 rounded-md border p-3 text-sm ${result.status === 'success' ? 'border-success/40 bg-success/10 text-success' : 'border-danger/40 bg-danger/10 text-danger'}`}
            >
              {result.status === 'success' ? <CheckCircle2 size={16} className="mt-0.5 shrink-0" /> : <XCircle size={16} className="mt-0.5 shrink-0" />}
              <div className="min-w-0">
                <div className="font-semibold">{result.status === 'success' ? 'Succeeded' : 'Failed'}</div>
                <div className="break-words text-xs">{result.message}</div>
                {result.status === 'error' && <div className="mt-1 text-xs opacity-80">Database changes were rolled back.</div>}
                {result.result != null && <pre className="mt-1 max-h-32 overflow-auto whitespace-pre-wrap text-xs">{JSON.stringify(result.result, null, 2)}</pre>}
              </div>
            </div>

            <ol className="space-y-1.5">
              {result.steps.map((s, i) => (
                <li key={i}>
                  <button
                    onClick={() => onSelect(s.nodeId)}
                    className={`w-full rounded-md border px-2.5 py-2 text-left transition-colors hover:bg-surface-hover ${s.status === 'error' ? 'border-danger/40' : 'border-border'}`}
                  >
                    <div className="flex items-center gap-1.5 text-xs font-medium text-content">
                      <span className="text-subtle">{i + 1}.</span>
                      {s.status === 'error' ? <XCircle size={12} className="text-danger" /> : <CheckCircle2 size={12} className="text-success" />}
                      <span className="truncate">{s.title}</span>
                      {s.branch && <span className="ml-auto rounded bg-surface-3 px-1.5 text-[0.65rem] text-muted">→ {s.branch}</span>}
                    </div>
                    <div className={`mt-0.5 break-words text-xs ${s.status === 'error' ? 'text-danger' : 'text-muted'}`}>{s.detail}</div>
                    {s.output && (
                      <div className="mt-1 truncate font-mono text-[0.65rem] text-subtle">
                        {s.output.name} = {stringify(s.output.value).slice(0, 160)}
                      </div>
                    )}
                  </button>
                </li>
              ))}
            </ol>

            {result.sideEffects.length > 0 && (
              <div>
                <h4 className="field-label mb-1.5">Would send</h4>
                <ul className="space-y-1">
                  {result.sideEffects.map((e, i) => (
                    <li key={i} className="flex gap-1.5 rounded-md bg-surface-2 px-2.5 py-1.5 text-xs text-content">
                      {e.kind === 'email' ? <Mail size={12} className="mt-0.5 shrink-0" /> : <Globe size={12} className="mt-0.5 shrink-0" />}
                      <span className="break-all">{e.summary}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {dbChanges.some((c) => c.changed) && (
              <div>
                <h4 className="field-label mb-1.5">Database after run</h4>
                <ul className="space-y-1 text-xs">
                  {dbChanges
                    .filter((c) => c.changed)
                    .map((c) => (
                      <li key={c.table} className="flex justify-between rounded-md bg-surface-2 px-2.5 py-1.5">
                        <span className="text-content">{c.table}</span>
                        <span className="text-muted">
                          {c.before} → {c.after} rows{c.before === c.after ? ' (updated)' : ''}
                        </span>
                      </li>
                    ))}
                </ul>
                <button onClick={() => setForm({ ...form, db: JSON.stringify(result.db, null, 2) })} className="btn btn-ghost btn-sm mt-1 !px-1.5 text-accent">
                  Use as sample data for next run
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};

function safeJson(t: string): Record<string, unknown> | null {
  try {
    return JSON.parse(t);
  } catch {
    return null;
  }
}
