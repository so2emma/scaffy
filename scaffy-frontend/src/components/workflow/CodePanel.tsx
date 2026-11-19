import React, { useMemo, useState } from 'react';
import { AlertTriangle, Check, Copy, Download, FileCode2, Loader2, ShieldAlert, X } from 'lucide-react';
import type { Workflow } from '../../workflow/model';
import type { ErdEntity } from '../../workflow/graph';
import { javaClassName } from '../../workflow/graph';
import { generateWorkflowsSpring } from '../../workflow/codegen/springBoot';
import { downloadProject } from '../../workflow/codegen/download';
import { downloadBlob, projectFolder, workflowOnlyZip } from '../../workflow/codegen/package';
import { useDiagramStore } from '../../store/useDiagramStore';
import { useToast } from '../../hooks/useToast';

export const CodePanel: React.FC<{ workflows: Workflow[]; active: Workflow; entities: ErdEntity[]; onClose: () => void }> = ({
  workflows,
  active,
  entities,
  onClose,
}) => {
  const basePackage = useDiagramStore((s) => s.basePackage);
  const projectName = useDiagramStore((s) => s.projectName);
  const framework = useDiagramStore((s) => s.targetFramework);
  const { showToast } = useToast();
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);

  const gen = useMemo(() => generateWorkflowsSpring(workflows, entities, { basePackage }), [workflows, entities, basePackage]);
  const paths = Object.keys(gen.files).sort((a, b) => {
    const ra = a.includes('/runtime/') ? 1 : 0;
    const rb = b.includes('/runtime/') ? 1 : 0;
    return ra - rb || a.localeCompare(b);
  });
  const activeCls = javaClassName(active.name);
  const activeClass = paths.find((p) => p.endsWith(`/${activeCls}.java`));
  const [selected, setSelected] = useState<string | null>(null);
  const file = selected && gen.files[selected] ? selected : activeClass ?? paths[0];
  const skippedActive = gen.skipped.find((s) => s.name === active.name);
  const hasOpenEndpoints = gen.endpoints.some((e) => e.trigger.startsWith('POST'));

  if (framework !== 'SPRING_BOOT') {
    return (
      <Shell onClose={onClose}>
        <div className="p-4 text-sm text-muted">
          Workflow code generation currently supports <strong className="text-content">Spring Boot</strong> only. Switch the target framework in the ERD
          Designer&apos;s Project Config to generate workflow code.
        </div>
      </Shell>
    );
  }

  const copy = async () => {
    await navigator.clipboard.writeText(gen.files[file]);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  const downloadFull = async () => {
    setBusy(true);
    try {
      const r = await downloadProject();
      showToast(`Project downloaded with ${r.workflowFiles} workflow file(s)${r.skipped.length ? `, ${r.skipped.length} workflow(s) skipped` : ''}`, 'success');
    } catch (e) {
      showToast(`Could not generate the project: ${(e as Error).message}. Is the backend running?`, 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Shell onClose={onClose}>
      <div className="space-y-3 border-b border-border px-4 py-3">
        {skippedActive && (
          <div className="flex gap-2 rounded-md border border-warning/40 bg-warning/10 p-2.5 text-xs text-warning">
            <AlertTriangle size={14} className="shrink-0" />
            &quot;{active.name}&quot; is not included: {skippedActive.reason}
          </div>
        )}
        {hasOpenEndpoints && (
          <div className="flex gap-2 rounded-md border border-border bg-surface-2 p-2.5 text-xs text-muted">
            <ShieldAlert size={14} className="shrink-0 text-warning" />
            API and webhook triggers are public endpoints in the generated project. Add Spring Security or a webhook secret before deploying.
          </div>
        )}
        <div className="flex gap-2">
          <button onClick={downloadFull} disabled={busy || !paths.length} className="btn btn-primary btn-sm flex-1">
            {busy ? <Loader2 size={14} className="animate-spin" /> : <Download size={14} />}
            Download project (.zip)
          </button>
          <button
            onClick={async () => downloadBlob(await workflowOnlyZip(gen.files, projectFolder(projectName)), `${projectName.toLowerCase()}-workflows.zip`)}
            disabled={!paths.length}
            className="btn btn-secondary btn-sm"
            title="Only the workflow files, to copy into an existing project"
          >
            Workflow files only
          </button>
        </div>
      </div>

      {paths.length === 0 ? (
        <div className="p-4 text-sm text-muted">No workflow is ready to generate yet. Fix the problems shown on the canvas.</div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col">
          <select aria-label="Generated file" value={file} onChange={(e) => setSelected(e.target.value)} className="select m-3 !w-auto !py-1.5 font-mono !text-xs">
            {paths.map((p) => (
              <option key={p} value={p}>
                {p.split('/workflow/')[1] ?? p}
              </option>
            ))}
          </select>
          <div className="relative min-h-0 flex-1 border-t border-border">
            <button onClick={copy} className="btn btn-secondary btn-sm absolute right-3 top-2 z-10" aria-label="Copy file">
              {copied ? <Check size={13} /> : <Copy size={13} />}
              {copied ? 'Copied' : 'Copy'}
            </button>
            <pre data-testid="code-view" className="h-full overflow-auto bg-surface-2 p-3 pt-10 font-mono text-[0.7rem] leading-relaxed text-content">
              {gen.files[file]}
            </pre>
          </div>
          <div className="border-t border-border px-4 py-2 text-[0.7rem] text-muted">
            {paths.length} files · {gen.endpoints.map((e) => e.trigger).join(' · ')}
          </div>
        </div>
      )}
    </Shell>
  );
};

const Shell: React.FC<{ onClose: () => void; children: React.ReactNode }> = ({ onClose, children }) => (
  <div className="flex h-full flex-col">
    <div className="flex items-center justify-between border-b border-border px-4 py-3">
      <div className="flex items-center gap-2">
        <FileCode2 size={16} className="text-accent" />
        <div>
          <h3 className="text-sm font-semibold text-content">Generated code</h3>
          <p className="text-xs text-muted">Spring Boot · included in the project download</p>
        </div>
      </div>
      <button onClick={onClose} aria-label="Close panel" className="rounded p-1 text-subtle hover:bg-surface-hover hover:text-content">
        <X size={16} />
      </button>
    </div>
    {children}
  </div>
);
