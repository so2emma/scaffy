import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Background,
  BackgroundVariant,
  ConnectionMode,
  Controls,
  MiniMap,
  OnNodeDrag,
  ReactFlow,
  getNodesBounds,
  getViewportForBounds,
  useReactFlow,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import {
  ArrowDownUp,
  ArrowLeftRight,
  Code,
  FileText,
  GitCommitHorizontal,
  Image as ImageIcon,
  LayoutGrid,
  LayoutTemplate,
  ListCollapse,
  Loader2,
  Map as MapIcon,
  Maximize2,
  MoreHorizontal,
  PanelRight,
  Plus,
  Redo2,
  Spline,
  Undo2,
  Upload,
} from 'lucide-react';
import { toPng } from 'html-to-image';
import jsPDF from 'jspdf';
import { useDiagramStore, EntityNode as EntityNodeType } from '../store/useDiagramStore';
import { EntityNode } from './EntityNode';
import { ErdMarkerDefs, RelationshipEdge, SmoothStepEdge } from './RelationshipEdge';
import { ValidationErrors } from './ValidationErrors';
import { ErdLegendPopover } from './ErdLegendPopover';
import { useToast } from '../hooks/useToast';
import { estimateNodeDimensions } from '../utils/diagramLayout';

const nodeTypes = {
  entityNode: EntityNode,
};

const edgeTypes = {
  relationship: RelationshipEdge,
  smoothstep: SmoothStepEdge,
};

interface CanvasProps {
  onOpenImport: () => void;
  onOpenTemplates: () => void;
  onToggleCodePreview: () => void;
  isCodePreviewOpen: boolean;
}

const ToolbarButton: React.FC<{
  onClick?: () => void;
  disabled?: boolean;
  pressed?: boolean;
  title?: string;
  ariaLabel?: string;
  className?: string;
  children: React.ReactNode;
}> = ({ onClick, disabled, pressed, title, ariaLabel, className = '', children }) => (
  <button
    type="button"
    onClick={() => {
      if (disabled) return;
      onClick?.();
    }}
    aria-disabled={disabled || undefined}
    aria-pressed={pressed}
    aria-label={ariaLabel}
    title={title}
    className={`flex min-h-[28px] min-w-[26px] shrink-0 items-center justify-center gap-1 rounded-md px-1.5 @[880px]:px-2 py-1 text-xs font-medium whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${
      disabled
        ? 'cursor-not-allowed text-subtle opacity-45'
        : pressed
          ? 'border border-accent/35 bg-accent/15 text-accent'
          : 'border border-transparent text-content hover:bg-surface-hover hover:text-accent'
    } ${className}`}
  >
    {children}
  </button>
);

const isEditableElement = (el: EventTarget | null): boolean => {
  if (!(el instanceof HTMLElement)) return false;
  if (el.isContentEditable) return true;
  return Boolean(
    el.closest('input, textarea, select, [contenteditable="true"], [contenteditable=""]'),
  );
};

export const Canvas: React.FC<CanvasProps> = ({
  onOpenImport,
  onOpenTemplates,
  onToggleCodePreview,
  isCodePreviewOpen,
}) => {
  const nodes = useDiagramStore((state) => state.nodes);
  const edges = useDiagramStore((state) => state.edges);
  const addEntity = useDiagramStore((state) => state.addEntity);
  const onNodesChange = useDiagramStore((state) => state.onNodesChange);
  const onEdgesChange = useDiagramStore((state) => state.onEdgesChange);
  const onConnect = useDiagramStore((state) => state.onConnect);
  const setSelectedEdgeId = useDiagramStore((state) => state.setSelectedEdgeId);
  const setSelectedNodeId = useDiagramStore((state) => state.setSelectedNodeId);
  const validationErrors = useDiagramStore((state) => state.validationErrors);

  const past = useDiagramStore((state) => state.past);
  const future = useDiagramStore((state) => state.future);
  const undo = useDiagramStore((state) => state.undo);
  const redo = useDiagramStore((state) => state.redo);
  const autoLayout = useDiagramStore((state) => state.autoLayout);
  const takeSnapshot = useDiagramStore((state) => state.takeSnapshot);
  const recomputeEdgeHandles = useDiagramStore((state) => state.recomputeEdgeHandles);
  const projectName = useDiagramStore((state) => state.projectName);
  const importVersion = useDiagramStore((state) => state.importVersion);
  const layoutVersion = useDiagramStore((state) => state.layoutVersion);
  const focusRequest = useDiagramStore((state) => state.focusRequest);
  const focusValidationTarget = useDiagramStore((state) => state.focusValidationTarget);

  const edgeRoutingStyle = useDiagramStore((state) => state.edgeRoutingStyle);
  const setEdgeRoutingStyle = useDiagramStore((state) => state.setEdgeRoutingStyle);
  const layoutDirection = useDiagramStore((state) => state.layoutDirection);
  const setLayoutDirection = useDiagramStore((state) => state.setLayoutDirection);
  const compactMode = useDiagramStore((state) => state.compactMode);
  const toggleCompactMode = useDiagramStore((state) => state.toggleCompactMode);
  const inspectorOpen = useDiagramStore((state) => state.inspectorOpen);
  const inspectorTab = useDiagramStore((state) => state.inspectorTab);
  const toggleDetailsInspector = useDiagramStore((state) => state.toggleDetailsInspector);

  const { getNodes, getNode, getZoom, fitView, setCenter } = useReactFlow();
  const [isExporting, setIsExporting] = useState(false);
  const [showMiniMap, setShowMiniMap] = useState(true);
  const [showMoreMenu, setShowMoreMenu] = useState(false);
  const [statusMessage, setStatusMessage] = useState('');
  const toolbarRef = useRef<HTMLDivElement>(null);
  const moreMenuRef = useRef<HTMLDivElement>(null);
  const { showToast } = useToast();

  useEffect(() => {
    if (!showMoreMenu) return;
    const onDown = (e: MouseEvent) => {
      if (moreMenuRef.current && !moreMenuRef.current.contains(e.target as Node)) {
        setShowMoreMenu(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setShowMoreMenu(false);
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [showMoreMenu]);

  // Roving-tabindex keyboard navigation fallback for role="toolbar" when native focusgroup is unsupported
  useEffect(() => {
    const bar = toolbarRef.current;
    if (!bar || 'focusGroup' in HTMLElement.prototype) return;

    const getToolbarButtons = () =>
      Array.from(bar.querySelectorAll<HTMLButtonElement>('button:not([hidden])'));

    const syncTabIndex = (activeEl?: HTMLElement) => {
      const items = getToolbarButtons();
      if (items.length === 0) return;
      const activeIndex = activeEl ? items.indexOf(activeEl as HTMLButtonElement) : 0;
      const targetIndex = activeIndex >= 0 ? activeIndex : 0;
      items.forEach((btn, idx) => {
        btn.tabIndex = idx === targetIndex ? 0 : -1;
      });
    };

    syncTabIndex();

    const handleFocusIn = (e: FocusEvent) => {
      const items = getToolbarButtons();
      if (e.target instanceof HTMLButtonElement && items.includes(e.target)) {
        syncTabIndex(e.target);
      }
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      const items = getToolbarButtons();
      if (items.length === 0) return;
      const currentIdx = items.indexOf(document.activeElement as HTMLButtonElement);
      if (currentIdx === -1) return;

      const rtl = getComputedStyle(bar).direction === 'rtl';
      let nextIdx: number | null = null;
      if (e.key === 'ArrowRight') nextIdx = (currentIdx + (rtl ? -1 : 1) + items.length) % items.length;
      else if (e.key === 'ArrowLeft') nextIdx = (currentIdx + (rtl ? 1 : -1) + items.length) % items.length;
      else if (e.key === 'Home') nextIdx = 0;
      else if (e.key === 'End') nextIdx = items.length - 1;

      if (nextIdx !== null) {
        e.preventDefault();
        syncTabIndex(items[nextIdx]);
        items[nextIdx].focus();
      }
    };

    bar.addEventListener('focusin', handleFocusIn);
    bar.addEventListener('keydown', handleKeyDown);
    return () => {
      bar.removeEventListener('focusin', handleFocusIn);
      bar.removeEventListener('keydown', handleKeyDown);
    };
  }, [nodes.length, validationErrors.length]);

  // The inspector opens alongside the first entity and reduces the canvas width.
  const hasEntities = nodes.length > 0;
  useEffect(() => {
    if (!hasEntities) return;
    const timer = setTimeout(() => {
      fitView({ padding: 0.18, minZoom: 0.15, maxZoom: 1 });
    }, 100);
    return () => clearTimeout(timer);
  }, [hasEntities, fitView]);

  // Fit view smoothly after imports or auto-layout
  useEffect(() => {
    if (importVersion === 0 && layoutVersion === 0) return;
    const timer = setTimeout(() => {
      fitView({ padding: 0.18, minZoom: 0.15, maxZoom: 1.05, duration: 250 });
    }, 60);
    return () => clearTimeout(timer);
  }, [importVersion, layoutVersion, fitView]);

  // Smooth pan/center whenever Sidebar, Details, or Validation requests focusing an entity
  useEffect(() => {
    if (!focusRequest) return;
    const targetNode = getNode(focusRequest.nodeId);
    if (!targetNode) return;
    const dims = estimateNodeDimensions(targetNode as EntityNodeType, compactMode);
    const targetZoom = Math.min(1.15, Math.max(getZoom(), 0.85));
    setCenter(
      targetNode.position.x + dims.width / 2,
      targetNode.position.y + dims.height / 2,
      { zoom: targetZoom, duration: 350 },
    );
  }, [focusRequest, getNode, getZoom, setCenter, compactMode]);

  const downloadImage = (dataUrl: string, filename: string) => {
    const a = document.createElement('a');
    a.setAttribute('download', filename);
    a.setAttribute('href', dataUrl);
    a.click();
  };

  const handleExport = async (format: 'png' | 'pdf') => {
    const currentNodes = getNodes();
    if (currentNodes.length === 0) return;

    setIsExporting(true);
    try {
      const nodesBounds = getNodesBounds(currentNodes);
      const imageWidth = Math.max(800, nodesBounds.width + 120);
      const imageHeight = Math.max(600, nodesBounds.height + 120);

      const viewport = getViewportForBounds(nodesBounds, imageWidth, imageHeight, 0.1, 2, 0.06);

      const viewportNode = document.querySelector('.react-flow__viewport') as HTMLElement;
      if (!viewportNode) throw new Error('Viewport not found');

      const dataUrl = await toPng(viewportNode, {
        backgroundColor: getComputedStyle(viewportNode).getPropertyValue('--c-canvas').trim(),
        width: imageWidth,
        height: imageHeight,
        style: {
          width: `${imageWidth}px`,
          height: `${imageHeight}px`,
          transform: `translate(${viewport.x}px, ${viewport.y}px) scale(${viewport.zoom})`,
        },
      });

      if (format === 'png') {
        downloadImage(dataUrl, `${projectName || 'diagram'}.png`);
        setStatusMessage('Diagram exported as PNG');
      } else {
        const pdf = new jsPDF({
          orientation: imageWidth > imageHeight ? 'landscape' : 'portrait',
          unit: 'px',
          format: [imageWidth, imageHeight],
        });
        pdf.addImage(dataUrl, 'PNG', 0, 0, imageWidth, imageHeight);
        pdf.save(`${projectName || 'diagram'}.pdf`);
        setStatusMessage('Diagram exported as PDF');
      }
    } catch (e) {
      console.error('Export failed', e);
      showToast('Failed to export diagram.', 'error');
    } finally {
      setIsExporting(false);
    }
  };

  // Input-safe Undo/Redo shortcuts (never hijack native undo inside text inputs/selects/textareas)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (isEditableElement(e.target) || isEditableElement(document.activeElement)) {
        return;
      }
      const isCmdOrCtrl = e.metaKey || e.ctrlKey;
      if (!isCmdOrCtrl) return;

      const key = e.key.toLowerCase();
      if (key === 'z') {
        e.preventDefault();
        if (e.shiftKey) redo();
        else undo();
      } else if (key === 'y') {
        e.preventDefault();
        redo();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [undo, redo]);

  const handleEdgeClick = useCallback(
    (_: React.MouseEvent, edge: { id: string }) => {
      setSelectedEdgeId(edge.id, true);
    },
    [setSelectedEdgeId],
  );

  const handlePaneClick = useCallback(() => {
    setSelectedEdgeId(null, false);
    setSelectedNodeId(null, false);
  }, [setSelectedEdgeId, setSelectedNodeId]);

  const handleNodeDrag: OnNodeDrag<EntityNodeType> = useCallback(
    (_event, node) => {
      recomputeEdgeHandles([node.id]);
    },
    [recomputeEdgeHandles],
  );

  const handleValidationErrorClick = useCallback(
    (targetName: string) => {
      focusValidationTarget(targetName);
    },
    [focusValidationTarget],
  );

  const separator = (
    <span
      role="separator"
      aria-orientation="vertical"
      className="mx-0.5 h-4 w-0 shrink-0 border-l border-border"
    />
  );

  return (
    <div className="@container flex h-full w-full flex-col bg-canvas">
      {/* Live region for toolbar status announcements */}
      <p role="status" className="visually-hidden">
        {statusMessage}
      </p>

      {/* Single-Row Docked Canvas Toolbar (zero horizontal scrollbar; secondary actions fold into More menu on narrow viewports) */}
      <div
        ref={toolbarRef}
        role="toolbar"
        aria-label="Diagram canvas toolbar"
        data-testid="canvas-toolbar"
        {...({ focusgroup: 'toolbar wrap' } as Record<string, string>)}
        className="relative z-20 flex h-11 shrink-0 flex-nowrap items-center justify-between gap-1 border-b border-border bg-surface px-2"
      >
        <div className="flex min-w-0 shrink flex-nowrap items-center gap-0.5 @[900px]:gap-1">
          {/* History */}
          <div role="group" aria-label="History" className="flex items-center gap-0.5">
            <ToolbarButton
              onClick={() => {
                undo();
                setStatusMessage('Undid last diagram change');
              }}
              disabled={past.length === 0}
              ariaLabel="Undo"
              title="Undo (Ctrl+Z)"
            >
              <Undo2 size={14} aria-hidden="true" />
            </ToolbarButton>
            <ToolbarButton
              onClick={() => {
                redo();
                setStatusMessage('Redid diagram change');
              }}
              disabled={future.length === 0}
              ariaLabel="Redo"
              title="Redo (Ctrl+Y)"
            >
              <Redo2 size={14} aria-hidden="true" />
            </ToolbarButton>
          </div>

          {separator}

          {/* Layout & View */}
          <div role="group" aria-label="Layout and view" className="flex items-center gap-1">
            <ToolbarButton
              onClick={() => {
                autoLayout();
                setStatusMessage('Auto-layout applied');
              }}
              disabled={nodes.length === 0}
              ariaLabel="Layout"
              title="Auto-arrange entity nodes without overlaps"
            >
              <LayoutGrid size={14} aria-hidden="true" />
              <span className="hidden @[520px]:inline">Layout</span>
            </ToolbarButton>

            {/* LR / TB Direction Segmented Control */}
            <div
              className="hidden items-center rounded-md border border-border bg-surface-2 p-0.5 @[680px]:flex"
              role="group"
              aria-label="Layout direction"
            >
              <button
                type="button"
                aria-pressed={layoutDirection === 'LR'}
                aria-label="Left to right layout"
                title="Left-to-Right layout"
                onClick={() => {
                  setLayoutDirection('LR');
                  setStatusMessage('Switched to left-to-right layout');
                }}
                className={`flex h-6 items-center gap-1 rounded px-1.5 text-[11px] font-medium transition-colors focus-visible:outline-2 focus-visible:outline-accent ${
                  layoutDirection === 'LR'
                    ? 'bg-surface text-accent shadow-xs'
                    : 'text-muted hover:text-content'
                }`}
              >
                <ArrowLeftRight size={12} aria-hidden="true" />
                <span className="hidden @[1140px]:inline">LR</span>
              </button>
              <button
                type="button"
                aria-pressed={layoutDirection === 'TB'}
                aria-label="Top to bottom layout"
                title="Top-to-Bottom layout"
                onClick={() => {
                  setLayoutDirection('TB');
                  setStatusMessage('Switched to top-to-bottom layout');
                }}
                className={`flex h-6 items-center gap-1 rounded px-1.5 text-[11px] font-medium transition-colors focus-visible:outline-2 focus-visible:outline-accent ${
                  layoutDirection === 'TB'
                    ? 'bg-surface text-accent shadow-xs'
                    : 'text-muted hover:text-content'
                }`}
              >
                <ArrowDownUp size={12} aria-hidden="true" />
                <span className="hidden @[1140px]:inline">TB</span>
              </button>
            </div>

            <ToolbarButton
              onClick={() => {
                fitView({ padding: 0.16, minZoom: 0.15, maxZoom: 1.05, duration: 250 });
                setStatusMessage('Fitted diagram to view');
              }}
              disabled={nodes.length === 0}
              title="Fit View"
              ariaLabel="Fit View"
            >
              <Maximize2 size={14} aria-hidden="true" />
              <span className="hidden @[1080px]:inline">Fit View</span>
            </ToolbarButton>

            {/* Orthogonal / Curved Edge Toggle */}
            <div
              className="hidden items-center rounded-md border border-border bg-surface-2 p-0.5 @[820px]:flex"
              role="group"
              aria-label="Relationship line routing"
            >
              <button
                type="button"
                aria-pressed={edgeRoutingStyle === 'orthogonal'}
                title="Orthogonal step edges"
                onClick={() => {
                  setEdgeRoutingStyle('orthogonal');
                  setStatusMessage('Switched to orthogonal edges');
                }}
                className={`flex h-6 items-center gap-1 rounded px-1.5 text-[11px] font-medium transition-colors focus-visible:outline-2 focus-visible:outline-accent ${
                  edgeRoutingStyle === 'orthogonal'
                    ? 'bg-surface text-accent shadow-xs'
                    : 'text-muted hover:text-content'
                }`}
              >
                <GitCommitHorizontal size={12} aria-hidden="true" />
                <span className="hidden @[980px]:inline">Orthogonal</span>
              </button>
              <button
                type="button"
                aria-pressed={edgeRoutingStyle === 'curved'}
                title="Curved Bezier edges"
                onClick={() => {
                  setEdgeRoutingStyle('curved');
                  setStatusMessage('Switched to curved edges');
                }}
                className={`flex h-6 items-center gap-1 rounded px-1.5 text-[11px] font-medium transition-colors focus-visible:outline-2 focus-visible:outline-accent ${
                  edgeRoutingStyle === 'curved'
                    ? 'bg-surface text-accent shadow-xs'
                    : 'text-muted hover:text-content'
                }`}
              >
                <Spline size={12} aria-hidden="true" />
                <span className="hidden @[980px]:inline">Curved</span>
              </button>
            </div>

            <div className="hidden items-center gap-0.5 @[900px]:flex">
              <ToolbarButton
                onClick={() => {
                  toggleCompactMode();
                  setStatusMessage(
                    compactMode ? 'Expanded entity cards' : 'Switched to compact entity cards',
                  );
                }}
                pressed={compactMode}
                title={
                  compactMode
                    ? 'Switch to full inline-editing cards'
                    : 'Switch to compact schema overview cards'
                }
              >
                <ListCollapse size={14} aria-hidden="true" />
                <span className="hidden @[1180px]:inline">Compact</span>
              </ToolbarButton>

              <ToolbarButton
                onClick={() => {
                  setShowMiniMap((prev) => !prev);
                  setStatusMessage(showMiniMap ? 'Minimap hidden' : 'Minimap shown');
                }}
                pressed={showMiniMap}
                ariaLabel="Toggle minimap"
                title={showMiniMap ? 'Hide minimap' : 'Show minimap'}
              >
                <MapIcon size={14} aria-hidden="true" />
              </ToolbarButton>
            </div>
          </div>

          <span
            role="separator"
            aria-orientation="vertical"
            className="mx-0.5 hidden h-4 w-0 shrink-0 border-l border-border @[760px]:block"
          />

          {/* Import / Export / Legend (inline on wide canvas; overflow menu below 900px) */}
          <div role="group" aria-label="Import and export" className="hidden items-center gap-0.5 @[760px]:flex">
            <ToolbarButton
              onClick={onOpenImport}
              title="Import diagram JSON, SQL DDL, or backend folder"
            >
              <Upload size={14} aria-hidden="true" />
              <span className="hidden @[920px]:inline">Import</span>
            </ToolbarButton>
            <div className="hidden items-center gap-0.5 @[900px]:flex">
              <ToolbarButton
                onClick={() => handleExport('png')}
                disabled={isExporting || nodes.length === 0}
                title="Download Diagram as PNG"
              >
                {isExporting ? (
                  <Loader2 size={14} className="animate-spin" aria-hidden="true" />
                ) : (
                  <ImageIcon size={14} aria-hidden="true" />
                )}
                <span className="hidden @[1120px]:inline">PNG</span>
              </ToolbarButton>
              <ToolbarButton
                onClick={() => handleExport('pdf')}
                disabled={isExporting || nodes.length === 0}
                title="Download Diagram as PDF"
              >
                {isExporting ? (
                  <Loader2 size={14} className="animate-spin" aria-hidden="true" />
                ) : (
                  <FileText size={14} aria-hidden="true" />
                )}
                <span className="hidden @[1120px]:inline">PDF</span>
              </ToolbarButton>
              <ErdLegendPopover />
            </div>
          </div>

          {/* Overflow menu for secondary view & export controls when canvas width < 900px */}
          <div ref={moreMenuRef} className="relative @[900px]:hidden">
            <ToolbarButton
              onClick={() => setShowMoreMenu((v) => !v)}
              pressed={showMoreMenu}
              ariaLabel="More canvas tools"
              title="View, import, and export options"
            >
              <MoreHorizontal size={15} aria-hidden="true" />
            </ToolbarButton>
            {showMoreMenu && (
              <div
                role="menu"
                aria-label="More canvas tools"
                className="absolute left-0 top-9 z-30 w-52 rounded-lg border border-border bg-surface p-1.5 shadow-xl"
              >
                <div className="px-2 py-1 text-[0.62rem] font-semibold uppercase tracking-wider text-subtle">
                  View &amp; Routing
                </div>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setLayoutDirection(layoutDirection === 'LR' ? 'TB' : 'LR');
                    setShowMoreMenu(false);
                  }}
                  className="flex w-full items-center justify-between rounded-md px-2 py-1.5 text-left text-xs text-content hover:bg-surface-hover"
                >
                  <span className="flex items-center gap-2">
                    <ArrowLeftRight size={13} aria-hidden="true" />
                    Layout direction
                  </span>
                  <span className="font-mono text-[0.65rem] text-muted">{layoutDirection}</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setEdgeRoutingStyle(edgeRoutingStyle === 'orthogonal' ? 'curved' : 'orthogonal');
                    setShowMoreMenu(false);
                  }}
                  className="flex w-full items-center justify-between rounded-md px-2 py-1.5 text-left text-xs text-content hover:bg-surface-hover"
                >
                  <span className="flex items-center gap-2">
                    <Spline size={13} aria-hidden="true" />
                    Edge routing
                  </span>
                  <span className="font-mono text-[0.65rem] capitalize text-muted">{edgeRoutingStyle}</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    toggleCompactMode();
                    setShowMoreMenu(false);
                  }}
                  className="flex w-full items-center justify-between rounded-md px-2 py-1.5 text-left text-xs text-content hover:bg-surface-hover"
                >
                  <span className="flex items-center gap-2">
                    <ListCollapse size={13} aria-hidden="true" />
                    Compact cards
                  </span>
                  <span className="font-mono text-[0.65rem] text-muted">{compactMode ? 'ON' : 'OFF'}</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setShowMiniMap((prev) => !prev);
                    setShowMoreMenu(false);
                  }}
                  className="flex w-full items-center justify-between rounded-md px-2 py-1.5 text-left text-xs text-content hover:bg-surface-hover"
                >
                  <span className="flex items-center gap-2">
                    <MapIcon size={13} aria-hidden="true" />
                    Minimap
                  </span>
                  <span className="font-mono text-[0.65rem] text-muted">{showMiniMap ? 'ON' : 'OFF'}</span>
                </button>
                <div role="separator" className="my-1 border-t border-border" />
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    onOpenImport();
                    setShowMoreMenu(false);
                  }}
                  className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs text-content hover:bg-surface-hover"
                >
                  <Upload size={13} aria-hidden="true" />
                  Import SQL / JSON
                </button>
                <button
                  type="button"
                  role="menuitem"
                  disabled={isExporting || nodes.length === 0}
                  onClick={() => {
                    handleExport('png');
                    setShowMoreMenu(false);
                  }}
                  className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs text-content hover:bg-surface-hover disabled:opacity-45"
                >
                  <ImageIcon size={13} aria-hidden="true" />
                  Export PNG
                </button>
                <button
                  type="button"
                  role="menuitem"
                  disabled={isExporting || nodes.length === 0}
                  onClick={() => {
                    handleExport('pdf');
                    setShowMoreMenu(false);
                  }}
                  className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs text-content hover:bg-surface-hover disabled:opacity-45"
                >
                  <FileText size={13} aria-hidden="true" />
                  Export PDF
                </button>
              </div>
            )}
          </div>
        </div>

        {/* Right-aligned Status, Preview, & Docked Inspector Toggle */}
        <div
          role="group"
          aria-label="Validation and workspace panels"
          className="flex shrink-0 flex-nowrap items-center gap-1"
        >
          <ValidationErrors
            errors={validationErrors}
            entityCount={nodes.length}
            onErrorClick={handleValidationErrorClick}
          />

          <ToolbarButton
            onClick={onToggleCodePreview}
            pressed={isCodePreviewOpen}
            title={isCodePreviewOpen ? 'Hide Code Preview' : 'Show Code Preview'}
          >
            <Code size={14} aria-hidden="true" />
            <span>{isCodePreviewOpen ? 'Hide' : 'Show'} Preview</span>
          </ToolbarButton>

          <ToolbarButton
            onClick={toggleDetailsInspector}
            pressed={inspectorOpen && inspectorTab === 'details'}
            title={inspectorOpen ? 'Toggle Schema Details panel' : 'Open Details Panel'}
          >
            <PanelRight size={14} aria-hidden="true" />
            <span>Details</span>
          </ToolbarButton>
        </div>
      </div>

      {/* React Flow Interactive Canvas */}
      <div className="relative min-h-0 flex-1">
        <ReactFlow
          nodes={nodes}
          edges={edges}
          onNodesChange={onNodesChange}
          onEdgesChange={onEdgesChange}
          onConnect={onConnect}
          nodeTypes={nodeTypes}
          edgeTypes={edgeTypes}
          connectionMode={ConnectionMode.Loose}
          minZoom={0.15}
          maxZoom={2}
          defaultEdgeOptions={{
            type: 'relationship',
            animated: false,
            style: { strokeWidth: 2 },
          }}
          onNodeClick={(_, node) => setSelectedNodeId(node.id, true)}
          onEdgeClick={handleEdgeClick}
          onPaneClick={handlePaneClick}
          onNodeDragStart={() => takeSnapshot()}
          onNodeDrag={handleNodeDrag}
          onNodeDragStop={handleNodeDrag}
          fitView
          fitViewOptions={{ padding: 0.16, minZoom: 0.15, maxZoom: 1.05 }}
          elevateEdgesOnSelect={true}
          connectionLineStyle={{ stroke: 'var(--c-accent)', strokeWidth: 2 }}
        >
          <ErdMarkerDefs />
          <Background variant={BackgroundVariant.Dots} gap={20} size={1} color="var(--dot-grid)" />
          <Controls
            showInteractive={false}
            fitViewOptions={{ padding: 0.18, minZoom: 0.15, maxZoom: 1.05 }}
          />
          {showMiniMap && nodes.length > 0 && (
            <MiniMap
              pannable
              zoomable
              maskColor="color-mix(in srgb, var(--c-canvas) 65%, transparent)"
              style={{ background: 'var(--c-surface)', width: 148, height: 98 }}
              nodeColor="var(--c-border-strong)"
              nodeStrokeColor="var(--c-accent)"
              nodeStrokeWidth={2}
            />
          )}

          {nodes.length === 0 && (
            <div className="pointer-events-none absolute left-1/2 top-1/2 z-[5] w-full max-w-xl -translate-x-1/2 -translate-y-1/2 text-center">
              <div className="pointer-events-auto mx-auto w-fit px-5">
                <svg viewBox="0 0 340 138" aria-hidden="true" className="mx-auto mb-6 w-80 max-w-full text-accent [@media(max-height:560px)]:hidden">
                  <path d="M76 49H99Q109 49 109 59V73Q109 83 119 83H134M206 49H221Q231 49 231 59V78Q231 88 241 88H264" fill="none" stroke="currentColor" strokeWidth="1.6"/>
                  {[[8,14],[256,54],[132,30]].map(([x,y],i) => (
                    <g key={x} transform={`translate(${x} ${y})`} stroke={i === 2 ? 'currentColor' : 'var(--c-border-strong)'}>
                      <rect width="76" height="76" rx="9" fill="var(--c-surface)" strokeWidth="1.5"/>
                      <path d="M1 23V9Q1 1 9 1H67Q75 1 75 9V23Z" stroke="none" fill={i === 2 ? 'currentColor' : 'var(--c-surface-3)'} />
                      <path d="M12 12h7m6 0h23" stroke={i === 2 ? 'var(--c-primary-fg)' : 'var(--c-muted)'} strokeWidth="4" strokeLinecap="round"/>
                      {[35,49,63].map((cy,j) => (
                        <g key={cy} stroke="none" fill="var(--c-border-strong)">
                          <rect x="10" y={cy-3} width="6" height="6" rx="2" fill={j===0 ? 'currentColor' : undefined}/>
                          <rect x="22" y={cy-2} width={[31,42,23][j]} height="4" rx="2"/>
                        </g>
                      ))}
                    </g>
                  ))}
                  {[[84,49],[132,83],[208,49],[256,88]].map(([cx,cy]) => (
                    <circle key={cx} cx={cx} cy={cy} r="3.5" fill="var(--c-surface)" stroke="currentColor" strokeWidth="2"/>
                  ))}
                </svg>
                <h3 className="mb-2.5 text-2xl font-semibold tracking-tight text-content sm:text-[28px]">
                  Design your schema
                </h3>
                <p className="mx-auto mb-6 max-w-sm text-sm leading-6 text-muted">
                  Add your first entity, start from a template, or import an existing SQL schema.
                </p>
                <div className="flex flex-wrap items-center justify-center gap-2.5">
                  <button
                    type="button"
                    className="btn btn-accent shadow-sm"
                    onClick={() => addEntity()}
                  >
                    <Plus size={15} aria-hidden="true" />
                    <span>Add Entity</span>
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary"
                    onClick={onOpenTemplates}
                  >
                    <LayoutTemplate size={15} aria-hidden="true" />
                    <span>Browse Templates</span>
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary"
                    onClick={onOpenImport}
                  >
                    <Upload size={14} aria-hidden="true" />
                    <span>Import SQL</span>
                  </button>
                </div>
              </div>
            </div>
          )}
        </ReactFlow>
      </div>
    </div>
  );
};
