'use client';

import { API } from '../constants/api';
import { useState, useEffect, useCallback } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useDiagramStore } from '../store/useDiagramStore';
import { useAuthStore } from '../store/useAuthStore';
import { Sidebar } from '../components/Sidebar';
import { Canvas } from '../components/Canvas';
import { ReactFlowProvider } from '@xyflow/react';
import { ImportModal } from '../components/ImportModal';
import { InspectorDrawer } from '../components/InspectorDrawer';
import { CodePreviewDrawer } from '../components/CodePreviewDrawer';
import { TemplateGalleryModal } from '../components/TemplateGalleryModal';
import { AuthModal } from '../components/AuthModal';
import { UserMenu } from '../components/UserMenu';
import { ProjectsPanel } from '../components/ProjectsPanel';
import { UserTemplatesPanel } from '../components/UserTemplatesPanel';
import { WorkflowWorkspace } from '../components/workflow/WorkflowWorkspace';
import { useWorkflowUi } from '../components/workflow/shared';
import useWorkflowStore from '../store/useWorkflowStore';
import { downloadProject, erdEntitiesFromGraph } from '../workflow/codegen/download';
import { AVAILABLE_FRAMEWORKS } from '../components/FrameworkSelectorModal';
import { useToast } from '../hooks/useToast';
import { useProjectSync } from '../hooks/useProjectSync';
import { ProjectSyncBanner } from '../components/ProjectSyncBanner';
import { autoSaveCurrentProjectToCloud } from '../utils/cloudSave';
import { PanelLeft, Folder, Database, Layers, Sun, Moon, LogIn, Loader2 } from 'lucide-react';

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

  const {
    user,
    isLoading: authLoading,
    isAuthModalOpen: isAuthModalOpenStore,
    setIsAuthModalOpen: setIsAuthModalOpenStore,
  } = useAuthStore();
  const { showToast } = useToast();
  useProjectSync();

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

  // Services workspace state
  const [activeTab, setActiveTab] = useState<'erd' | 'workflow'>('erd');
  const activeServiceCount = useWorkflowStore(
    (s) => s.services.filter((svc) => svc.enabled).length || s.workflows.length,
  );

  useEffect(() => {
    useAuthStore.getState().checkAuth();
    // Workflows are saved in localStorage; load them after mount to avoid SSR hydration mismatches.
    const maybePromise = useWorkflowStore.persist.rehydrate();
    const syncAfterHydrate = () => {
      const diag = useDiagramStore.getState();
      if (diag.nodes.length === 0) {
        useWorkflowStore.getState().pruneOrphanedOnEmptyErd();
      } else {
        useWorkflowStore.getState().syncEntitiesToServices(erdEntitiesFromGraph(diag.nodes, diag.edges));
      }
    };
    if (maybePromise && typeof (maybePromise as Promise<void>).then === 'function') {
      (maybePromise as Promise<void>).then(syncAfterHydrate);
    } else {
      syncAfterHydrate();
    }
  }, []);

  // Honor cross-tab navigation requests (e.g. "New workflow for <Entity>" or "Inspect in ERD")
  useEffect(() => {
    return useWorkflowUi.subscribe((state) => {
      if (state.requestedTab) {
        setActiveTab(state.requestedTab);
        state.consumeRequestedTab();
      }
      if (state.pendingEntityFocus) {
        const targetName = state.pendingEntityFocus.toLowerCase();
        state.consumePendingEntityFocus();
        requestAnimationFrame(() => {
          const target = useDiagramStore
            .getState()
            .nodes.find((n) => n.data.name.toLowerCase() === targetName);
          if (target) useDiagramStore.getState().focusEntity(target.id, true);
        });
      }
    });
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

  const selectedNodeId = useDiagramStore((state) => state.selectedNodeId);
  const selectedNode = nodes.find((n) => n.id === selectedNodeId || n.selected);
  const selectedEntityName = selectedNode ? selectedNode.data.name : null;

  const [panelOpen, setPanelOpen] = useState(false);

  const runValidation = useCallback(async (): Promise<boolean> => {
    try {
      const schema = getDiagramSchema();
      const response = await fetch(`${API}/api/scaffold/validate`, {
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
      console.warn('Validation service unreachable', e);
    }
    return false;
  }, [getDiagramSchema, setValidationErrors]);

  useEffect(() => {
    const delayDebounceFn = setTimeout(() => {
      if (nodes.length === 0) {
        setValidationErrors([]);
        return;
      }
      runValidation();
    }, 400);

    return () => clearTimeout(delayDebounceFn);
  }, [nodes, edges, projectName, basePackage, targetFramework, runValidation, setValidationErrors]);

  const executeScaffoldDownload = useCallback(async () => {
    setIsGenerating(true);
    try {
      const r = await downloadProject();
      const svcNote =
        targetFramework === 'SPRING_BOOT' && r.activeServices > 0
          ? ` Includes ${r.activeServices} active ${r.activeServices === 1 ? 'service' : 'services'}.`
          : '';
      showToast('Scaffold generated and downloaded successfully!' + svcNote, 'success');
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      showToast(msg.includes('fetch') ? 'Server connection error. Check the configured backend URL.' : 'Code generation failed: ' + msg, 'error');
      console.error(e);
    } finally {
      setIsGenerating(false);
    }
  }, [showToast, targetFramework]);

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
      <header
        data-testid="app-header"
        className="flex h-16 shrink-0 items-center justify-between gap-2 border-b border-border bg-surface px-3 sm:gap-4 sm:px-5"
      >
        <div className="flex min-w-0 shrink items-center gap-1.5 sm:gap-2.5">
          {activeTab === 'erd' && (
            <button className="btn btn-ghost !p-1 md:hidden" aria-label="Project settings"
              aria-expanded={panelOpen} onClick={() => setPanelOpen(!panelOpen)}>
              <PanelLeft size={18} />
            </button>
          )}
          <Layers size={29} strokeWidth={2.4} className="hidden text-primary sm:block" aria-hidden />
          <span className="hidden text-xl font-bold tracking-tight sm:inline">Scaffy</span>
          <div className="ml-3 hidden min-w-0 items-center gap-2 border-l border-border-strong pl-5 text-sm text-muted lg:flex">
            <Folder size={16} className="shrink-0" aria-hidden />
            <span className="max-w-36 truncate">{projectName || 'Untitled project'}</span>
            <span className="hidden rounded border border-border px-2 py-1 text-xs xl:inline">{frameworkLabel(targetFramework)}</span>
          </div>
        </div>

        <nav className="flex shrink-0 items-center gap-0.5 rounded-lg border border-border bg-surface-2 p-1 sm:gap-1" aria-label="Designer">
          {([
            ['erd', 'ERD Designer', Database, 0],
            ['workflow', 'Services', Layers, activeServiceCount],
          ] as const).map(([id, label, Icon, count]) => (
            <button
              key={id}
              type="button"
              onClick={() => setActiveTab(id)}
              aria-current={activeTab === id ? 'page' : undefined}
              className={`flex items-center gap-1.5 whitespace-nowrap rounded-md px-2 py-1 text-xs font-medium transition-colors sm:gap-2 sm:px-3 sm:py-1.5 sm:text-sm ${
                activeTab === id ? 'bg-accent/10 text-accent' : 'text-muted hover:text-content'
              }`}
            >
              <Icon size={14} className="shrink-0" aria-hidden="true" />
              <span>{label}</span>
              {count > 0 && <span className="rounded-full bg-accent/15 px-1.5 text-[0.65rem] font-semibold text-accent">{count}</span>}
            </button>
          ))}
        </nav>

        <div className="flex shrink-0 items-center gap-1.5 sm:gap-2.5">
          <button
            type="button"
            onClick={toggleTheme}
            className="btn btn-secondary h-8 w-8 shrink-0 !p-0 sm:h-9 sm:w-9"
            title={`Switch to ${theme === 'dark' ? 'light' : 'dark'} mode`}
            aria-label="Toggle theme"
          >
            {theme === 'dark' ? <Sun size={15} aria-hidden="true" /> : <Moon size={15} aria-hidden="true" />}
          </button>

          {/* User Auth Menu or Sign In */}
          {authLoading ? (
            <div className="flex h-8 w-8 items-center justify-center rounded-full bg-surface-2 text-muted">
              <Loader2 size={16} className="animate-spin" aria-hidden="true" />
            </div>
          ) : user ? (
            <UserMenu
              onOpenProjects={() => setIsProjectsPanelOpen(true)}
              onOpenTemplates={() => setIsUserTemplatesPanelOpen(true)}
            />
          ) : (
            <button
              type="button"
              onClick={() => setIsAuthModalOpen(true)}
              className="btn btn-secondary whitespace-nowrap !px-2.5 !py-1.5 !text-xs font-semibold sm:!px-3.5"
            >
              <LogIn size={14} aria-hidden="true" />
              <span>Sign In</span>
            </button>
          )}
        </div>
      </header>

      {/* Main workspace */}
      <div className="relative flex min-h-0 flex-1 overflow-hidden">
        {activeTab === 'erd' ? (
          <ReactFlowProvider>
            {panelOpen && <button aria-label="Close project settings" className="absolute inset-0 z-30 bg-black/40 md:hidden" onClick={() => setPanelOpen(false)} />}
            <div className={panelOpen ? 'absolute inset-y-0 left-0 z-40 md:static md:z-auto' : 'hidden md:contents'}>
            <Sidebar
              onGenerate={handleGenerate}
              isGenerating={isGenerating}
              onOpenTemplates={() => setIsTemplateGalleryOpen(true)}
              onOpenProjects={() => setIsProjectsPanelOpen(true)}
            />
            </div>
            <main className="flex min-w-0 flex-1 flex-col overflow-hidden">
              <div className="flex min-h-0 flex-1 overflow-hidden">
                <div className="min-w-0 flex-1 overflow-hidden">
                  <Canvas
                    onOpenImport={() => setIsImportOpen(true)}
                    onOpenTemplates={() => setIsTemplateGalleryOpen(true)}
                    onToggleCodePreview={() => setIsCodePreviewOpen(!isCodePreviewOpen)}
                    isCodePreviewOpen={isCodePreviewOpen}
                  />
                </div>
                <InspectorDrawer />
              </div>
              {isCodePreviewOpen && (
                <CodePreviewDrawer
                  selectedEntityName={selectedEntityName}
                  onClose={() => setIsCodePreviewOpen(false)}
                />
              )}
            </main>
          </ReactFlowProvider>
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

        <ProjectSyncBanner />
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
