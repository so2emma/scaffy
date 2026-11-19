'use client';

import { useState, useEffect, useCallback } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useDiagramStore } from '../store/useDiagramStore';
import { useAuthStore } from '../store/useAuthStore';
import { Sidebar } from '../components/Sidebar';
import { Canvas } from '../components/Canvas';
import { ReactFlowProvider } from '@xyflow/react';
import { ImportModal } from '../components/ImportModal';
import { RelationshipPanel } from '../components/RelationshipPanel';
import { ValidationErrors } from '../components/ValidationErrors';
import { CodePreviewDrawer } from '../components/CodePreviewDrawer';
import { TemplateGalleryModal } from '../components/TemplateGalleryModal';
import { AuthModal } from '../components/AuthModal';
import { UserMenu } from '../components/UserMenu';
import { ProjectsPanel } from '../components/ProjectsPanel';
import { UserTemplatesPanel } from '../components/UserTemplatesPanel';
import { WorkflowWorkspace } from '../components/workflow/WorkflowWorkspace';
import useWorkflowStore from '../store/useWorkflowStore';
import { downloadProject } from '../workflow/codegen/download';
import { AVAILABLE_FRAMEWORKS } from '../components/FrameworkSelectorModal';
import { useToast } from '../hooks/useToast';
import { autoSaveCurrentProjectToCloud } from '../utils/cloudSave';
import { Database, Sun, Moon, LogIn, Loader2, Workflow } from 'lucide-react';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      refetchOnWindowFocus: false,
    },
  },
});

function frameworkLabel(id: string): string {
  return AVAILABLE_FRAMEWORKS.find((fw) => fw.id === id)?.displayName ?? id;
}

function ScaffyAppContent() {
  const getDiagramSchema = useDiagramStore((state) => state.getDiagramSchema);
  const theme = useDiagramStore((state) => state.theme);
  const toggleTheme = useDiagramStore((state) => state.toggleTheme);
  const nodes = useDiagramStore((state) => state.nodes);
  const edges = useDiagramStore((state) => state.edges);
  const projectName = useDiagramStore((state) => state.projectName);
  const basePackage = useDiagramStore((state) => state.basePackage);
  const targetFramework = useDiagramStore((state) => state.targetFramework);

  const { user, isLoading: authLoading, currentProjectId, setCurrentProject, setIsCloudSaved, isAuthModalOpen: isAuthModalOpenStore, setIsAuthModalOpen: setIsAuthModalOpenStore } = useAuthStore();
  const { showToast } = useToast();

  const validationErrors = useDiagramStore((state) => state.validationErrors);
  const setValidationErrors = useDiagramStore((state) => state.setValidationErrors);
  const [isGenerating, setIsGenerating] = useState(false);
  const [isImportOpen, setIsImportOpen] = useState(false);
  const [isTemplateGalleryOpen, setIsTemplateGalleryOpen] = useState(false);

  // Auth & Cloud Panels state
  const [isAuthModalOpen, setIsAuthModalOpen] = useState(false);
  const [isProjectsPanelOpen, setIsProjectsPanelOpen] = useState(false);
  const [isUserTemplatesPanelOpen, setIsUserTemplatesPanelOpen] = useState(false);

  // Code Preview Drawer state
  const [isCodePreviewOpen, setIsCodePreviewOpen] = useState(false);

  // Workflow state
  const [activeTab, setActiveTab] = useState<'erd' | 'workflow'>('erd');
  const workflowCount = useWorkflowStore((s) => s.workflows.length);

  useEffect(() => {
    useAuthStore.getState().checkAuth();
    // Workflows are saved in localStorage; load them after mount to avoid SSR hydration mismatches.
    useWorkflowStore.persist.rehydrate();
  }, []);

  // Sync theme with HTML element for proper CSS variable application
  useEffect(() => {
    const html = document.documentElement;
    if (theme === 'dark') {
      html.classList.add('dark');
    } else {
      html.classList.remove('dark');
    }
  }, [theme]);

  const selectedNode = nodes.find((n) => n.selected);
  const selectedEntityName = selectedNode ? selectedNode.data.name : null;

  const framework = AVAILABLE_FRAMEWORKS.find((fw) => fw.id === targetFramework);
  const frameworkColor = framework?.color ?? '#16a34a';

  useEffect(() => {
    const delayDebounceFn = setTimeout(() => {
      if (nodes.length === 0) {
        setValidationErrors([]);
        return;
      }
      runValidation();
    }, 400);

    return () => clearTimeout(delayDebounceFn);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nodes, edges, projectName, basePackage, targetFramework]);

  const runValidation = async (): Promise<boolean> => {
    try {
      const schema = getDiagramSchema();
      const response = await fetch('http://localhost:8080/api/scaffold/validate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(schema),
      });
      if (response.ok) {
        const errors = await response.json();
        setValidationErrors(errors);
        return errors.length === 0;
      }
    } catch (e) {
      console.error('Validation service unreachable', e);
    }
    return false;
  };

  const executeScaffoldDownload = useCallback(async () => {
    setIsGenerating(true);
    try {
      const r = await downloadProject();
      const wfNote = r.workflowFiles ? ` Includes ${r.workflowFiles} workflow file(s).` : '';
      showToast('Scaffold generated and downloaded successfully!' + wfNote, 'success');
      if (r.skipped.some((x) => x.reason !== 'Disabled')) {
        showToast(`Skipped workflows with problems: ${r.skipped.filter((x) => x.reason !== 'Disabled').map((x) => x.name).join(', ')}`, 'warning', 6000);
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      showToast(msg.includes('fetch') ? 'Server connection error. Ensure the backend is running on port 8080.' : 'Code generation failed: ' + msg, 'error');
      console.error(e);
    } finally {
      setIsGenerating(false);
    }
  }, [showToast]);

  const handleGenerate = async () => {
    const isValid = await runValidation();
    if (!isValid && validationErrors.length > 0) {
      showToast('Cannot generate scaffold. Please fix the validation errors first.', 'warning');
      return;
    }

    // Auto-save project state to cloud if user is signed in
    if (user) {
      await autoSaveCurrentProjectToCloud();
    }
    await executeScaffoldDownload();
  };

  return (
    <div className={`${theme === 'dark' ? 'dark' : ''} flex h-screen w-screen flex-col bg-canvas text-content`}>
      {/* Header */}
      <header className="flex h-14 shrink-0 items-center justify-between gap-4 border-b border-border bg-surface px-4 sm:px-6">
        <div className="flex min-w-0 items-center gap-2 sm:gap-3">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
            <Database size={20} />
          </span>
          <span className="font-display text-lg font-bold tracking-tight">Scaffy</span>
          <span className="hidden rounded-full border border-border bg-surface-2 px-2 py-0.5 text-[0.65rem] text-muted sm:inline">
            v1.0
          </span>
          <span
            className="ml-1 hidden items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium md:inline-flex"
            style={{
              background: `color-mix(in srgb, ${frameworkColor} 12%, transparent)`,
              color: frameworkColor,
            }}
          >
            <span className="h-1.5 w-1.5 rounded-full" style={{ background: frameworkColor }} />
            {frameworkLabel(targetFramework)}
          </span>
        </div>

        <nav className="flex items-center gap-1 rounded-lg border border-border bg-surface-2 p-1" aria-label="Designer">
          {([
            ['erd', 'ERD Designer', Database, 0],
            ['workflow', 'Workflows', Workflow, workflowCount],
          ] as const).map(([id, label, Icon, count]) => (
            <button
              key={id}
              onClick={() => setActiveTab(id)}
              aria-current={activeTab === id ? 'page' : undefined}
              className={`flex items-center gap-2 rounded-md px-3 py-1.5 text-sm font-medium transition-colors ${
                activeTab === id ? 'bg-surface text-accent shadow-sm' : 'text-muted hover:text-content'
              }`}
            >
              <Icon size={15} />
              <span>{label}</span>
              {count > 0 && <span className="rounded-full bg-accent/15 px-1.5 text-[0.65rem] font-semibold text-accent">{count}</span>}
            </button>
          ))}
        </nav>

        <div className="flex items-center gap-3">
          <button
            onClick={toggleTheme}
            className="btn btn-secondary h-9 w-9 !p-0"
            title={`Switch to ${theme === 'dark' ? 'light' : 'dark'} mode`}
            aria-label="Toggle theme"
          >
            {theme === 'dark' ? <Sun size={16} /> : <Moon size={16} />}
          </button>

          {/* User Auth Menu or Sign In */}
          {authLoading ? (
            <div className="flex h-8 w-8 items-center justify-center rounded-full bg-surface-2 text-muted">
              <Loader2 size={16} className="animate-spin" />
            </div>
          ) : user ? (
            <UserMenu
              onOpenProjects={() => setIsProjectsPanelOpen(true)}
              onOpenTemplates={() => setIsUserTemplatesPanelOpen(true)}
            />
          ) : (
            <button
              onClick={() => setIsAuthModalOpen(true)}
              className="btn btn-primary !py-1.5 !px-3.5 !text-xs font-semibold"
            >
              <LogIn size={14} />
              <span>Sign In</span>
            </button>
          )}
        </div>
      </header>

      {/* Main workspace */}
      <div className="relative flex min-h-0 flex-1 overflow-hidden">
        {activeTab === 'erd' ? (
          <>
            <Sidebar
              onGenerate={handleGenerate}
              isGenerating={isGenerating}
              onOpenTemplates={() => setIsTemplateGalleryOpen(true)}
              onOpenProjects={() => setIsProjectsPanelOpen(true)}
            />
            <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
              <ReactFlowProvider>
                <Canvas
                  onOpenImport={() => setIsImportOpen(true)}
                  onOpenTemplates={() => setIsTemplateGalleryOpen(true)}
                  onToggleCodePreview={() => setIsCodePreviewOpen(!isCodePreviewOpen)}
                  isCodePreviewOpen={isCodePreviewOpen}
                />
              </ReactFlowProvider>
              {isCodePreviewOpen && <CodePreviewDrawer selectedEntityName={selectedEntityName} />}
            </div>
          </>
        ) : (
          <WorkflowWorkspace />
        )}

        <ImportModal isOpen={isImportOpen} onClose={() => setIsImportOpen(false)} />
        <TemplateGalleryModal
          isOpen={isTemplateGalleryOpen}
          onClose={() => setIsTemplateGalleryOpen(false)}
        />

        <AuthModal
          isOpen={isAuthModalOpen || isAuthModalOpenStore}
          onClose={() => {
            setIsAuthModalOpen(false);
            setIsAuthModalOpenStore(false);
          }}
        />

        <ProjectsPanel
          isOpen={isProjectsPanelOpen}
          onClose={() => setIsProjectsPanelOpen(false)}
        />

        <UserTemplatesPanel
          isOpen={isUserTemplatesPanelOpen}
          onClose={() => setIsUserTemplatesPanelOpen(false)}
        />

        {activeTab === 'erd' && <RelationshipPanel />}

        {activeTab === 'erd' && (
          <ValidationErrors
            errors={validationErrors}
            onErrorClick={(entityName) => {
              const store = useDiagramStore.getState();
              store.onNodesChange(
                store.nodes.map(n => ({
                  type: 'select',
                  id: n.id,
                  selected: n.data.name === entityName
                }))
              );
            }}
          />
        )}
      </div>
    </div>
  );
}

export default function ScaffyApp() {
  return (
    <QueryClientProvider client={queryClient}>
      <ScaffyAppContent />
    </QueryClientProvider>
  );
}
