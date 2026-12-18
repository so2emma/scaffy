'use client';

import React, { useState } from 'react';
import { AlertTriangle, CopyPlus, RefreshCw, X } from 'lucide-react';
import { API } from '../constants/api';
import { useAuthStore } from '../store/useAuthStore';
import { useDiagramStore } from '../store/useDiagramStore';
import { hydrateWorkflowsFromCloud, serializeWorkflowsForCloud } from '../utils/workflowCloudSync';
import { useToast } from '../hooks/useToast';

/**
 * Accessible conflict recovery banner shown when a remote update (e.g. approved MCP change)
 * collides with unsaved local edits. Never overwrites local work without user consent.
 */
export function ProjectSyncBanner() {
  const conflict = useAuthStore((s) => s.revisionConflict);
  const currentProjectId = useAuthStore((s) => s.currentProjectId);
  const currentProjectName = useAuthStore((s) => s.currentProjectName);
  const setRevisionConflict = useAuthStore((s) => s.setRevisionConflict);
  const setCurrentProject = useAuthStore((s) => s.setCurrentProject);
  const setCurrentProjectRevision = useAuthStore((s) => s.setCurrentProjectRevision);
  const setIsHydratingFromCloud = useAuthStore((s) => s.setIsHydratingFromCloud);
  const setIsCloudSaved = useAuthStore((s) => s.setIsCloudSaved);
  const { showToast } = useToast();
  const [busy, setBusy] = useState<'reload' | 'copy' | null>(null);

  if (!conflict || !currentProjectId || conflict.projectId !== currentProjectId) {
    return null;
  }

  const handleReloadLatest = async () => {
    setBusy('reload');
    try {
      const res = await fetch(`${API}/api/projects/${currentProjectId}`, { credentials: 'include' });
      if (!res.ok) {
        showToast('Failed to reload latest server revision', 'error');
        return;
      }
      const fullProj = await res.json();
      setIsHydratingFromCloud(true);
      try {
        useDiagramStore.getState().importDiagram(JSON.parse(fullProj.diagramJson));
        hydrateWorkflowsFromCloud(fullProj.workflowsJson);
        setCurrentProjectRevision(currentProjectId, fullProj.revision ?? null);
        setRevisionConflict(null);
        setIsCloudSaved(true);
      } finally {
        setTimeout(() => setIsHydratingFromCloud(false), 50);
      }
      showToast(`Reloaded latest revision (${fullProj.revision ?? 'latest'})`, 'success');
    } finally {
      setBusy(null);
    }
  };

  const handleSaveLocalCopy = async () => {
    setBusy('copy');
    try {
      const schema = useDiagramStore.getState().getDiagramSchema();
      const workflowsJson = serializeWorkflowsForCloud();
      const copyName = `${currentProjectName || schema.projectName || 'Project'} (Local Copy)`;
      const res = await fetch(`${API}/api/projects`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          name: copyName,
          description: 'Saved local copy after revision conflict',
          diagramJson: JSON.stringify(schema),
          workflowsJson,
          targetFramework: schema.targetFramework,
          entityCount: schema.entities?.length ?? 0,
          versionNote: 'Local copy after conflict',
        }),
      });
      if (res.ok) {
        const created = await res.json();
        setCurrentProject(created.id, created.name, created.revision ?? null);
        setRevisionConflict(null);
        setIsCloudSaved(true);
        showToast(`Saved local edits as "${created.name}"`, 'success');
      } else {
        showToast('Failed to save local copy', 'error');
      }
    } finally {
      setBusy(null);
    }
  };

  return (
    <div
      role="status"
      aria-live="polite"
      className="fixed bottom-4 right-4 z-50 max-w-md rounded-lg border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-zinc-900 shadow-lg p-4 text-zinc-900 dark:text-zinc-100"
    >
      <div className="flex items-start gap-3">
        <AlertTriangle className="w-5 h-5 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
        <div className="flex-1 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-semibold">Autosave Paused — Remote Update</h3>
            <button
              type="button"
              aria-label="Dismiss conflict notice"
              onClick={() => setRevisionConflict(null)}
              className="text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
          <p className="text-xs text-zinc-700 dark:text-zinc-300">{conflict.message}</p>
          <div className="flex flex-wrap items-center gap-2 pt-1">
            <button
              type="button"
              disabled={busy !== null}
              onClick={handleReloadLatest}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded text-xs font-medium bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-900 hover:opacity-90 disabled:opacity-50"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              {busy === 'reload' ? 'Reloading...' : 'Reload Latest'}
            </button>
            <button
              type="button"
              disabled={busy !== null}
              onClick={handleSaveLocalCopy}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded text-xs font-medium border border-zinc-300 dark:border-zinc-700 hover:bg-zinc-100 dark:hover:bg-zinc-800 disabled:opacity-50"
            >
              <CopyPlus className="w-3.5 h-3.5" />
              {busy === 'copy' ? 'Saving...' : 'Save Local Copy'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
