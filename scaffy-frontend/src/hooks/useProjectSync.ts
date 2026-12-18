'use client';

import { useEffect, useRef } from 'react';
import { API } from '../constants/api';
import { useAuthStore } from '../store/useAuthStore';
import { useDiagramStore } from '../store/useDiagramStore';
import { hydrateWorkflowsFromCloud } from '../utils/workflowCloudSync';
import { useToast } from './useToast';

interface ProjectChangedPayload {
  eventId: string;
  type: string;
  projectId: string;
  revision: string;
  source?: string;
  requestId?: string;
}

/**
 * Subscribes to authenticated project-scoped SSE events for the active cloud project.
 * Reconciles clean tabs automatically without triggering autosave loops, and pauses autosave
 * with a clear conflict recovery state when the tab has unsaved local edits.
 */
export function useProjectSync() {
  const user = useAuthStore((s) => s.user);
  const currentProjectId = useAuthStore((s) => s.currentProjectId);
  const { showToast } = useToast();
  const seenEventsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    if (!user || !currentProjectId) return;

    let closed = false;
    const targetProjectId = currentProjectId;

    const reconcileFromServer = async (incomingRevision?: string, source?: string) => {
      const state = useAuthStore.getState();
      if (closed || state.currentProjectId !== targetProjectId) return;
      if (incomingRevision && state.currentProjectRevision === incomingRevision) return;

      if (!state.isCloudSaved) {
        state.setRevisionConflict({
          projectId: targetProjectId,
          currentRevision: incomingRevision ?? 'latest',
          message:
            source === 'MCP'
              ? 'An approved MCP change updated this project while you have unsaved local edits.'
              : 'This project was updated in another session while you have unsaved local edits.',
        });
        return;
      }

      try {
        const res = await fetch(`${API}/api/projects/${targetProjectId}`, { credentials: 'include' });
        if (res.status === 401 || res.status === 403) {
          return;
        }
        if (!res.ok) return;
        const fullProj = await res.json();
        const latestAuth = useAuthStore.getState();
        if (closed || latestAuth.currentProjectId !== targetProjectId) return;
        if (fullProj.revision && fullProj.revision === latestAuth.currentProjectRevision) return;

        const diagramData = JSON.parse(fullProj.diagramJson);
        latestAuth.setIsHydratingFromCloud(true);
        try {
          useDiagramStore.getState().importDiagram(diagramData);
          hydrateWorkflowsFromCloud(fullProj.workflowsJson);
          latestAuth.setCurrentProjectRevision(targetProjectId, fullProj.revision ?? null);
          latestAuth.setIsCloudSaved(true);
        } finally {
          setTimeout(() => useAuthStore.getState().setIsHydratingFromCloud(false), 50);
        }
        showToast(
          source === 'MCP'
            ? `Project updated from approved MCP change (${fullProj.revision ?? 'latest'})`
            : `Project refreshed to ${fullProj.revision ?? 'latest'}`,
          'info',
        );
      } catch (err) {
        console.error('Failed to reconcile remote project update:', err);
      }
    };

    let es: EventSource | null = null;
    try {
      es = new EventSource(`${API}/api/projects/${targetProjectId}/events`, {
        withCredentials: true,
      });
      es.addEventListener('project_changed', (evt) => {
        try {
          const payload = JSON.parse((evt as MessageEvent).data) as ProjectChangedPayload;
          if (!payload.eventId || seenEventsRef.current.has(payload.eventId)) return;
          seenEventsRef.current.add(payload.eventId);
          if (seenEventsRef.current.size > 200) {
            seenEventsRef.current.clear();
          }
          void reconcileFromServer(payload.revision, payload.source);
        } catch {
          // Ignore malformed event
        }
      });
    } catch {
      // EventSource unavailable; focus fallback handles reconciliation
    }

    const onFocus = () => {
      void reconcileFromServer();
    };
    window.addEventListener('focus', onFocus);

    return () => {
      closed = true;
      window.removeEventListener('focus', onFocus);
      if (es) es.close();
    };
  }, [user, currentProjectId, showToast]);
}
