import { useMemo } from 'react';
import {
  Braces,
  Calculator,
  Clock,
  Database,
  FilePlus,
  GitBranch,
  GitCommit,
  Globe,
  Mail,
  OctagonX,
  Pencil,
  Play,
  Repeat,
  Search,
  Sigma,
  Trash2,
  Webhook,
  type LucideIcon,
} from 'lucide-react';
import { create } from 'zustand';
import { useDiagramStore } from '../../store/useDiagramStore';
import type { ErdEntity } from '../../workflow/graph';
import type { AddStepTarget } from '../../store/useWorkflowStore';

export const ICONS: Record<string, LucideIcon> = {
  Play,
  Clock,
  Database,
  Webhook,
  Search,
  FilePlus,
  Pencil,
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
};

/** ERD entities in the shape the workflow engine needs. Re-computed only when the ERD changes. */
export function useErdEntities(): ErdEntity[] {
  const nodes = useDiagramStore((s) => s.nodes);
  return useMemo(
    () =>
      nodes.map((n) => ({
        name: n.data.name,
        attributes: n.data.attributes.map((a) => ({
          name: a.name,
          type: a.type,
          primaryKey: a.primaryKey,
          enumValues: a.enumValues,
        })),
      })),
    [nodes],
  );
}

/** Where the right-hand panel is and what it shows. */
export type PanelTab = 'step' | 'test' | 'code' | 'stateMachines' | 'backgroundJob';

interface UiState {
  panel: PanelTab | null;
  setPanel: (p: PanelTab | null) => void;
  picker: { x: number; y: number; target: AddStepTarget } | null;
  openPicker: (el: HTMLElement, target: AddStepTarget) => void;
  closePicker: () => void;
}

export const useWorkflowUi = create<UiState>((set) => ({
  panel: null,
  setPanel: (panel) => set({ panel }),
  picker: null,
  openPicker: (el, target) => {
    const r = el.getBoundingClientRect();
    set({ picker: { x: r.left + r.width / 2, y: r.bottom + 6, target } });
  },
  closePicker: () => set({ picker: null }),
}));
