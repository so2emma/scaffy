import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Search } from 'lucide-react';
import { CATEGORY_META, NODE_DEFS, isTrigger, type NodeCategory } from '../../workflow/nodeDefs';
import useWorkflowStore from '../../store/useWorkflowStore';
import { ICONS, useWorkflowUi } from './shared';

const W = 304;
const MAX_H = 420;
const VIEW_PAD = 12;

/** Searchable popover listing the step types. Opened from "+" buttons on nodes and edges. */
export const StepPicker: React.FC = () => {
  const picker = useWorkflowUi((s) => s.picker);
  // Remount per opening so search text and highlight start fresh.
  return picker ? <PickerBody key={`${picker.x}:${picker.y}:${JSON.stringify(picker.target)}`} /> : null;
};

const PickerBody: React.FC = () => {
  const picker = useWorkflowUi((s) => s.picker);
  const close = useWorkflowUi((s) => s.closePicker);
  const setPanel = useWorkflowUi((s) => s.setPanel);
  const addStep = useWorkflowStore((s) => s.addStep);
  const [q, setQ] = useState('');
  const [active, setActive] = useState(0);
  const ref = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const items = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return NODE_DEFS.filter((d) => !isTrigger(d.kind)).filter(
      (d) => !needle || d.label.toLowerCase().includes(needle) || d.description.toLowerCase().includes(needle),
    );
  }, [q]);

  // Register outside-click dismissal on the next frame so the opening pointer event can never close the picker.
  useEffect(() => {
    if (!picker) return;
    let attached = false;
    const onDown = (e: PointerEvent) => {
      const target = e.target;
      if (!(target instanceof Element)) return;
      if (ref.current?.contains(target) || target.closest('[data-picker-trigger]')) return;
      close();
    };
    const raf = window.requestAnimationFrame(() => {
      attached = true;
      window.addEventListener('pointerdown', onDown, true);
      inputRef.current?.focus({ preventScroll: true });
    });
    return () => {
      window.cancelAnimationFrame(raf);
      if (attached) window.removeEventListener('pointerdown', onDown, true);
    };
  }, [picker, close]);

  if (!picker) return null;

  const pick = (kind: (typeof items)[number]['kind']) => {
    const id = addStep(kind, picker.target);
    close();
    if (id) setPanel('step');
  };

  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const width = Math.min(W, Math.max(240, vw - VIEW_PAD * 2));
  const left = Math.min(Math.max(VIEW_PAD, picker.x - width / 2), Math.max(VIEW_PAD, vw - width - VIEW_PAD));

  const spaceBelow = vh - picker.anchorBottom - VIEW_PAD - 6;
  const spaceAbove = picker.anchorTop - VIEW_PAD - 6;
  const placeBelow = spaceBelow >= 260 || spaceBelow >= spaceAbove;
  const maxHeight = Math.max(180, Math.min(MAX_H, placeBelow ? spaceBelow : spaceAbove));
  const top = placeBelow
    ? Math.min(picker.anchorBottom + 6, Math.max(VIEW_PAD, vh - maxHeight - VIEW_PAD))
    : Math.max(VIEW_PAD, picker.anchorTop - maxHeight - 6);

  const groups = (Object.keys(CATEGORY_META) as NodeCategory[])
    .map((cat) => ({ cat, defs: items.filter((d) => d.category === cat) }))
    .filter((g) => g.defs.length);

  return createPortal(
    <div
      ref={ref}
      role="dialog"
      aria-label="Add a step"
      className="fixed z-[100] flex flex-col overflow-hidden rounded-lg border border-border bg-surface shadow-2xl"
      style={{ left, top, width, maxHeight }}
    >
      <div className="flex items-center gap-2 border-b border-border px-3 py-2">
        <Search size={14} className="shrink-0 text-subtle" aria-hidden="true" />
        <input
          ref={inputRef}
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setActive(0);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.stopPropagation();
              close();
            }
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              setActive((a) => Math.min(a + 1, Math.max(0, items.length - 1)));
            }
            if (e.key === 'ArrowUp') {
              e.preventDefault();
              setActive((a) => Math.max(a - 1, 0));
            }
            if (e.key === 'Enter' && items[active]) pick(items[active].kind);
          }}
          placeholder="Search steps…"
          aria-label="Search steps"
          className="w-full bg-transparent text-sm text-content outline-none placeholder:text-subtle"
        />
      </div>
      <div className="scroll-thin overflow-y-auto py-1" role="listbox">
        {groups.length === 0 && <div className="px-3 py-4 text-center text-xs text-muted">No matching steps</div>}
        {groups.map((g) => (
          <div key={g.cat}>
            <div className="px-3 pb-1 pt-2 text-[0.65rem] font-semibold uppercase tracking-wider text-subtle">
              {CATEGORY_META[g.cat].label}
            </div>
            {g.defs.map((d) => {
              const Icon = ICONS[d.icon];
              const idx = items.indexOf(d);
              return (
                <button
                  key={d.kind}
                  type="button"
                  role="option"
                  aria-selected={idx === active}
                  onMouseEnter={() => setActive(idx)}
                  onClick={() => pick(d.kind)}
                  className={`flex w-full items-start gap-2.5 px-3 py-1.5 text-left ${idx === active ? 'bg-surface-hover' : ''}`}
                >
                  <span
                    className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded"
                    style={{ background: `${CATEGORY_META[d.category].color}22`, color: CATEGORY_META[d.category].color }}
                  >
                    <Icon size={13} aria-hidden="true" />
                  </span>
                  <span className="min-w-0">
                    <span className="block text-sm text-content">{d.label}</span>
                    <span className="block truncate text-xs text-muted">{d.description}</span>
                  </span>
                </button>
              );
            })}
          </div>
        ))}
      </div>
    </div>,
    document.body,
  );
};
