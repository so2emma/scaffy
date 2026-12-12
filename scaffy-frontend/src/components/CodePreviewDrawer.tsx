import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import Editor, { DiffEditor, loader } from '@monaco-editor/react';
import { useDiagramStore } from '../store/useDiagramStore';
import useWorkflowStore, { collectStateMachines } from '../store/useWorkflowStore';
import { buildDiagramPayloadWithServices } from '../workflow/codegen/serviceSpec';
import { API } from '../constants/api';
import { downloadProject } from '../workflow/codegen/download';
import { useWorkflowUi } from './workflow/shared';
import { useToast } from '../hooks/useToast';
import {
  Terminal, RefreshCw, AlertTriangle, ChevronDown, ChevronUp,
  ChevronRight, FileCode, FileText, Database, TestTube, Copy, Check, Box,
  Search, GitCompare, Download, SlidersHorizontal, Layers, X, FileArchive,
  Cloud, Save, BarChart3, Workflow as WorkflowIcon,
} from 'lucide-react';

loader.config({ paths: { vs: '/monaco/vs' } });

interface CodePreviewDrawerProps {
  selectedEntityName: string | null;
  onClose?: () => void;
}

interface MonacoEditorHandle {
  revealLineInCenter: (lineNumber: number) => void;
  setPosition: (pos: { lineNumber: number; column: number }) => void;
  focus: () => void;
}

interface TreeNode {
  name: string;
  path: string;
  isFolder: boolean;
  children?: TreeNode[];
  tabKey?: string;
}

interface SearchResult {
  filePath: string;
  fileName: string;
  lineNumber: number;
  lineContent: string;
  matchIndex: number;
  matchLength: number;
}

interface VariableItem {
  key: string;
  label: string;
  currentValue: string;
}

const BADGE_STYLES: Record<string, string> = {
  spring_boot: 'text-primary bg-primary/10',
  express: 'text-sky-500 bg-sky-500/10',
  fastapi: 'text-orange-400 bg-orange-400/10',
  nestjs: 'text-fuchsia-400 bg-fuchsia-400/10',
  django_rest: 'text-amber-500 bg-amber-500/10',
  laravel: 'text-rose-400 bg-rose-400/10',
  gin: 'text-emerald-400 bg-emerald-400/10',
  rails: 'text-red-400 bg-red-400/10',
};

const FRAMEWORK_COLORS: Record<string, string> = {
  SPRING_BOOT: '#4ade80',
  EXPRESS: '#38bdf8',
  FASTAPI: '#fb923c',
  NESTJS: '#e879f9',
  DJANGO_REST: '#f59e0b',
  LARAVEL: '#f43f5e',
  GIN: '#34d399',
  RAILS: '#f87171',
};

const FRAMEWORK_OPTIONS = [
  { id: 'SPRING_BOOT', label: 'Spring Boot' },
  { id: 'EXPRESS', label: 'Express' },
  { id: 'FASTAPI', label: 'FastAPI' },
  { id: 'NESTJS', label: 'NestJS' },
  { id: 'DJANGO_REST', label: 'Django REST' },
  { id: 'LARAVEL', label: 'Laravel' },
  { id: 'GIN', label: 'Gin (Go)' },
  { id: 'RAILS', label: 'Ruby on Rails' },
];

const CATEGORY_ORDER = [
  'Application Layer',
  'API Layer',
  'Business Logic',
  'Data Transfer',
  'Database',
  'Tests',
  'Infrastructure',
];

function sortTreeNodes(nodes: TreeNode[]): TreeNode[] {
  nodes.sort((a, b) => {
    if (a.isFolder && !b.isFolder) return -1;
    if (!a.isFolder && b.isFolder) return 1;
    return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
  });

  for (const node of nodes) {
    if (node.isFolder && node.children) {
      sortTreeNodes(node.children);
    }
  }

  return nodes;
}

function buildFileTree(filePaths: { path: string; tabKey: string }[]): TreeNode[] {
  const root: TreeNode = { name: '', path: '', isFolder: true, children: [] };

  for (const { path, tabKey } of filePaths) {
    const parts = path.split('/');
    let current = root;

    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      const isLast = i === parts.length - 1;
      const currentPath = parts.slice(0, i + 1).join('/');

      if (isLast) {
        current.children!.push({ name: part, path: currentPath, isFolder: false, tabKey });
      } else {
        let folder = current.children!.find((c) => c.isFolder && c.name === part);
        if (!folder) {
          folder = { name: part, path: currentPath, isFolder: true, children: [] };
          current.children!.push(folder);
        }
        current = folder;
      }
    }
  }

  return sortTreeNodes(root.children || []);
}

function getFileIcon(filename: string, filePath?: string) {
  const lower = filename.toLowerCase();
  if (lower === 'dockerfile') return <Box size={13} className="shrink-0 text-sky-400" />;
  if (lower.endsWith('.sql')) return <Database size={13} className="shrink-0 text-amber-500" />;
  if (lower.includes('test') || lower.includes('spec'))
    return <TestTube size={13} className="shrink-0 text-primary" />;
  if (filePath && isServiceLayerFile(filePath)) {
    return <WorkflowIcon size={13} className="shrink-0 text-accent" />;
  }
  if (
    lower.endsWith('.java') ||
    lower.endsWith('.ts') ||
    lower.endsWith('.tsx') ||
    lower.endsWith('.py') ||
    lower.endsWith('.prisma') ||
    lower.endsWith('.go') ||
    lower.endsWith('.php') ||
    lower.endsWith('.rb')
  )
    return <FileCode size={13} className="shrink-0 text-sky-500" />;
  return <FileText size={13} className="shrink-0 text-subtle" />;
}

function isServiceLayerFile(filePath: string): boolean {
  const lower = filePath.toLowerCase();
  if (lower.includes('/test/') || lower.includes('test.java')) return false;
  const filename = (filePath.split('/').pop() ?? '').toLowerCase();
  return (
    lower.includes('/service/') ||
    lower.includes('/controller/') ||
    lower.includes('/repository/') ||
    filename === 'businessexception.java' ||
    filename === 'schedulingconfig.java' ||
    filename === 'asyncconfig.java' ||
    filename === 'servicewebhookproperties.java' ||
    filename === 'v3__workflow_jobs.sql'
  );
}

function describeServiceLayerFile(filePath: string): string {
  const lower = filePath.toLowerCase();
  const filename = filePath.split('/').pop() ?? filePath;
  if (filename === 'BusinessException.java') return 'Typed HTTP business error exception';
  if (filename === 'ExternalHttpClient.java') return 'Spring RestClient wrapper for HTTP calls';
  if (filename === 'EmailService.java') return 'Mail sender helper with graceful fallback';
  if (filename === 'ServiceEventDispatcher.java') return 'Entity lifecycle event bridge';
  if (filename === 'ServiceWebhookProperties.java') return 'Webhook secret configuration properties';
  if (filename === 'SchedulingConfig.java') return '@EnableScheduling configuration';
  if (filename === 'AsyncConfig.java') return 'Async thread pool & scheduler config';
  if (filename.startsWith('WorkflowJob')) return 'Durable background job runtime';
  if (filename.toLowerCase() === 'v3__workflow_jobs.sql') return 'Flyway migration for background jobs';
  if (filename.endsWith('StateMachine.java')) return 'Typed enum state transition component';
  if (filename.endsWith('ServiceImpl.java')) return 'Spring @Service implementation';
  if (filename.endsWith('Service.java')) return 'Service contract interface';
  if (filename.endsWith('WebhookController.java')) return 'Signed webhook receiver controller';
  if (filename.endsWith('Controller.java')) return 'Spring @RestController endpoints';
  if (filename.endsWith('Repository.java')) return 'Spring Data JPA repository';
  if (lower.includes('/service/')) return 'Service layer component';
  if (lower.includes('/controller/')) return 'API controller';
  return filePath;
}

function getLanguageFromPath(path: string): string {
  const p = path.toLowerCase();
  if (p.endsWith('.java')) return 'java';
  if (p.endsWith('.ts') || p.endsWith('.tsx')) return 'typescript';
  if (p.endsWith('.js') || p.endsWith('.jsx')) return 'javascript';
  if (p.endsWith('.py')) return 'python';
  if (p.endsWith('.go')) return 'go';
  if (p.endsWith('.rb') || p.endsWith('.rspec') || p.includes('gemfile')) return 'ruby';
  if (p.endsWith('.php')) return 'php';
  if (p.endsWith('.sql')) return 'sql';
  if (p.endsWith('.yml') || p.endsWith('.yaml')) return 'yaml';
  if (p.endsWith('.json')) return 'json';
  if (p.endsWith('.xml')) return 'xml';
  if (p.endsWith('.properties') || p.endsWith('.ini') || p.endsWith('.toml')) return 'ini';
  if (p.endsWith('.md')) return 'markdown';
  if (p.endsWith('.prisma')) return 'prisma';
  if (p.endsWith('dockerfile')) return 'dockerfile';
  return 'plaintext';
}

function filesBelongsToEntity(
  filePath: string,
  selectedEntityName: string | null,
  content?: string,
): boolean {
  if (!selectedEntityName) return false;
  const basename = filePath.split('/').pop() ?? '';
  if (basename.startsWith(selectedEntityName)) return true;
  if (filePath.toLowerCase().includes('/service/') && content) {
    const escaped = selectedEntityName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`\\b${escaped}(?:Repository|Service|Mapper)\\b`).test(content);
  }
  return false;
}

function getCategoryFromPath(filePath: string): string {
  const lower = filePath.toLowerCase();
  const filename = (filePath.split('/').pop() ?? '').toLowerCase();

  // Tests
  if (
    lower.includes('/test') ||
    lower.includes('/spec') ||
    lower.includes('test.java') ||
    lower.includes('spec.ts') ||
    lower.endsWith('_test.go') ||
    lower.includes('rspec')
  ) {
    return 'Tests';
  }

  // Data Transfer
  if (
    lower.includes('/dto') ||
    lower.includes('requestdto') ||
    lower.includes('responsedto') ||
    lower.includes('createdto') ||
    lower.includes('updatedto') ||
    lower.includes('/mapper') ||
    lower.includes('mapper.java') ||
    lower.includes('serializer') ||
    lower.includes('/resource') ||
    lower.includes('storerequest') ||
    lower.includes('updaterequest') ||
    filename.includes('dto') ||
    filename.includes('serializer') ||
    filename.includes('resource')
  ) {
    return 'Data Transfer';
  }

  // API Layer
  if (
    lower.includes('/controller') ||
    lower.includes('controller.') ||
    lower.includes('/handler') ||
    lower.includes('handler.') ||
    lower.includes('/route') ||
    lower.includes('/router') ||
    lower.includes('/views') ||
    lower.includes('views.') ||
    lower.includes('/urls') ||
    lower.includes('urls.')
  ) {
    return 'API Layer';
  }

  // Business Logic
  if (
    lower.includes('/service') ||
    lower.includes('service.') ||
    lower.includes('serviceimpl') ||
    lower.includes('/repository') ||
    lower.includes('/repositories') ||
    lower.includes('repository.') ||
    lower.includes('/crud') ||
    lower.includes('crud.')
  ) {
    return 'Business Logic';
  }

  // Application Layer
  if (
    lower.includes('/entity/') ||
    lower.includes('/entities/') ||
    lower.endsWith('entity.java') ||
    lower.endsWith('entity.ts') ||
    lower.includes('/model') ||
    lower.includes('/models') ||
    lower.includes('/schemas/') ||
    lower.endsWith('schema.prisma') ||
    filename.startsWith('model')
  ) {
    return 'Application Layer';
  }

  // Database
  if (
    lower.includes('/migration') ||
    lower.includes('/db/') ||
    lower.endsWith('.sql') ||
    lower.includes('/database') ||
    lower.includes('/admin') ||
    lower.endsWith('go.mod') ||
    lower.includes('database.py') ||
    lower.includes('database.go')
  ) {
    return 'Database';
  }

  // Infrastructure
  return 'Infrastructure';
}

function getCategoryIcon(category: string) {
  switch (category) {
    case 'Application Layer':
      return <Box size={14} />;
    case 'API Layer':
      return <Cloud size={14} />;
    case 'Business Logic':
      return <Save size={14} />;
    case 'Data Transfer':
      return <BarChart3 size={14} />;
    case 'Database':
      return <Database size={14} />;
    case 'Tests':
      return <TestTube size={14} />;
    case 'Infrastructure':
      return <AlertTriangle size={14} />;
    default:
      return <FileCode size={14} />;
  }
}

function getEquivalentFilePath(activePath: string, compareFilesMap: Record<string, string>): string {
  if (compareFilesMap[activePath]) return activePath;
  const filename = activePath.split('/').pop()?.toLowerCase() ?? '';

  for (const p of Object.keys(compareFilesMap)) {
    if (p.toLowerCase().endsWith(filename)) return p;
  }
  const category = getCategoryFromPath(activePath);
  for (const p of Object.keys(compareFilesMap)) {
    if (getCategoryFromPath(p) === category) return p;
  }
  return Object.keys(compareFilesMap)[0] ?? '';
}

interface TreeItemProps {
  node: TreeNode;
  depth: number;
  activeFilePath: string;
  selectedEntityName: string | null;
  frameworkColor: string;
  allFiles: Record<string, string>;
  onSelect: (filePath: string) => void;
  defaultExpanded?: boolean;
}

const TreeItem: React.FC<TreeItemProps> = ({
  node,
  depth,
  activeFilePath,
  selectedEntityName,
  frameworkColor,
  allFiles,
  onSelect,
  defaultExpanded = true,
}) => {
  const [expanded, setExpanded] = useState(defaultExpanded);

  if (node.isFolder) {
    return (
      <>
        <div
          className="flex h-6 cursor-pointer items-center gap-1 whitespace-nowrap pr-2 text-[0.73rem] font-medium text-muted transition-colors hover:bg-surface-2"
          style={{ paddingLeft: `${4 + depth * 14}px` }}
          onClick={() => setExpanded(!expanded)}
        >
          <ChevronRight
            size={11}
            className={`shrink-0 text-subtle transition-transform ${expanded ? 'rotate-90' : ''}`}
          />
          <span className="overflow-hidden text-ellipsis">{node.name}</span>
        </div>
        {expanded &&
          node.children &&
          node.children.map((child) => (
            <TreeItem
              key={child.path}
              node={child}
              depth={depth + 1}
              activeFilePath={activeFilePath}
              selectedEntityName={selectedEntityName}
              frameworkColor={frameworkColor}
              allFiles={allFiles}
              onSelect={onSelect}
              defaultExpanded={depth < 4}
            />
          ))}
      </>
    );
  }

  const isActive = node.path === activeFilePath;
  const isEntityFile = filesBelongsToEntity(node.path, selectedEntityName, allFiles[node.path]);

  return (
    <div
      data-filepath={node.path}
      className={`group flex h-6 cursor-pointer items-center gap-1 whitespace-nowrap pr-2 text-[0.73rem] transition-all ${
        isActive ? 'bg-surface-3 text-content font-semibold' : 'text-muted hover:bg-surface-2'
      }`}
      style={{
        paddingLeft: isEntityFile ? `${depth * 14 + 4}px` : `${depth * 14 + 6}px`,
        borderLeft: isEntityFile ? `3px solid ${frameworkColor}` : 'none',
      }}
      onClick={() => onSelect(node.path)}
    >
      {getFileIcon(node.name, node.path)}
      <span className={`overflow-hidden text-ellipsis ${isEntityFile ? 'text-content font-medium' : ''}`}>
        {node.name}
      </span>
    </div>
  );
};

export const CodePreviewDrawer: React.FC<CodePreviewDrawerProps> = ({ selectedEntityName, onClose }) => {
  const getDiagramSchema = useDiagramStore((state) => state.getDiagramSchema);
  const theme = useDiagramStore((state) => state.theme);
  const nodes = useDiagramStore((state) => state.nodes);
  const edges = useDiagramStore((state) => state.edges);
  const projectName = useDiagramStore((state) => state.projectName);
  const basePackage = useDiagramStore((state) => state.basePackage);
  const targetFramework = useDiagramStore((state) => state.targetFramework);
  const enabledFeatures = useDiagramStore((state) => state.enabledFeatures);
  const validationErrors = useDiagramStore((state) => state.validationErrors);
  const services = useWorkflowStore((state) => state.services);
  const workflows = useWorkflowStore((state) => state.workflows);
  const projectStateMachines = useWorkflowStore((state) => state.stateMachines);
  const sharedStateMachines = useMemo(
    () => collectStateMachines(workflows, projectStateMachines),
    [workflows, projectStateMachines],
  );

  const { showToast } = useToast();

  // Backend-rendered files + variable replacement overrides
  const [backendFiles, setBackendFiles] = useState<Record<string, string>>({});
  const [varReplacements, setVarReplacements] = useState<{ from: string; to: string }[]>([]);
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  // Drawer layout states
  const [isMinimized, setIsMinimized] = useState<boolean>(false);
  const [drawerHeight, setDrawerHeight] = useState<number>(420);
  const [isResizingV, setIsResizingV] = useState<boolean>(false);
  const [treePanelWidth, setTreePanelWidth] = useState<number>(268);
  const [isResizingH, setIsResizingH] = useState<boolean>(false);
  const [copied, setCopied] = useState(false);

  // Feature 1: Search
  const editorRef = useRef<MonacoEditorHandle | null>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const [isSearchOpen, setIsSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [debouncedSearchQuery, setDebouncedSearchQuery] = useState('');

  // Feature 2: Diff Mode
  const [isDiffMode, setIsDiffMode] = useState(false);
  const [diffOriginal, setDiffOriginal] = useState<Record<string, string>>({});
  const [diffSnapshotTime, setDiffSnapshotTime] = useState<string | null>(null);

  // Feature 3: Download
  const [isDownloadingZip, setIsDownloadingZip] = useState(false);

  // Feature 4: Template Variables
  const [isVariablesOpen, setIsVariablesOpen] = useState(false);

  // Feature 6: Framework Comparison
  const [compareMode, setCompareMode] = useState(false);
  const [compareFramework, setCompareFramework] = useState<string>(
    targetFramework === 'EXPRESS' ? 'SPRING_BOOT' : 'EXPRESS'
  );
  const [compareFiles, setCompareFiles] = useState<Record<string, string>>({});
  const [isCompareFetching, setIsCompareFetching] = useState(false);

  // Explorer tab & active file overrides (keyed to selectedEntityName so entity changes auto-focus cleanly)
  const [explorerOverride, setExplorerOverride] = useState<{
    forEntity: string | null;
    tab: 'all' | 'entity' | 'services';
  } | null>(null);
  const [fileOverride, setFileOverride] = useState<{
    forEntity: string | null;
    path: string;
  } | null>(null);

  // Unified project file map straight from backend single source of truth + live variable replacements
  const allFiles = useMemo<Record<string, string>>(() => {
    const base: Record<string, string> = nodes.length === 0 ? {} : backendFiles;
    if (varReplacements.length === 0) return base;
    return Object.fromEntries(
      Object.entries(base).map(([key, content]) => {
        let next = content;
        for (const rep of varReplacements) {
          if (rep.from) next = next.replaceAll(rep.from, rep.to);
        }
        return [key, next];
      })
    );
  }, [nodes.length, backendFiles, varReplacements]);

  const serviceLayerFilePaths = useMemo(
    () => Object.keys(allFiles).filter(isServiceLayerFile).sort((a, b) => a.localeCompare(b)),
    [allFiles],
  );

  const enabledServiceCount = useMemo(
    () => services.filter((s) => s.enabled).length,
    [services],
  );

  const activeExplorerTab: 'all' | 'entity' | 'services' = useMemo(() => {
    if (explorerOverride && explorerOverride.forEntity === selectedEntityName) {
      if (explorerOverride.tab === 'services' && serviceLayerFilePaths.length === 0) return 'all';
      return explorerOverride.tab;
    }
    return selectedEntityName ? 'entity' : 'all';
  }, [explorerOverride, selectedEntityName, serviceLayerFilePaths.length]);

  const setActiveExplorerTab = useCallback(
    (tab: 'all' | 'entity' | 'services') => {
      setExplorerOverride({ forEntity: selectedEntityName, tab });
    },
    [selectedEntityName]
  );

  const activeFilePath = useMemo(() => {
    if (fileOverride && fileOverride.forEntity === selectedEntityName && allFiles[fileOverride.path] !== undefined) {
      return fileOverride.path;
    }
    if (selectedEntityName) {
      const exactEntityFile = Object.keys(allFiles).find((p) =>
        (p.split('/').pop() ?? '').startsWith(selectedEntityName)
      );
      if (exactEntityFile) return exactEntityFile;
      const relatedFile = Object.keys(allFiles).find((p) =>
        filesBelongsToEntity(p, selectedEntityName, allFiles[p])
      );
      if (relatedFile) return relatedFile;
    }
    return Object.keys(allFiles)[0] ?? '';
  }, [fileOverride, selectedEntityName, allFiles]);

  const setActiveFilePath = useCallback(
    (path: string) => {
      setFileOverride({ forEntity: selectedEntityName, path });
    },
    [selectedEntityName]
  );

  // Fetch Full Project Codebase Preview (single source of truth via DiagramDto.services)
  const fetchAllFiles = useCallback(async () => {
    if (nodes.length === 0) {
      setBackendFiles({});
      setError(null);
      return;
    }
    setIsLoading(true);
    setError(null);
    try {
      const schema = getDiagramSchema();
      const payload = buildDiagramPayloadWithServices(schema, services, workflows, sharedStateMachines);
      const response = await fetch(`${API}/api/scaffold/preview/all`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });

      if (response.ok) {
        const data: Record<string, string> = await response.json();
        setBackendFiles(data);
      } else {
        const errMsg = await response.text();
        setError(errMsg || 'Failed to render project preview');
      }
    } catch {
      setError('Connection error. Is backend running?');
    } finally {
      setIsLoading(false);
    }
  }, [getDiagramSchema, nodes, services, workflows, sharedStateMachines]);

  // Fetch Compare Framework Preview
  const fetchComparePreview = useCallback(async () => {
    if (!compareMode || !compareFramework || nodes.length === 0) return;
    setIsCompareFetching(true);
    try {
      const schema = getDiagramSchema();
      const payload = buildDiagramPayloadWithServices(
        schema,
        services,
        workflows,
        sharedStateMachines,
        compareFramework,
      );
      const response = await fetch(`${API}/api/scaffold/preview/all`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });

      if (response.ok) {
        const cData: Record<string, string> = await response.json();
        setCompareFiles(cData);
      }
    } catch (err) {
      console.error('Compare framework fetch error:', err);
    } finally {
      setIsCompareFetching(false);
    }
  }, [compareMode, compareFramework, nodes, getDiagramSchema, services, workflows, sharedStateMachines]);

  // Trigger preview fetch on diagram or service change
  useEffect(() => {
    const timer = setTimeout(fetchAllFiles, 450);
    return () => clearTimeout(timer);
  }, [nodes, edges, projectName, basePackage, targetFramework, enabledFeatures, services, workflows, sharedStateMachines, fetchAllFiles]);

  useEffect(() => {
    if (!compareMode) return;
    const timer = setTimeout(fetchComparePreview, 0);
    return () => clearTimeout(timer);
  }, [compareMode, compareFramework, fetchComparePreview]);

  // Scroll selected entity file into view smoothly
  useEffect(() => {
    if (!selectedEntityName || !activeFilePath) return;
    const timer = setTimeout(() => {
      const el = document.querySelector(`[data-filepath="${CSS.escape(activeFilePath)}"]`);
      el?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }, 50);
    return () => clearTimeout(timer);
  }, [selectedEntityName, activeFilePath]);

  // Directory Tree Structure for 'all' tab
  const fileTree = useMemo(() => {
    const paths = Object.keys(allFiles).map((p) => ({ path: p, tabKey: p }));
    return buildFileTree(paths);
  }, [allFiles]);

  // Grouped Entity Files for 'entity' tab
  const entityFilesGrouped = useMemo(() => {
    if (!selectedEntityName) return [];

    const map = new Map<string, { path: string; name: string; category: string }[]>();
    for (const cat of CATEGORY_ORDER) {
      map.set(cat, []);
    }

    for (const filePath of Object.keys(allFiles)) {
      if (filesBelongsToEntity(filePath, selectedEntityName, allFiles[filePath])) {
        const cat = getCategoryFromPath(filePath);
        const name = filePath.split('/').pop() ?? filePath;
        if (!map.has(cat)) map.set(cat, []);
        map.get(cat)!.push({ path: filePath, name, category: cat });
      }
    }

    return CATEGORY_ORDER.map((cat) => ({
      category: cat,
      files: map.get(cat) || [],
    })).filter((group) => group.files.length > 0);
  }, [allFiles, selectedEntityName]);

  // Feature 1: Debounced Search Query
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearchQuery(searchQuery);
    }, 150);
    return () => clearTimeout(timer);
  }, [searchQuery]);

  const searchResults = useMemo<SearchResult[]>(() => {
    const trimmed = debouncedSearchQuery.trim();
    if (!trimmed) return [];

    const queryLower = trimmed.toLowerCase();
    const results: SearchResult[] = [];

    for (const [filePath, content] of Object.entries(allFiles)) {
      if (!content) continue;
      const fileName = filePath.split('/').pop() || filePath;
      const lines = content.split('\n');

      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const matchIdx = line.toLowerCase().indexOf(queryLower);
        if (matchIdx !== -1) {
          const trimmedLine = line.trim();
          const trimmedMatchIdx = trimmedLine.toLowerCase().indexOf(queryLower);
          results.push({
            filePath,
            fileName,
            lineNumber: i + 1,
            lineContent: trimmedLine.length > 60 ? trimmedLine.substring(0, 60) + '...' : trimmedLine,
            matchIndex: trimmedMatchIdx !== -1 ? trimmedMatchIdx : 0,
            matchLength: trimmed.length,
          });
          if (results.length >= 50) break;
        }
      }
      if (results.length >= 50) break;
    }
    return results;
  }, [debouncedSearchQuery, allFiles]);

  // Feature 4: Variable Scanner
  const detectedVars = useMemo<VariableItem[]>(() => {
    if (!isVariablesOpen) return [];
    const combinedContent = Object.values(allFiles).join('\n');
    const vars: VariableItem[] = [];
    const addedKeys = new Set<string>();

    const addVar = (key: string, label: string, currentValue: string) => {
      if (!addedKeys.has(key) && currentValue) {
        addedKeys.add(key);
        vars.push({ key, label, currentValue });
      }
    };

    const templateMatches = combinedContent.match(/\{\{([A-Z0-9_]+)\}\}|\$\{([A-Z0-9_]+)\}/g) || [];
    for (const match of templateMatches) {
      const cleanName = match.replace(/[\{\}\$\s]/g, '');
      addVar(match, `Template Var (${cleanName})`, match);
    }

    if (combinedContent.includes('localhost')) addVar('localhost', 'Host', 'localhost');
    if (combinedContent.includes('5432')) addVar('5432', 'PostgreSQL Port', '5432');
    if (combinedContent.includes('3306')) addVar('3306', 'MySQL Port', '3306');
    if (combinedContent.includes('27017')) addVar('27017', 'MongoDB Port', '27017');
    if (combinedContent.includes('postgres')) addVar('postgres', 'DB User/Password', 'postgres');
    if (combinedContent.includes('your-secret-key')) addVar('your-secret-key', 'Secret Key', 'your-secret-key');
    if (combinedContent.includes('change-me')) addVar('change-me', 'Secret/Password', 'change-me');
    if (basePackage && combinedContent.includes(basePackage)) addVar(basePackage, 'Base Package', basePackage);

    return vars;
  }, [isVariablesOpen, allFiles, basePackage]);

  // Feature 4: Variable Replacement
  const handleVariableChange = (oldValue: string, newValue: string) => {
    if (!oldValue || oldValue === newValue) return;
    setVarReplacements((prev) => [...prev, { from: oldValue, to: newValue }]);
  };

  // Feature 3: Download Single File
  const handleDownloadFile = useCallback(() => {
    if (!activeFilePath) return;
    const content = allFiles[activeFilePath] || '';
    const filename = activeFilePath.split('/').pop() || 'file';

    const blob = new Blob([content], { type: 'text/plain' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    showToast(`Downloaded ${filename}`, 'success');
  }, [allFiles, activeFilePath, showToast]);

  // Feature 3: Download All as ZIP (uses identical backend pipeline as main Generate Code)
  const handleDownloadZip = async () => {
    setIsDownloadingZip(true);
    try {
      const r = await downloadProject(varReplacements.length > 0 ? varReplacements : undefined);
      const svcNote =
        targetFramework === 'SPRING_BOOT' && r.activeServices > 0
          ? ` (${r.activeServices} active ${r.activeServices === 1 ? 'service' : 'services'})`
          : '';
      showToast(`Downloaded full project as ZIP archive${svcNote}`, 'success');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      showToast(`Failed to generate ZIP archive: ${msg}`, 'error');
    } finally {
      setIsDownloadingZip(false);
    }
  };

  // Feature 1: Search Result Click
  const handleSearchResultClick = (filePath: string, lineNumber: number) => {
    setActiveFilePath(filePath);
    setTimeout(() => {
      if (editorRef.current) {
        editorRef.current.revealLineInCenter(lineNumber);
        editorRef.current.setPosition({ lineNumber, column: 1 });
        editorRef.current.focus();
      }
    }, 50);
  };

  // Feature 5: Warning Click Navigation
  const handleWarningClick = (targetName: string) => {
    useDiagramStore.getState().onNodesChange(
      useDiagramStore.getState().nodes.map((n) => ({
        type: 'select',
        id: n.id,
        selected: n.data.name === targetName,
      }))
    );
    showToast(`Navigated to entity: ${targetName}`, 'info');
  };

  // Feature 9: Global Keyboard Shortcuts
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const isCmdOrCtrl = e.metaKey || e.ctrlKey;

      if (isCmdOrCtrl && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        setIsSearchOpen(true);
        setIsMinimized(false);
        setTimeout(() => searchInputRef.current?.focus(), 50);
      } else if (isCmdOrCtrl && e.key.toLowerCase() === 'd') {
        e.preventDefault();
        if (isDiffMode) {
          setIsDiffMode(false);
        } else {
          setDiffOriginal({ ...allFiles });
          setDiffSnapshotTime(new Date().toLocaleTimeString());
          setIsDiffMode(true);
        }
      } else if (isCmdOrCtrl && e.shiftKey && e.key.toLowerCase() === 'c') {
        e.preventDefault();
        setCompareMode((prev) => !prev);
      } else if (isCmdOrCtrl && e.key.toLowerCase() === 's') {
        e.preventDefault();
        handleDownloadFile();
      } else if (e.key === 'Escape') {
        if (isSearchOpen || searchQuery) {
          setSearchQuery('');
          setIsSearchOpen(false);
        } else if (isDiffMode) {
          setIsDiffMode(false);
        } else if (compareMode) {
          setCompareMode(false);
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isDiffMode, compareMode, isSearchOpen, searchQuery, allFiles, handleDownloadFile]);

  // Resizing Handlers
  useEffect(() => {
    if (!isResizingV) return;
    const handleMouseMove = (e: MouseEvent) => {
      const newHeight = window.innerHeight - e.clientY;
      if (newHeight >= 200 && newHeight <= window.innerHeight - 100) setDrawerHeight(newHeight);
    };
    const handleMouseUp = () => setIsResizingV(false);
    window.addEventListener('mousemove', handleMouseMove);
    window.addEventListener('mouseup', handleMouseUp);
    return () => {
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mouseup', handleMouseUp);
    };
  }, [isResizingV]);

  useEffect(() => {
    if (!isResizingH) return;
    const handleMouseMove = (e: MouseEvent) => {
      const drawer = document.querySelector('[data-code-preview-body]');
      if (!drawer) return;
      const rect = drawer.getBoundingClientRect();
      const newWidth = e.clientX - rect.left;
      if (newWidth >= 210 && newWidth <= 420) setTreePanelWidth(newWidth);
    };
    const handleMouseUp = () => setIsResizingH(false);
    window.addEventListener('mousemove', handleMouseMove);
    window.addEventListener('mouseup', handleMouseUp);
    return () => {
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mouseup', handleMouseUp);
    };
  }, [isResizingH]);

  const handleCopy = async () => {
    const code = allFiles[activeFilePath] || '';
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      showToast('Failed to copy to clipboard', 'error');
    }
  };

  const activeFileName = activeFilePath.split('/').pop() || activeFilePath;
  const activeCode = allFiles[activeFilePath] || '';
  const frameworkColor = FRAMEWORK_COLORS[targetFramework] || '#38bdf8';
  const badgeClass = BADGE_STYLES[targetFramework.toLowerCase()] || 'text-muted bg-surface-2';
  const frameworkLabel = FRAMEWORK_OPTIONS.find((f) => f.id === targetFramework)?.label || targetFramework;
  const totalFileCount = Object.keys(allFiles).length;

  const activeBasename = activeFilePath.split('/').pop() ?? '';
  const nodeErrors = validationErrors.filter((e) =>
    selectedEntityName ? e.target === selectedEntityName : activeBasename.startsWith(e.target)
  );

  return (
    <div
      className="relative z-[6] flex shrink-0 flex-col overflow-hidden border-t border-accent/20 bg-surface shadow-2xl"
      style={{
        height: isMinimized ? '40px' : `${drawerHeight}px`,
        transition: isResizingV || isResizingH ? 'none' : 'height 0.3s cubic-bezier(0.4, 0, 0.2, 1)',
      }}
    >
      {/* Vertical Resize Handle */}
      {!isMinimized && (
        <div
          className="absolute inset-x-0 top-0 z-10 h-1 cursor-ns-resize transition-all duration-200 hover:bg-accent/50"
          onMouseDown={(e) => {
            e.preventDefault();
            setIsResizingV(true);
          }}
        />
      )}

      {/* Title Bar & IDE Toolbar */}
      <div className="flex h-10 shrink-0 items-center justify-between border-b border-border bg-surface-2 px-4 shadow-sm">
        {/* Left Group */}
        <div className="flex items-center gap-3">
          <button
            className="flex h-7 w-7 items-center justify-center rounded-lg text-muted transition-all duration-200 hover:bg-surface-3 hover:text-accent hover:scale-105"
            onClick={() => setIsMinimized(!isMinimized)}
            title={isMinimized ? 'Expand Preview' : 'Collapse Preview'}
          >
            {isMinimized ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
          </button>
          <Terminal size={14} className="text-accent" />
          <span className="text-[0.8rem] font-medium text-muted">
            Preview — <strong className="font-semibold text-content">{projectName || 'Project'}</strong>
          </span>
          <span className={`rounded-lg px-2 py-1 text-[0.65rem] font-bold uppercase tracking-wide shadow-sm ${badgeClass}`}>
            {frameworkLabel}
          </span>
          <span className="rounded bg-surface-3 px-2 py-0.5 font-mono text-[0.7rem] text-accent">{totalFileCount} files</span>
          {serviceLayerFilePaths.length > 0 && targetFramework === 'SPRING_BOOT' && (
            <span
              data-testid="preview-workflow-count"
              className="inline-flex items-center gap-1 rounded bg-accent/15 px-2 py-0.5 font-mono text-[0.68rem] font-medium text-accent"
              title={`${enabledServiceCount} active service(s) generating ${serviceLayerFilePaths.length} service/controller/repository file(s) under ${basePackage}`}
            >
              <WorkflowIcon size={11} aria-hidden="true" />
              {enabledServiceCount} {enabledServiceCount === 1 ? 'service' : 'services'} · {serviceLayerFilePaths.length}{' '}
              {serviceLayerFilePaths.length === 1 ? 'file' : 'files'}
            </span>
          )}
          {selectedEntityName && (
            <span
              className="card card-hover inline-flex items-center gap-1.5 rounded-lg px-2 py-1 text-[0.7rem] font-semibold shadow-sm transition-all duration-200"
              style={{
                color: frameworkColor,
                backgroundColor: `color-mix(in srgb, ${frameworkColor} 14%, transparent)`,
              }}
            >
              <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: frameworkColor }} aria-hidden="true" />
              {selectedEntityName}
            </span>
          )}
          {compareMode && (
            <span className="text-[0.7rem] font-medium text-muted">
              vs{' '}
              <span className="card rounded-lg bg-surface-3 px-2 py-0.5 text-[0.65rem] font-bold text-accent">
                {FRAMEWORK_OPTIONS.find((f) => f.id === compareFramework)?.label}
              </span>
            </span>
          )}
          {(isLoading || isCompareFetching) && <RefreshCw size={12} className="animate-spin text-accent" />}
        </div>

        {/* Right Group: Toolbar Icon Buttons */}
        <div className="flex items-center gap-1.5">
          {/* Search Toggle */}
          <button
            className={`flex h-7 w-7 items-center justify-center rounded-lg text-xs shadow-sm transition-all duration-200 ${
              isSearchOpen || searchQuery
                ? 'bg-accent/15 text-accent scale-105'
                : 'text-subtle hover:bg-surface-3 hover:text-accent hover:scale-105'
            }`}
            onClick={() => {
              setIsMinimized(false);
              setIsSearchOpen((prev) => !prev);
              if (!isSearchOpen) setTimeout(() => searchInputRef.current?.focus(), 50);
            }}
            title="Search files across generated codebase (Ctrl+F)"
          >
            <Search size={13} />
          </button>

          {/* Variables Panel Toggle */}
          <button
            className={`flex h-7 w-7 items-center justify-center rounded-lg text-xs shadow-sm transition-all duration-200 ${
              isVariablesOpen ? 'bg-accent/15 text-accent scale-105' : 'text-subtle hover:bg-surface-3 hover:text-accent hover:scale-105'
            }`}
            onClick={() => {
              setIsMinimized(false);
              setIsVariablesOpen((prev) => !prev);
            }}
            title="Template Variables Panel"
          >
            <SlidersHorizontal size={13} />
          </button>

          {/* Framework Compare Toggle */}
          <button
            className={`flex h-7 w-7 items-center justify-center rounded-lg text-xs shadow-sm transition-all duration-200 ${
              compareMode ? 'bg-accent/15 text-accent scale-105' : 'text-subtle hover:bg-surface-3 hover:text-accent hover:scale-105'
            }`}
            onClick={() => {
              setIsMinimized(false);
              setCompareMode((prev) => !prev);
            }}
            title="Compare Frameworks (Ctrl+Shift+C)"
          >
            <Layers size={13} />
          </button>

          {/* Diff Mode Toggle */}
          <button
            className={`flex h-7 w-7 items-center justify-center rounded-lg text-xs shadow-sm transition-all duration-200 ${
              isDiffMode ? 'bg-accent/15 text-accent scale-105' : 'text-subtle hover:bg-surface-3 hover:text-accent hover:scale-105'
            }`}
            onClick={() => {
              setIsMinimized(false);
              if (isDiffMode) {
                setIsDiffMode(false);
              } else {
                setDiffOriginal({ ...allFiles });
                setDiffSnapshotTime(new Date().toLocaleTimeString());
                setIsDiffMode(true);
              }
            }}
            title="Diff Mode (Ctrl+D)"
          >
            <GitCompare size={13} />
          </button>

          {/* Download File */}
          <button
            className="flex h-7 w-7 items-center justify-center rounded-lg text-subtle shadow-sm transition-all duration-200 hover:bg-surface-3 hover:text-accent hover:scale-105"
            onClick={handleDownloadFile}
            title="Download Active File (Ctrl+S)"
          >
            <Download size={13} />
          </button>

          {/* Download All as ZIP */}
          <button
            className="flex h-7 w-7 items-center justify-center rounded-lg text-subtle shadow-sm transition-all duration-200 hover:bg-surface-3 hover:text-accent hover:scale-105"
            onClick={handleDownloadZip}
            disabled={isDownloadingZip}
            title="Download Full Project as ZIP"
          >
            {isDownloadingZip ? <RefreshCw size={13} className="animate-spin" /> : <FileArchive size={13} />}
          </button>

          <div className="mx-1.5 h-5 w-[1px] bg-accent/20" />

          {/* Height Presets Dropdown */}
          <select
            className="h-7 rounded-lg border border-border bg-surface-3 px-2 text-[0.7rem] font-medium text-muted shadow-sm outline-none transition-all duration-200 hover:border-accent/50 hover:text-accent focus:border-accent"
            value={drawerHeight}
            onChange={(e) => {
              const val = Number(e.target.value);
              setDrawerHeight(val);
              setIsMinimized(false);
            }}
            title="Drawer Height Preset"
          >
            <option value={300}>300px</option>
            <option value={400}>400px</option>
            <option value={500}>500px</option>
            <option value={600}>600px</option>
            <option value={800}>Full</option>
          </select>

          {onClose && (
            <button
              type="button"
              onClick={onClose}
              aria-label="Close preview"
              title="Close Code Preview"
              className="flex h-7 w-7 items-center justify-center rounded-lg text-subtle transition-colors hover:bg-surface-3 hover:text-content"
            >
              <X size={14} aria-hidden="true" />
            </button>
          )}
        </div>
      </div>

      {/* Drawer Body */}
      {!isMinimized && (
        <div className="flex min-h-0 flex-1 flex-row overflow-hidden" data-code-preview-body>
          {error ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-3 px-4 text-center text-sm text-muted">
              <AlertTriangle size={26} className="text-danger" aria-hidden="true" />
              <div>
                <div className="text-sm font-semibold text-content">Preview Unavailable</div>
                <p className="mt-1 max-w-md text-xs text-muted">{error}</p>
              </div>
              <div className="flex flex-wrap items-center justify-center gap-2">
                <button
                  type="button"
                  onClick={() => fetchAllFiles()}
                  className="btn btn-secondary btn-sm"
                >
                  <RefreshCw size={13} aria-hidden="true" />
                  <span>Retry</span>
                </button>
                {targetFramework === 'SPRING_BOOT' && services.some((s) => s.enabled) && (
                  <button
                    type="button"
                    onClick={() => {
                      const ui = useWorkflowUi.getState();
                      ui.setPanel('code');
                      ui.requestWorkflowTab();
                    }}
                    className="btn btn-accent btn-sm"
                  >
                    <WorkflowIcon size={13} aria-hidden="true" />
                    <span>View Services Java locally</span>
                  </button>
                )}
              </div>
            </div>
          ) : totalFileCount === 0 ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-2.5 text-sm text-muted">
              <RefreshCw size={22} className="animate-spin opacity-50" />
              <span>Add entities to the canvas to view full project tree preview...</span>
            </div>
          ) : (
            <>
              {/* Left Explorer & Search Panel */}
              <div
                className="scroll-thin flex h-full shrink-0 flex-col border-r border-border bg-surface-2"
                style={{ width: `${treePanelWidth}px`, minWidth: 210, maxWidth: 420 }}
              >
                {/* Search Input */}
                {(isSearchOpen || searchQuery) && (
                  <div className="shrink-0 border-b border-border bg-surface-2 p-2.5">
                    <div className="relative flex items-center">
                      <Search size={13} className="absolute left-3 text-subtle" />
                      <input
                        ref={searchInputRef}
                        type="text"
                        placeholder="Search files..."
                        className="w-full rounded-lg border border-border bg-surface py-2 pl-9 pr-12 text-xs text-content placeholder-subtle shadow-sm outline-none transition-all duration-200 focus:border-accent focus:ring-2 focus:ring-accent/20"
                        value={searchQuery}
                        onChange={(e) => setSearchQuery(e.target.value)}
                      />
                      {searchResults.length > 0 && (
                        <span className="absolute right-8 rounded bg-accent/15 px-1.5 py-0.5 text-[0.65rem] font-bold text-accent">
                          {searchResults.length}
                        </span>
                      )}
                      {searchQuery && (
                        <button
                          className="absolute right-2 rounded p-1 text-subtle transition-all duration-200 hover:bg-surface-3 hover:text-accent"
                          onClick={() => setSearchQuery('')}
                        >
                          <X size={12} />
                        </button>
                      )}
                    </div>
                  </div>
                )}

                {/* Explorer View Tabs: 'All' vs Entity Specific View vs Workflows */}
                {!searchQuery && (
                  <div
                    role="group"
                    aria-label="Explorer views"
                    className="flex shrink-0 items-center gap-1 border-b border-border bg-surface-2 px-1.5 py-1.5"
                  >
                    <button
                      type="button"
                      aria-pressed={activeExplorerTab === 'all'}
                      title="All generated project files"
                      className={`shrink-0 rounded-md px-2 py-1 text-[0.68rem] font-semibold transition-colors ${
                        activeExplorerTab === 'all'
                          ? 'border-b-2 border-accent bg-accent/15 text-accent'
                          : 'border-b-2 border-transparent text-subtle hover:bg-surface-3 hover:text-content'
                      }`}
                      onClick={() => setActiveExplorerTab('all')}
                    >
                      All
                    </button>
                    <button
                      type="button"
                      aria-pressed={activeExplorerTab === 'entity'}
                      title={selectedEntityName ? `Files for ${selectedEntityName}` : 'Entity view'}
                      className={`flex min-w-0 flex-1 items-center justify-center gap-1 rounded-md px-1.5 py-1 text-[0.68rem] font-semibold transition-colors ${
                        activeExplorerTab === 'entity'
                          ? 'border-b-2 border-accent bg-accent/15 text-accent'
                          : 'border-b-2 border-transparent text-subtle hover:bg-surface-3 hover:text-content'
                      }`}
                      onClick={() => setActiveExplorerTab('entity')}
                    >
                      {selectedEntityName ? (
                        <>
                          <span
                            className="h-1.5 w-1.5 shrink-0 rounded-full"
                            style={{ backgroundColor: frameworkColor }}
                            aria-hidden="true"
                          />
                          <span className="truncate">{selectedEntityName}</span>
                        </>
                      ) : (
                        <span className="truncate">Entity</span>
                      )}
                    </button>
                    {serviceLayerFilePaths.length > 0 && (
                      <button
                        type="button"
                        aria-pressed={activeExplorerTab === 'services'}
                        title={`${enabledServiceCount} active service(s) · ${serviceLayerFilePaths.length} service-layer file(s)`}
                        className={`flex shrink-0 items-center gap-1 rounded-md px-1.5 py-1 text-[0.68rem] font-semibold transition-colors ${
                          activeExplorerTab === 'services'
                            ? 'border-b-2 border-accent bg-accent/15 text-accent'
                            : 'border-b-2 border-transparent text-subtle hover:bg-surface-3 hover:text-content'
                        }`}
                        onClick={() => setActiveExplorerTab('services')}
                      >
                        <WorkflowIcon size={11} className="shrink-0" aria-hidden="true" />
                        <span>Services</span>
                        <span className="rounded bg-surface-3 px-1 font-mono text-[0.6rem] text-content">
                          {enabledServiceCount || serviceLayerFilePaths.length}
                        </span>
                      </button>
                    )}
                  </div>
                )}

                <div className="flex shrink-0 items-center justify-between border-b border-border px-3 py-1.5 text-[0.64rem] font-bold tracking-widest text-subtle">
                  <span className="truncate">
                    {activeExplorerTab === 'all'
                      ? 'EXPLORER'
                      : activeExplorerTab === 'services'
                      ? 'SERVICE LAYER'
                      : selectedEntityName
                      ? `${selectedEntityName.toUpperCase()} ARCHITECTURE`
                      : 'ENTITY VIEW'}
                  </span>
                  {activeExplorerTab === 'services' && (
                    <span className="shrink-0 font-mono text-[0.6rem] font-normal tracking-normal text-muted">
                      {serviceLayerFilePaths.length} files
                    </span>
                  )}
                </div>

                {/* Explorer File Content List */}
                <div className="scroll-thin flex-1 overflow-y-auto overflow-x-hidden py-1">
                  {searchQuery.trim() ? (
                    // Search Results List
                    searchResults.length === 0 ? (
                      <div className="p-3 text-center text-xs text-subtle">No results for &ldquo;{searchQuery}&rdquo;</div>
                    ) : (
                      <div className="flex flex-col gap-0.5 px-1">
                        {searchResults.map((res, idx) => (
                          <div
                            key={`${res.filePath}-${res.lineNumber}-${idx}`}
                            className="group flex cursor-pointer flex-col rounded p-1.5 text-xs transition-colors hover:bg-surface-3"
                            onClick={() => handleSearchResultClick(res.filePath, res.lineNumber)}
                          >
                            <div className="flex items-center justify-between text-[0.7rem] font-semibold text-content">
                              <span className="truncate">{res.fileName}</span>
                              <span className="text-[0.62rem] text-subtle">L{res.lineNumber}</span>
                            </div>
                            <div className="truncate font-mono text-[0.65rem] text-muted">
                              {res.lineContent.substring(0, res.matchIndex)}
                              <mark className="rounded bg-primary/25 px-0.5 text-content">
                                {res.lineContent.substring(res.matchIndex, res.matchIndex + res.matchLength)}
                              </mark>
                              {res.lineContent.substring(res.matchIndex + res.matchLength)}
                            </div>
                          </div>
                        ))}
                      </div>
                    )
                  ) : activeExplorerTab === 'all' ? (
                    // Real Full Folder Directory Tree View
                    <div className="flex flex-col gap-0.5">
                      {fileTree.map((node) => (
                        <TreeItem
                          key={node.path}
                          node={node}
                          depth={0}
                          activeFilePath={activeFilePath}
                          selectedEntityName={selectedEntityName}
                          frameworkColor={frameworkColor}
                          allFiles={allFiles}
                          onSelect={setActiveFilePath}
                          defaultExpanded={true}
                        />
                      ))}

                      {/* Diagram Warnings Section */}
                      {validationErrors.length > 0 && (
                        <div className="mt-3 flex flex-col border-t border-amber-500/20 pt-2">
                          <div className="flex items-center gap-1 px-3 text-[0.68rem] font-bold text-amber-500">
                            <AlertTriangle size={11} />
                            <span>Diagram Warnings ({validationErrors.length})</span>
                          </div>
                          <div className="flex flex-col py-1">
                            {validationErrors.map((err, idx) => (
                              <div
                                key={idx}
                                className="flex cursor-pointer items-center gap-1.5 px-4 py-1 text-[0.68rem] text-amber-400 hover:bg-amber-500/10"
                                onClick={() => handleWarningClick(err.target)}
                              >
                                <AlertTriangle size={10} className="shrink-0" />
                                <span className="font-semibold">{err.target}:</span>
                                <span className="truncate opacity-90">{err.message}</span>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  ) : activeExplorerTab === 'services' ? (
                    <div className="flex flex-col gap-1 px-1.5 py-1">
                      {serviceLayerFilePaths.map((filePath) => {
                        const fileName = filePath.split('/').pop() ?? filePath;
                        const isActive = filePath === activeFilePath;
                        const purpose = describeServiceLayerFile(filePath);
                        return (
                          <button
                            key={filePath}
                            type="button"
                            data-filepath={filePath}
                            title={`${filePath} — ${purpose}`}
                            onClick={() => setActiveFilePath(filePath)}
                            className={`flex w-full flex-col rounded px-2 py-1.5 text-left transition-colors ${
                              isActive
                                ? 'bg-surface-3 font-semibold text-content'
                                : 'text-muted hover:bg-surface-2 hover:text-content'
                            }`}
                          >
                            <span className="flex items-center gap-1.5 truncate text-[0.73rem]">
                              {getFileIcon(fileName, filePath)}
                              <span className="truncate">{fileName}</span>
                            </span>
                            <span className="truncate pl-4 text-[0.61rem] font-normal text-subtle">
                              {purpose}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  ) : (
                    // Categorized Entity View (Grouped by Application Layer, API, Business Logic, Workflows, DTOs, Tests, etc.)
                    <div className="flex flex-col gap-2.5 px-1 py-1 scroll-thin">
                      {!selectedEntityName ? (
                        <div className="p-4 text-center text-xs text-subtle">
                          Select an entity on the canvas to view its architecture files
                        </div>
                      ) : entityFilesGrouped.length === 0 ? (
                        <div className="p-4 text-center text-xs text-subtle">
                          No generated files found for entity &ldquo;{selectedEntityName}&rdquo;
                        </div>
                      ) : (
                        entityFilesGrouped.map((group) => (
                          <div key={group.category} className="flex flex-col gap-0.5">
                            {/* Category Group Header */}
                            <div className="flex items-center justify-between border-b border-border/60 bg-surface-2/60 px-2 py-1 text-[0.68rem] font-bold text-muted rounded-t">
                              <span className="flex items-center gap-1.5">
                                {getCategoryIcon(group.category)}
                                {group.category}
                              </span>
                              <span className="font-mono text-[0.6rem] text-subtle">{group.files.length}</span>
                            </div>

                            {/* Entity Files under Category */}
                            <div className="flex flex-col gap-0.5 pt-0.5">
                              {group.files.map((file) => {
                                const isActive = file.path === activeFilePath;
                                return (
                                  <div
                                    key={file.path}
                                    data-filepath={file.path}
                                    className={`group flex cursor-pointer items-center justify-between rounded px-2 py-1.5 text-xs transition-colors ${
                                      isActive
                                        ? 'bg-surface-3 font-semibold text-content'
                                        : 'text-muted hover:bg-surface-2 hover:text-content'
                                    }`}
                                    style={{
                                      borderLeft: `3px solid ${frameworkColor}`,
                                    }}
                                    onClick={() => setActiveFilePath(file.path)}
                                  >
                                    <div className="flex items-center gap-1.5 truncate">
                                      {getFileIcon(file.name, file.path)}
                                      <span className="truncate font-medium text-[0.74rem]">{file.name}</span>
                                    </div>
                                  </div>
                                );
                              })}
                            </div>
                          </div>
                        ))
                      )}
                    </div>
                  )}
                </div>
              </div>

              {/* Horizontal Resize Handle */}
              <div
                className={`w-[3px] shrink-0 cursor-col-resize transition-colors hover:bg-primary/40 ${
                  isResizingH ? 'bg-primary/50' : 'bg-transparent'
                }`}
                onMouseDown={(e) => {
                  e.preventDefault();
                  setIsResizingH(true);
                }}
              />

              {/* Editor Workspace */}
              <div className="flex h-full min-w-0 flex-1 flex-col overflow-hidden">
                {/* Tab Bar */}
                <div className="flex h-[36px] shrink-0 items-center gap-2 border-b border-border bg-surface-2 px-3 shadow-sm">
                  <div className="card card-hover flex h-full items-center gap-2 border-b-2 border-accent px-4 text-[0.75rem] font-semibold text-content transition-all duration-200">
                    {getFileIcon(activeFileName, activeFilePath)}
                    <span>{activeFileName}</span>
                  </div>
                  <div className="flex-1" />

                  {/* Copy Button */}
                  <button
                    className={`flex items-center gap-1.5 rounded-lg border px-3 py-1 text-[0.7rem] font-semibold shadow-sm transition-all duration-200 ${
                      copied
                        ? 'border-accent/50 bg-accent/10 text-accent scale-105'
                        : 'border-border text-subtle hover:border-accent/50 hover:bg-surface-3 hover:text-accent'
                    }`}
                    onClick={handleCopy}
                    title="Copy to clipboard"
                  >
                    {copied ? <Check size={13} /> : <Copy size={13} />}
                    <span>{copied ? 'Copied!' : 'Copy'}</span>
                  </button>

                  {/* Toolbar Diff Toggle Button */}
                  <button
                    className={`flex items-center gap-1.5 rounded-lg border px-3 py-1 text-[0.7rem] font-semibold shadow-sm transition-all duration-200 ${
                      isDiffMode
                        ? 'border-accent/50 bg-accent/15 text-accent scale-105'
                        : 'border-border text-subtle hover:border-accent/50 hover:bg-surface-3 hover:text-accent'
                    }`}
                    onClick={() => {
                      if (isDiffMode) {
                        setIsDiffMode(false);
                      } else {
                        setDiffOriginal({ ...allFiles });
                        setDiffSnapshotTime(new Date().toLocaleTimeString());
                        setIsDiffMode(true);
                      }
                    }}
                    title="Compare with snapshot (Ctrl+D)"
                  >
                    <GitCompare size={13} />
                    <span>{isDiffMode ? 'Exit Diff' : 'Diff'}</span>
                  </button>
                </div>

                {/* Breadcrumb Path */}
                <div className="scroll-thin flex shrink-0 items-center gap-0.5 overflow-x-auto whitespace-nowrap border-b border-border bg-surface-2/50 px-3.5 py-1 font-mono text-[0.68rem] text-subtle">
                  {activeFilePath.split('/').map((seg, i, arr) => (
                    <React.Fragment key={i}>
                      <span className={i === arr.length - 1 ? 'font-medium text-content' : ''}>{seg}</span>
                      {i < arr.length - 1 && <ChevronRight size={10} className="shrink-0 opacity-50" />}
                    </React.Fragment>
                  ))}
                </div>

                {/* Warning Banner */}
                {nodeErrors.length > 0 && (
                  <div className="flex shrink-0 items-center gap-2 border-b border-amber-500/20 bg-amber-500/8 px-4 py-1.5 text-xs text-amber-400">
                    <AlertTriangle size={12} className="shrink-0" />
                    <span>
                      This entity has {nodeErrors.length} validation {nodeErrors.length === 1 ? 'issue' : 'issues'}.{' '}
                      {nodeErrors.map((e) => e.message).join(' · ')}
                    </span>
                  </div>
                )}

                {/* Diff Snapshot Banner */}
                {isDiffMode && (
                  <div className="flex shrink-0 items-center justify-between border-b border-primary/20 bg-primary/10 px-4 py-1.5 text-xs text-primary">
                    <div className="flex items-center gap-2">
                      <GitCompare size={13} />
                      <span>Comparing snapshot from {diffSnapshotTime} to current</span>
                    </div>
                    <button
                      className="rounded bg-primary/20 px-2 py-0.5 text-[0.65rem] font-semibold text-primary hover:bg-primary/30"
                      onClick={() => setIsDiffMode(false)}
                    >
                      Exit Diff
                    </button>
                  </div>
                )}

                {/* Compare Mode Framework Selector Header */}
                {compareMode && (
                  <div className="flex shrink-0 items-center justify-between border-b border-border bg-surface-3 px-3 py-1 text-xs">
                    <div className="flex items-center gap-2">
                      <span className="font-semibold text-content">{targetFramework}</span>
                      <span className="text-subtle">vs</span>
                      <select
                        className="rounded border border-border bg-surface px-2 py-0.5 text-xs font-semibold text-primary outline-none"
                        value={compareFramework}
                        onChange={(e) => setCompareFramework(e.target.value)}
                      >
                        {FRAMEWORK_OPTIONS.filter((f) => f.id !== targetFramework).map((f) => (
                          <option key={f.id} value={f.id}>
                            {f.label}
                          </option>
                        ))}
                      </select>
                    </div>
                    <button
                      className="rounded bg-surface-2 px-2 py-0.5 text-[0.65rem] font-semibold text-subtle hover:text-content"
                      onClick={() => setCompareMode(false)}
                    >
                      Exit Compare
                    </button>
                  </div>
                )}

                {/* Monaco Editor Container */}
                <div className="relative flex min-h-0 flex-1 flex-row">
                  {isDiffMode ? (
                    // Monaco Diff Editor
                    <DiffEditor
                      height="100%"
                      original={diffOriginal[activeFilePath] || '// No previous snapshot'}
                      modified={activeCode}
                      language={getLanguageFromPath(activeFilePath)}
                      theme={theme === 'dark' ? 'vs-dark' : 'vs'}
                      options={{
                        readOnly: true,
                        renderSideBySide: true,
                        minimap: { enabled: false },
                        fontSize: 13,
                        lineHeight: 20,
                        fontFamily: "'JetBrains Mono', 'Fira Code', 'Cascadia Code', monospace",
                        fontLigatures: true,
                        automaticLayout: true,
                        padding: { top: 8, bottom: 8 },
                      }}
                    />
                  ) : compareMode ? (
                    // Split Editors for Framework Comparison
                    <div className="flex h-full w-full flex-row">
                      {/* Primary Framework Editor */}
                      <div className="flex h-full flex-1 flex-col border-r border-border">
                        <div className="bg-surface-2 px-3 py-1 text-[0.65rem] font-bold text-subtle border-b border-border truncate">
                          {frameworkLabel} — {activeFileName}
                        </div>
                        <div className="relative flex-1">
                          <Editor
                            height="100%"
                            language={getLanguageFromPath(activeFilePath)}
                            theme={theme === 'dark' ? 'vs-dark' : 'vs'}
                            value={activeCode}
                            options={{
                              readOnly: true,
                              minimap: { enabled: false },
                              fontSize: 12,
                              automaticLayout: true,
                            }}
                          />
                        </div>
                      </div>

                      {/* Secondary Framework Editor */}
                      <div className="flex h-full flex-1 flex-col">
                        <div className="bg-surface-2 px-3 py-1 text-[0.65rem] font-bold text-subtle border-b border-border truncate">
                          {FRAMEWORK_OPTIONS.find((f) => f.id === compareFramework)?.label} —{' '}
                          {getEquivalentFilePath(activeFilePath, compareFiles).split('/').pop() || 'File'}
                        </div>
                        <div className="relative flex-1">
                          <Editor
                            height="100%"
                            language={getLanguageFromPath(getEquivalentFilePath(activeFilePath, compareFiles))}
                            theme={theme === 'dark' ? 'vs-dark' : 'vs'}
                            value={
                              compareFiles[getEquivalentFilePath(activeFilePath, compareFiles)] ||
                              '// No equivalent file in target framework'
                            }
                            options={{
                              readOnly: true,
                              minimap: { enabled: false },
                              fontSize: 12,
                              automaticLayout: true,
                            }}
                          />
                        </div>
                      </div>
                    </div>
                  ) : (
                    // Standard Single Monaco Editor
                    <Editor
                      height="100%"
                      language={getLanguageFromPath(activeFilePath)}
                      theme={theme === 'dark' ? 'vs-dark' : 'vs'}
                      value={activeCode}
                      onMount={(editor) => {
                        editorRef.current = editor;
                      }}
                      loading={
                        <div className="flex flex-col items-center justify-center gap-2 text-sm text-muted">
                          <RefreshCw size={18} className="animate-spin" />
                          <span>Loading editor...</span>
                        </div>
                      }
                      options={{
                        readOnly: true,
                        minimap: { enabled: false },
                        fontSize: 13,
                        lineHeight: 20,
                        fontFamily: "'JetBrains Mono', 'Fira Code', 'Cascadia Code', monospace",
                        fontLigatures: true,
                        scrollBeyondLastLine: false,
                        wordWrap: 'on',
                        automaticLayout: true,
                        padding: { top: 8, bottom: 8 },
                        lineNumbers: 'on',
                        renderLineHighlight: 'line',
                        guides: { indentation: true },
                        scrollbar: {
                          verticalScrollbarSize: 10,
                          horizontalScrollbarSize: 10,
                          verticalSliderSize: 6,
                        },
                        overviewRulerLanes: 0,
                        hideCursorInOverviewRuler: true,
                        overviewRulerBorder: false,
                      }}
                    />
                  )}
                </div>
              </div>

              {/* Sliding Variables Panel */}
              {isVariablesOpen && (
                <div className="scroll-thin flex h-full w-[220px] shrink-0 flex-col border-l border-border bg-surface-2 p-3">
                  <div className="flex items-center justify-between border-b border-border pb-2">
                    <span className="text-xs font-bold text-content">Variables</span>
                    <button
                      className="text-subtle hover:text-content"
                      onClick={() => setIsVariablesOpen(false)}
                    >
                      <X size={14} />
                    </button>
                  </div>

                  <div className="scroll-thin flex-1 overflow-y-auto py-2 flex flex-col gap-3">
                    {detectedVars.length === 0 ? (
                      <div className="text-center text-xs text-subtle">No variables detected.</div>
                    ) : (
                      detectedVars.map((v) => (
                        <div key={v.key} className="flex flex-col gap-1">
                          <label className="text-[0.68rem] font-semibold text-muted">{v.label}</label>
                          <input
                            type="text"
                            className="rounded border border-border bg-surface px-2 py-1 text-xs text-content outline-none focus:border-primary"
                            value={v.currentValue}
                            onChange={(e) => handleVariableChange(v.currentValue, e.target.value)}
                          />
                        </div>
                      ))
                    )}
                  </div>

                  <button
                    className="mt-2 w-full rounded border border-border bg-surface py-1.5 text-xs font-medium text-subtle transition-colors hover:bg-surface-3 hover:text-content"
                    onClick={() => {
                      setVarReplacements([]);
                      fetchAllFiles();
                      showToast('Reset variables to generated content', 'info');
                    }}
                  >
                    Reset to generated
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
};
