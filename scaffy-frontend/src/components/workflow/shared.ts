import { useMemo } from 'react';
import {
  ArrowRightLeft,
  Braces,
  Calculator,
  Clock,
  CornerDownLeft,
  Database,
  FilePlus,
  GitBranch,
  GitCommit,
  Globe,
  Mail,
  OctagonX,
  Pencil,
  PhoneCall,
  Play,
  Repeat,
  Save,
  Search,
  ShieldAlert,
  Sigma,
  Terminal,
  Trash2,
  Webhook,
  type LucideIcon,
} from 'lucide-react';
import { create } from 'zustand';
import { useDiagramStore } from '../../store/useDiagramStore';
import type { ErdEntity } from '../../workflow/graph';
import { erdEntitiesFromGraph } from '../../workflow/codegen/download';
import type { NodeKind } from '../../workflow/model';
import type { AddStepTarget } from '../../store/useWorkflowStore';

export const ICONS: Record<string, LucideIcon> = {
  ArrowRightLeft,
  Play,
  Clock,
  CornerDownLeft,
  Database,
  Webhook,
  Search,
  Save,
  ShieldAlert,
  FilePlus,
  Pencil,
  PhoneCall,
  Trash2,
  GitBranch,
  GitCommit,
  Braces,
  Calculator,
  Sigma,
  Repeat,
  OctagonX,
  Globe,
  Mail,
  Terminal,
};

/** ERD entities (including relationships, soft-delete, and constraints) in the shape workflows need. */
export function useErdEntities(): ErdEntity[] {
  const nodes = useDiagramStore((s) => s.nodes);
  const edges = useDiagramStore((s) => s.edges);
  return useMemo(() => erdEntitiesFromGraph(nodes, edges), [nodes, edges]);
}

/** Where the right-hand panel is and what it shows. */
export type PanelTab = 'step' | 'test' | 'code' | 'stateMachines' | 'backgroundJob';

export interface PickerAnchor {
  x: number;
  y: number;
  anchorTop: number;
  anchorBottom: number;
  target: AddStepTarget;
}

export interface PendingNewWorkflow {
  entity?: string;
  serviceId?: string;
  mode?: 'operation' | 'service';
  trigger?: NodeKind;
}

interface UiState {
  panel: PanelTab | null;
  setPanel: (p: PanelTab | null) => void;
  picker: PickerAnchor | null;
  openPicker: (el: HTMLElement, target: AddStepTarget) => void;
  closePicker: () => void;
  /** Cross-tab navigation requests (ERD <-> Services). */
  requestedTab: 'erd' | 'workflow' | null;
  pendingNewWorkflow: PendingNewWorkflow | null;
  pendingEntityFocus: string | null;
  openNewWorkflowForEntity: (entityName: string) => void;
  openNewOperationForService: (serviceId: string, entityName?: string) => void;
  openNewStandaloneService: () => void;
  jumpToErdEntity: (entityName: string) => void;
  requestWorkflowTab: () => void;
  consumeRequestedTab: () => void;
  consumePendingNewWorkflow: () => void;
  consumePendingEntityFocus: () => void;
}

export const useWorkflowUi = create<UiState>((set) => ({
  panel: null,
  setPanel: (panel) => set({ panel }),
  picker: null,
  openPicker: (el, target) => {
    const r = el.getBoundingClientRect();
    set({
      picker: {
        x: r.left + r.width / 2,
        y: r.bottom + 6,
        anchorTop: r.top,
        anchorBottom: r.bottom,
        target,
      },
    });
  },
  closePicker: () => set({ picker: null }),
  requestedTab: null,
  pendingNewWorkflow: null,
  pendingEntityFocus: null,
  openNewWorkflowForEntity: (entityName) =>
    set({
      requestedTab: 'workflow',
      pendingNewWorkflow: { entity: entityName, mode: 'operation' },
    }),
  openNewOperationForService: (serviceId, entityName) =>
    set({
      requestedTab: 'workflow',
      pendingNewWorkflow: { serviceId, entity: entityName, mode: 'operation' },
    }),
  openNewStandaloneService: () =>
    set({
      requestedTab: 'workflow',
      pendingNewWorkflow: { mode: 'service' },
    }),
  jumpToErdEntity: (entityName) =>
    set({
      requestedTab: 'erd',
      pendingEntityFocus: entityName,
    }),
  requestWorkflowTab: () => set({ requestedTab: 'workflow' }),
  consumeRequestedTab: () => set({ requestedTab: null }),
  consumePendingNewWorkflow: () => set({ pendingNewWorkflow: null }),
  consumePendingEntityFocus: () => set({ pendingEntityFocus: null }),
}));
