import { API } from '../constants/api';
import { useAuthStore } from '../store/useAuthStore';
import { useDiagramStore } from '../store/useDiagramStore';
import { serializeWorkflowsForCloud } from './workflowCloudSync';

let inFlightSave: Promise<string | null> | null = null;

export async function autoSaveCurrentProjectToCloud(versionNote = 'Auto-save on file download'): Promise<string | null> {
  if (inFlightSave) {
    return inFlightSave;
  }
  inFlightSave = performSave(versionNote).finally(() => {
    inFlightSave = null;
  });
  return inFlightSave;
}

async function performSave(versionNote: string): Promise<string | null> {
  const {
    user,
    currentProjectId,
    currentProjectRevision,
    revisionConflict,
    setCurrentProject,
    setCurrentProjectRevision,
    setRevisionConflict,
    setIsCloudSaved,
  } = useAuthStore.getState();
  if (!user || revisionConflict) return null;

  const schema = useDiagramStore.getState().getDiagramSchema();
  const projectName = useDiagramStore.getState().projectName || 'My Project';
  const workflowsJson = serializeWorkflowsForCloud();

  if (!currentProjectId) {
    try {
      const res = await fetch(`${API}/api/projects`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          name: projectName,
          description: 'Saved on file download',
          diagramJson: JSON.stringify(schema),
          workflowsJson,
          targetFramework: schema.targetFramework,
          entityCount: schema.entities?.length ?? 0,
          versionNote: 'Initial save on file download',
        }),
      });
      if (res.ok) {
        const proj = await res.json();
        setCurrentProject(proj.id, proj.name, proj.revision ?? null);
        setIsCloudSaved(true);
        return proj.id;
      }
    } catch (err) {
      console.error('Failed to auto-save project to cloud:', err);
    }
  } else {
    const targetProjectId = currentProjectId;
    try {
      const res = await fetch(`${API}/api/projects/${targetProjectId}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          name: projectName,
          diagramJson: JSON.stringify(schema),
          workflowsJson,
          targetFramework: schema.targetFramework,
          entityCount: schema.entities?.length ?? 0,
          versionNote,
          ...(currentProjectRevision ? { expectedRevision: currentProjectRevision } : {}),
        }),
      });
      if (res.ok) {
        const proj = await res.json();
        if (useAuthStore.getState().currentProjectId === targetProjectId) {
          setCurrentProjectRevision(targetProjectId, proj.revision ?? null);
          setIsCloudSaved(true);
        }
      } else if (res.status === 409) {
        const body = await res.json().catch(() => ({}));
        if (useAuthStore.getState().currentProjectId === targetProjectId) {
          setRevisionConflict({
            projectId: targetProjectId,
            currentRevision: body.currentRevision ?? 'unknown',
            message: body.message ?? 'This project was updated in another session or via MCP.',
          });
          setIsCloudSaved(false);
        }
      }
    } catch (err) {
      console.error('Failed to sync project to cloud:', err);
    }
    return targetProjectId;
  }
  return null;
}
