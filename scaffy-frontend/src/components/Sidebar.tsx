import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { useDiagramStore } from '../store/useDiagramStore';
import { useAuthStore } from '../store/useAuthStore';
import useWorkflowStore, { collectStateMachines } from '../store/useWorkflowStore';
import { FRAMEWORK_FEATURES } from '../constants/frameworkFeatures';
import { AVAILABLE_FRAMEWORKS, FrameworkSelectorModal } from './FrameworkSelectorModal';
import { useToast } from '../hooks/useToast';
import {
  AlertTriangle,
  Check,
  ChevronRight,
  Cloud,
  Database,
  Download,
  FileDown,
  LayoutTemplate,
  Plus,
  Save,
  Search,
  Upload,
  Workflow as WorkflowIcon,
  X,
} from 'lucide-react';
import { timeAgo } from './ProjectsPanel';
import { serializeWorkflowsForCloud } from '../utils/workflowCloudSync';
import { useWorkflowUi } from './workflow/shared';

interface SidebarProps {
  onGenerate: () => void;
  isGenerating: boolean;
  onOpenTemplates: () => void;
  onOpenProjects?: () => void;
}

export const Sidebar: React.FC<SidebarProps> = ({
  onGenerate,
  isGenerating,
  onOpenTemplates,
  onOpenProjects,
}) => {
  const projectName = useDiagramStore((state) => state.projectName);
  const setProjectName = useDiagramStore((state) => state.setProjectName);

  const basePackage = useDiagramStore((state) => state.basePackage);
  const setBasePackage = useDiagramStore((state) => state.setBasePackage);
  const targetFramework = useDiagramStore((state) => state.targetFramework);
  const setTargetFramework = useDiagramStore((state) => state.setTargetFramework);

  const enabledFeatures = useDiagramStore((state) => state.enabledFeatures);
  const toggleFeature = useDiagramStore((state) => state.toggleFeature);

  const addEntity = useDiagramStore((state) => state.addEntity);
  const focusEntity = useDiagramStore((state) => state.focusEntity);
  const selectedNodeId = useDiagramStore((state) => state.selectedNodeId);
  const nodes = useDiagramStore((state) => state.nodes);
  const edges = useDiagramStore((state) => state.edges);
  const validationErrors = useDiagramStore((state) => state.validationErrors);

  // Subscribe to service & operation changes for cloud auto-save & synced runtime summary
  const services = useWorkflowStore((state) => state.services);
  const workflows = useWorkflowStore((state) => state.workflows);
  const projectStateMachines = useWorkflowStore((state) => state.stateMachines);
  const openNewWorkflowForEntity = useWorkflowUi((state) => state.openNewWorkflowForEntity);
  const requestWorkflowTab = useWorkflowUi((state) => state.requestWorkflowTab);
  const setWorkflowPanel = useWorkflowUi((state) => state.setPanel);
  const setFeature = useDiagramStore((state) => state.setFeature);

  const enabledServices = useMemo(() => services.filter((s) => s.enabled), [services]);
  const enabledServiceIds = useMemo(() => new Set(enabledServices.map((s) => s.id)), [enabledServices]);
  const customizedOpCount = useMemo(
    () =>
      workflows.filter(
        (w) => w.enabled && w.customized && (!w.serviceId || enabledServiceIds.has(w.serviceId)),
      ).length,
    [workflows, enabledServiceIds],
  );
  const bgJobWorkflows = useMemo(
    () =>
      workflows.filter(
        (w) =>
          w.enabled &&
          w.backgroundJob?.enabled &&
          (!w.serviceId || enabledServiceIds.has(w.serviceId)),
      ),
    [workflows, enabledServiceIds],
  );
  const stateMachineSummary = useMemo(() => {
    const names = new Set<string>();
    for (const sm of collectStateMachines(workflows, projectStateMachines)) {
      names.add(sm.entity && sm.field ? `${sm.entity}.${sm.field}` : sm.name);
    }
    return Array.from(names);
  }, [workflows, projectStateMachines]);

  // Keep enabledFeatures.backgroundJobs synced with workflow-level background job settings
  useEffect(() => {
    if (targetFramework !== 'SPRING_BOOT') return;
    const shouldEnable = bgJobWorkflows.length > 0;
    if (Boolean(enabledFeatures['backgroundJobs']) !== shouldEnable) {
      setFeature('backgroundJobs', shouldEnable);
    }
  }, [targetFramework, bgJobWorkflows.length, enabledFeatures, setFeature]);

  const { user, currentProjectId, isCloudSaved, lastCloudSaveTime, setIsCloudSaved } =
    useAuthStore();
  const { showToast } = useToast();

  const [isFrameworkModalOpen, setIsFrameworkModalOpen] = useState(false);
  const [shaking, setShaking] = useState(false);
  const [isManualSaving, setIsManualSaving] = useState(false);
  const [entitySearch, setEntitySearch] = useState('');

  const errorCount = validationErrors.length;
  const healthPct = Math.max(0, 100 - errorCount * 15);
  const healthColor =
    errorCount === 0
      ? 'var(--c-primary)'
      : errorCount <= 2
        ? 'var(--c-warning)'
        : 'var(--c-danger)';

  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const frameworkFeatures = FRAMEWORK_FEATURES[targetFramework] || [];
  const currentFramework = AVAILABLE_FRAMEWORKS.find((fw) => fw.id === targetFramework);

  const filteredNodes = useMemo(() => {
    const q = entitySearch.trim().toLowerCase();
    if (!q) return nodes;
    return nodes.filter(
      (n) =>
        n.data.name.toLowerCase().includes(q) ||
        (n.data.tableName && n.data.tableName.toLowerCase().includes(q)),
    );
  }, [nodes, entitySearch]);

  const errorTargets = useMemo(
    () => new Set(validationErrors.map((e) => e.target.toLowerCase())),
    [validationErrors],
  );

  // Local Storage Auto-save
  const performAutoSave = useCallback(() => {
    const storeState = useDiagramStore.getState();
    const dataToSave = {
      projectName: storeState.projectName,
      basePackage: storeState.basePackage,
      targetFramework: storeState.targetFramework,
      enabledFeatures: storeState.enabledFeatures,
      nodes: storeState.nodes,
      edges: storeState.edges,
    };
    try {
      localStorage.setItem('scaffy_diagram_save', JSON.stringify(dataToSave));
    } catch (e) {
      console.error('Auto-save failed:', e);
    }
  }, []);

  useEffect(() => {
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    saveTimerRef.current = setTimeout(() => performAutoSave(), 1000);
    return () => {
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    };
  }, [nodes, edges, projectName, basePackage, targetFramework, enabledFeatures, performAutoSave]);

  // Cloud Auto-save to backend
  useEffect(() => {
    if (!user || !currentProjectId) return;
    setIsCloudSaved(false);
    const timer = setTimeout(async () => {
      try {
        const schema = useDiagramStore.getState().getDiagramSchema();
        const workflowsJson = serializeWorkflowsForCloud();
        await fetch(`http://localhost:8080/api/projects/${currentProjectId}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'include',
          body: JSON.stringify({
            diagramJson: JSON.stringify(schema),
            workflowsJson: workflowsJson,
            targetFramework: schema.targetFramework,
            entityCount: schema.entities?.length ?? 0,
            versionNote: 'Auto-save',
          }),
        });
        setIsCloudSaved(true);
      } catch (err) {
        console.error('Cloud auto-save failed:', err);
      }
    }, 2000);
    return () => clearTimeout(timer);
  }, [
    nodes,
    edges,
    projectName,
    targetFramework,
    services,
    workflows,
    projectStateMachines,
    user,
    currentProjectId,
    setIsCloudSaved,
  ]);

  const handleCloudSaveClick = async () => {
    if (!user) return;
    if (currentProjectId) {
      setIsManualSaving(true);
      try {
        const schema = useDiagramStore.getState().getDiagramSchema();
        const workflowsJson = serializeWorkflowsForCloud();
        const res = await fetch(`http://localhost:8080/api/projects/${currentProjectId}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'include',
          body: JSON.stringify({
            diagramJson: JSON.stringify(schema),
            workflowsJson: workflowsJson,
            targetFramework: schema.targetFramework,
            entityCount: schema.entities?.length ?? 0,
            versionNote: 'Manual Save',
          }),
        });
        if (res.ok) {
          setIsCloudSaved(true);
          showToast('Project saved to cloud', 'success');
        } else {
          showToast('Failed to save project to cloud', 'error');
        }
      } catch (e) {
        showToast('Error saving project: ' + e, 'error');
      } finally {
        setIsManualSaving(false);
      }
    } else if (onOpenProjects) {
      onOpenProjects();
    }
  };

  const handleGenerateClick = () => {
    if (validationErrors.length > 0) {
      setShaking(true);
      setTimeout(() => setShaking(false), 500);
      return;
    }
    onGenerate();
  };

  const handleExport = () => {
    try {
      const storeState = useDiagramStore.getState();
      const dataToExport = {
        projectName: storeState.projectName,
        basePackage: storeState.basePackage,
        targetFramework: storeState.targetFramework,
        enabledFeatures: storeState.enabledFeatures,
        nodes: storeState.nodes,
        edges: storeState.edges,
      };
      const json = JSON.stringify(dataToExport, null, 2);
      const blob = new Blob([json], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${storeState.projectName.toLowerCase().replace(/\s+/g, '-')}.scaffy.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      showToast('Diagram exported successfully', 'success');
    } catch (e) {
      showToast('Failed to export diagram: ' + e, 'error');
    }
  };

  const handleImport = () => fileInputRef.current?.click();

  const handleFileSelected = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = (event) => {
      try {
        const content = event.target?.result as string;
        const parsed = JSON.parse(content);
        useDiagramStore.getState().importDiagram(parsed);
        showToast('Diagram imported successfully', 'success');
      } catch (err) {
        showToast('Failed to parse diagram file: ' + err, 'error');
      }
    };
    reader.onerror = () => showToast('Failed to read file', 'error');
    reader.readAsText(file);
    e.target.value = '';
  };

  const handleHealthClick = () => {
    if (errorCount === 0) return;
    const firstTarget = validationErrors[0]?.target ?? '';
    useDiagramStore.getState().focusValidationTarget(firstTarget);
  };

  return (
    <aside
      aria-label="Project configuration"
      className="scroll-thin flex h-full w-64 shrink-0 flex-col gap-5 overflow-y-auto border-r border-border bg-surface p-4 lg:w-72"
    >
      <div className="flex items-center gap-2 px-1">
        <Database size={18} className="text-accent" aria-hidden="true" />
        <h2 className="text-base font-semibold text-content">Project Config</h2>
      </div>

      {/* Basic config */}
      <section className="flex flex-col gap-3.5">
        <div className="flex flex-col gap-1.5">
          <label htmlFor="sidebar-project-name" className="field-label">
            Project Name
          </label>
          <input
            id="sidebar-project-name"
            type="text"
            autoCorrect="off"
            autoCapitalize="none"
            spellCheck={false}
            className="input"
            value={projectName}
            onChange={(e) => setProjectName(e.target.value)}
            placeholder="MyProject"
          />
        </div>

        {targetFramework === 'SPRING_BOOT' && (
          <div className="flex flex-col gap-1.5">
            <label htmlFor="sidebar-base-package" className="field-label">
              Base Package
            </label>
            <input
              id="sidebar-base-package"
              type="text"
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
              className="input font-mono !text-xs"
              value={basePackage}
              onChange={(e) => setBasePackage(e.target.value)}
              placeholder="com.example.project"
            />
          </div>
        )}

        <div className="flex flex-col gap-2">
          <span className="field-label">Target Framework</span>

          {currentFramework && (
            <div
              className="flex items-center gap-3 rounded-lg border p-2.5 transition-colors"
              style={{
                borderColor: currentFramework.color,
                background: `color-mix(in srgb, ${currentFramework.color} 6%, var(--c-surface))`,
              }}
            >
              <span
                className="h-2.5 w-2.5 shrink-0 rounded-full"
                style={{ background: currentFramework.color }}
              />
              <div className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-sm font-semibold text-content">
                  {currentFramework.displayName}
                </span>
                <span className="truncate text-xs text-muted">{currentFramework.description}</span>
              </div>
              <span
                className="shrink-0 rounded px-1.5 py-0.5 text-[0.625rem] font-semibold uppercase tracking-wide"
                style={{
                  color: currentFramework.color,
                  background: `color-mix(in srgb, ${currentFramework.color} 15%, transparent)`,
                }}
              >
                {currentFramework.language}
              </span>
            </div>
          )}

          <button
            type="button"
            className="btn btn-secondary w-full justify-between"
            onClick={() => setIsFrameworkModalOpen(true)}
          >
            <span>Change Framework</span>
            <ChevronRight size={15} aria-hidden="true" />
          </button>
        </div>

        {/* Generator features */}
        <div className="border-t border-border pt-3.5">
          <span className="section-label block">Generator Features</span>
          <div className="flex flex-col gap-1">
            {frameworkFeatures
              .filter((feature) => !feature.managedByWorkflows)
              .map((feature) => (
                <label
                  key={feature.id}
                  className="group flex cursor-pointer items-start gap-2.5 rounded-md px-2 py-1.5 text-sm text-content transition-colors hover:bg-surface-hover"
                  title={`Toggle ${feature.label}`}
                >
                  <input
                    type="checkbox"
                    checked={!!enabledFeatures[feature.id]}
                    onChange={() => toggleFeature(feature.id)}
                    className="mt-0.5 h-4 w-4 cursor-pointer rounded accent-accent"
                  />
                  <span className="transition-colors group-hover:text-accent">{feature.label}</span>
                </label>
              ))}
          </div>

          {targetFramework === 'SPRING_BOOT' && (
            <div
              data-testid="sidebar-workflow-capabilities"
              className="mt-2.5 rounded-lg border border-border bg-surface-2/70 p-2.5 text-xs"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="flex items-center gap-1.5 font-semibold text-content">
                  <WorkflowIcon size={12} className="text-accent" aria-hidden="true" />
                  <span>Services &amp; Runtime</span>
                </span>
                <button
                  type="button"
                  onClick={() => {
                    if (workflows.length > 0) setWorkflowPanel('backgroundJob');
                    requestWorkflowTab();
                  }}
                  className="text-[0.68rem] font-medium text-accent hover:underline"
                >
                  Configure
                </button>
              </div>
              <div className="mt-1.5 space-y-1 text-[0.7rem] text-muted">
                <div className="flex items-center justify-between gap-2">
                  <span>Active services</span>
                  <span
                    className={`rounded px-1.5 py-0.5 font-mono text-[0.63rem] ${
                      enabledServices.length > 0
                        ? 'bg-accent/15 font-medium text-accent'
                        : 'bg-surface-3 text-subtle'
                    }`}
                    title={
                      enabledServices.length > 0
                        ? enabledServices.map((s) => s.name).join(', ')
                        : 'Add entities or create an application service in Services'
                    }
                  >
                    {enabledServices.length > 0
                      ? customizedOpCount > 0
                        ? `${enabledServices.length} · ${customizedOpCount} custom`
                        : `${enabledServices.length} active`
                      : 'None'}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span>Background jobs</span>
                  <span
                    className={`rounded px-1.5 py-0.5 font-mono text-[0.63rem] ${
                      bgJobWorkflows.length > 0
                        ? 'bg-accent/15 font-medium text-accent'
                        : 'bg-surface-3 text-subtle'
                    }`}
                    title={
                      bgJobWorkflows.length > 0
                        ? `Enabled on: ${bgJobWorkflows.map((w) => w.name).join(', ')}`
                        : 'Enable per operation in Services -> Jobs'
                    }
                  >
                    {bgJobWorkflows.length > 0 ? `${bgJobWorkflows.length} active` : 'Off'}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span>State machines</span>
                  <span
                    className={`rounded px-1.5 py-0.5 font-mono text-[0.63rem] ${
                      stateMachineSummary.length > 0
                        ? 'bg-accent/15 font-medium text-accent'
                        : 'bg-surface-3 text-subtle'
                    }`}
                    title={
                      stateMachineSummary.length > 0
                        ? stateMachineSummary.join(', ')
                        : 'Define in Services -> States'
                    }
                  >
                    {stateMachineSummary.length > 0 ? `${stateMachineSummary.length} defined` : 'None'}
                  </span>
                </div>
              </div>
            </div>
          )}
        </div>
      </section>

      {/* Canvas controls */}
      <section className="flex flex-col gap-2 border-t border-border pt-3.5">
        <span className="section-label mb-0.5">Canvas Controls</span>
        <button type="button" className="btn btn-secondary w-full" onClick={onOpenTemplates}>
          <LayoutTemplate size={15} aria-hidden="true" />
          <span>Start from Template</span>
        </button>
        <button type="button" className="btn btn-secondary w-full" onClick={() => addEntity()}>
          <Plus size={15} aria-hidden="true" />
          <span>Add Entity Node</span>
        </button>
      </section>

      {/* Diagram file */}
      <section className="flex flex-col gap-2 border-t border-border pt-3.5">
        <span className="section-label mb-0.5">Diagram File</span>
        <div className="flex gap-2">
          <button
            type="button"
            className="btn btn-secondary flex-1 !px-2.5 !text-xs"
            onClick={handleExport}
          >
            <FileDown size={14} aria-hidden="true" />
            <span>Export</span>
          </button>
          <button
            type="button"
            className="btn btn-secondary flex-1 !px-2.5 !text-xs"
            onClick={handleImport}
          >
            <Upload size={14} aria-hidden="true" />
            <span>Import</span>
          </button>
        </div>
        <input
          ref={fileInputRef}
          type="file"
          accept=".json,.scaffy.json"
          onChange={handleFileSelected}
          className="hidden"
        />
      </section>

      {/* Entities list (clickable to select & center on canvas) */}
      <section className="flex flex-col gap-2.5 border-t border-border pt-3.5">
        <div className="flex items-center justify-between px-1">
          <span className="section-label mb-0">Entities</span>
          <span className="rounded-full bg-surface-2 px-2 py-0.5 text-xs font-semibold text-muted">
            {nodes.length}
          </span>
        </div>

        <button
          type="button"
          onClick={handleHealthClick}
          disabled={errorCount === 0}
          className={`flex flex-col gap-1.5 rounded-md p-1 text-left transition-colors ${
            errorCount > 0 ? 'cursor-pointer hover:bg-surface-hover' : 'cursor-default'
          }`}
          title={errorCount > 0 ? 'Jump to first validation issue' : 'Schema is valid'}
        >
          <div className="flex items-center justify-between text-xs">
            <span style={{ color: healthColor, fontWeight: 600 }} className="flex items-center gap-1">
              {errorCount === 0 ? (
                <Check size={14} aria-hidden="true" />
              ) : errorCount === 1 ? (
                <AlertTriangle size={14} aria-hidden="true" />
              ) : (
                <X size={14} aria-hidden="true" />
              )}
              <span>
                {errorCount === 0
                  ? 'No issues'
                  : errorCount === 1
                    ? '1 issue'
                    : `${errorCount} issues`}
              </span>
            </span>
            <span className="text-muted">{healthPct}%</span>
          </div>
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-surface-2">
            <div
              className="h-full rounded-full transition-all duration-300 ease-out"
              style={{
                width: `${healthPct}%`,
                background: healthColor,
              }}
            />
          </div>
        </button>

        {nodes.length > 4 && (
          <search>
            <div className="relative">
              <Search
                size={13}
                className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-subtle"
                aria-hidden="true"
              />
              <input
                type="search"
                aria-label="Search entities"
                value={entitySearch}
                onChange={(e) => setEntitySearch(e.target.value)}
                placeholder="Jump to entity..."
                className="input !py-1.5 !pl-8 !text-xs"
              />
            </div>
          </search>
        )}

        <div className="flex flex-col gap-1">
          {nodes.length === 0 ? (
            <div className="rounded-lg border border-dashed border-border bg-surface-2 p-3.5 text-center text-xs text-muted">
              No entities yet. Add one or start from a template.
            </div>
          ) : filteredNodes.length === 0 ? (
            <div className="rounded-lg border border-dashed border-border bg-surface-2 p-3 text-center text-xs text-muted">
              No match for &ldquo;{entitySearch}&rdquo;
            </div>
          ) : (
            filteredNodes.map((node) => {
              const isSelected = node.id === selectedNodeId;
              const hasErr = errorTargets.has(node.data.name.toLowerCase());
              return (
                <div
                  key={node.id}
                  className={`group flex w-full items-center gap-1 rounded-md border px-2 py-1.5 transition-colors ${
                    isSelected
                      ? 'border-accent bg-accent/10 text-content'
                      : 'border-border bg-surface-2 text-content hover:border-accent/60 hover:bg-surface-hover'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => focusEntity(node.id, true)}
                    title={`Select and center on ${node.data.name}`}
                    className="flex min-w-0 flex-1 items-center gap-2 text-left text-sm focus-visible:outline-2 focus-visible:outline-accent"
                  >
                    <Database
                      size={13}
                      className={`shrink-0 ${hasErr ? 'text-danger' : 'text-accent'}`}
                      aria-hidden="true"
                    />
                    <span
                      className={`min-w-0 flex-1 truncate font-medium ${
                        node.data.name ? '' : 'italic text-subtle'
                      }`}
                    >
                      {node.data.name || 'Unnamed Entity'}
                    </span>
                    {hasErr && (
                      <AlertTriangle
                        size={12}
                        className="shrink-0 text-danger"
                        aria-label="Has validation error"
                      />
                    )}
                    <span className="shrink-0 rounded bg-surface-3 px-1.5 py-0.5 font-mono text-[0.625rem] font-medium text-muted">
                      {node.data.attributes.length}
                    </span>
                  </button>
                  {node.data.name && (
                    <button
                      type="button"
                      onClick={() => openNewWorkflowForEntity(node.data.name)}
                      title={`Add method to ${node.data.name}Service`}
                      aria-label={`Add method to ${node.data.name}Service`}
                      className="shrink-0 rounded p-1 text-subtle opacity-60 transition-opacity hover:bg-surface-3 hover:text-accent group-hover:opacity-100 focus-visible:opacity-100"
                    >
                      <WorkflowIcon size={12} aria-hidden="true" />
                    </button>
                  )}
                </div>
              );
            })
          )}
        </div>
      </section>

      {/* Cloud Save & Generate */}
      <section className="mt-auto flex flex-col gap-3 border-t border-border pt-4">
        {user ? (
          <div className="flex flex-col gap-2">
            <button
              type="button"
              onClick={handleCloudSaveClick}
              disabled={isManualSaving}
              className="btn btn-secondary w-full justify-center font-medium"
            >
              {currentProjectId ? (
                <>
                  <Save size={15} aria-hidden="true" />
                  <span>{isManualSaving ? 'Saving...' : 'Save Project'}</span>
                </>
              ) : (
                <>
                  <Cloud size={15} aria-hidden="true" />
                  <span>Save to Cloud</span>
                </>
              )}
            </button>

            <div className="flex items-center justify-center px-2">
              {currentProjectId ? (
                isCloudSaved ? (
                  <span className="flex items-center gap-1.5 text-xs font-medium text-success">
                    <span className="h-1.5 w-1.5 rounded-full bg-success" />
                    Saved{lastCloudSaveTime ? ` · ${timeAgo(lastCloudSaveTime)}` : ''}
                  </span>
                ) : (
                  <span className="flex items-center gap-1.5 text-xs font-medium text-warning">
                    <span className="h-1.5 w-1.5 rounded-full bg-warning" />
                    Unsaved changes
                  </span>
                )
              ) : (
                <span className="text-xs text-subtle">Not saved to cloud</span>
              )}
            </div>
          </div>
        ) : (
          <div className="flex flex-col gap-2">
            <button
              type="button"
              onClick={() => {
                showToast('Please sign in to save your project to the cloud.', 'info');
                useAuthStore.getState().setIsAuthModalOpen(true);
              }}
              className="btn btn-secondary w-full justify-center font-medium"
              title="Sign in to save project to cloud"
            >
              <Cloud size={15} aria-hidden="true" />
              <span>Save to Cloud</span>
            </button>
            <div className="flex items-center justify-center px-2">
              <span className="text-xs text-subtle">Sign in to enable cloud save</span>
            </div>
          </div>
        )}

        <button
          type="button"
          className={`btn btn-accent w-full py-2.5 font-semibold shadow-sm ${
            shaking ? 'animate-shake' : ''
          }`}
          onClick={handleGenerateClick}
          disabled={isGenerating || nodes.length === 0}
          title={
            validationErrors.length > 0
              ? `Fix ${validationErrors.length} validation error${
                  validationErrors.length > 1 ? 's' : ''
                } before generating`
              : undefined
          }
        >
          <Download size={16} aria-hidden="true" />
          <span>{isGenerating ? 'Generating...' : 'Generate Code'}</span>
        </button>
      </section>

      <FrameworkSelectorModal
        isOpen={isFrameworkModalOpen}
        onClose={() => setIsFrameworkModalOpen(false)}
        selectedFramework={targetFramework}
        onSelect={setTargetFramework}
      />
    </aside>
  );
};
