import React from 'react';
import { Clock, X } from 'lucide-react';
import type { Workflow } from '../../workflow/model';
import useWorkflowStore from '../../store/useWorkflowStore';

interface BackgroundJobPanelProps {
  wf: Workflow;
  onClose: () => void;
}

export const BackgroundJobPanel: React.FC<BackgroundJobPanelProps> = ({ wf, onClose }) => {
  const setBackgroundJob = useWorkflowStore((s) => s.setBackgroundJob);
  const enabled = wf.backgroundJob?.enabled ?? false;
  const maxRetries = wf.backgroundJob?.maxRetries ?? 3;

  const handleToggle = (checked: boolean) => {
    setBackgroundJob(wf.id, { enabled: checked, maxRetries: checked ? maxRetries : undefined });
  };

  const handleMaxRetriesChange = (value: number) => {
    setBackgroundJob(wf.id, { enabled, maxRetries: value });
  };

  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center gap-3 border-b border-border px-4 py-3">
        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-amber-500/15 text-amber-500">
          <Clock size={16} />
        </span>
        <div className="min-w-0 flex-1">
          <h2 className="text-sm font-semibold text-content">Background Jobs</h2>
          <p className="text-xs text-muted">Run this workflow asynchronously</p>
        </div>
        <button onClick={onClose} aria-label="Close panel" className="rounded p-1 text-subtle hover:bg-surface-hover hover:text-content">
          <X size={16} />
        </button>
      </div>

      <div className="flex-1 space-y-4 overflow-y-auto px-4 py-4">
        <div className="rounded-md border border-border bg-surface-2/50 p-4">
          <label className="flex cursor-pointer items-start gap-3">
            <input
              type="checkbox"
              checked={enabled}
              onChange={(e) => handleToggle(e.target.checked)}
              className="mt-0.5 h-4 w-4 accent-[var(--c-accent)]"
            />
            <div className="flex-1">
              <div className="text-sm font-medium text-content">Enable Background Execution</div>
              <p className="mt-1 text-xs text-muted">
                When enabled, API and webhook triggers will queue this workflow to run asynchronously instead of blocking the request.
                Useful for long-running operations.
              </p>
            </div>
          </label>
        </div>

        {enabled && (
          <div>
            <label className="field-label mb-1.5 block" htmlFor="bg-max-retries">
              Max Retries
            </label>
            <input
              id="bg-max-retries"
              type="number"
              min={0}
              max={10}
              className="input"
              value={maxRetries}
              onChange={(e) => handleMaxRetriesChange(Math.max(0, Math.min(10, Number(e.target.value) || 0)))}
            />
            <p className="mt-1 text-xs text-muted">
              How many times to retry if the workflow fails (0-10). Each retry happens after an exponential backoff delay.
            </p>
          </div>
        )}

        {enabled && (
          <div className="space-y-2 rounded-md border border-border bg-surface-2/50 p-3 text-xs text-muted">
            <p className="font-medium text-content">Generated behavior</p>
            <ul className="space-y-1 pl-4">
              <li className="list-disc">
                HTTP triggers return <code className="text-content">202 Accepted</code> with{' '}
                <code className="text-content">{`{ jobId, status: "PENDING" }`}</code> and queue via{' '}
                <code className="text-content">WorkflowJobService</code>.
              </li>
              <li className="list-disc">
                Jobs are persisted in the <code className="text-content">workflow_jobs</code> table and inspectable at{' '}
                <code className="text-content">GET /api/workflow-jobs</code>.
              </li>
              <li className="list-disc">
                Failed jobs can be re-queued manually via{' '}
                <code className="text-content">POST /api/workflow-jobs/&#123;id&#125;/retry</code>.
              </li>
            </ul>
          </div>
        )}
      </div>
    </div>
  );
};
