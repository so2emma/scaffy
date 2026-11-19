import React, { useEffect, useId, useRef, useState } from 'react';
import { BookOpen } from 'lucide-react';
import { useDiagramStore } from '../store/useDiagramStore';
import { EDGE_LABELS, RelationshipType, getRelationshipColor } from './RelationshipEdge';

/**
 * Compact on-demand Crow's Foot & ERD notation legend popover for the toolbar.
 */
export const ErdLegendPopover: React.FC = () => {
  const popoverId = useId();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const theme = useDiagramStore((state) => state.theme);
  const [isOpen, setIsOpen] = useState(false);
  const [supportsNativePopover] = useState(() =>
    typeof window !== 'undefined' && typeof HTMLElement !== 'undefined'
      ? Object.hasOwn(HTMLElement.prototype, 'popover')
      : true,
  );

  useEffect(() => {
    const popoverEl = popoverRef.current;
    if (!popoverEl || !supportsNativePopover) return;

    const handleToggle = (event: Event) => {
      const toggleEvent = event as ToggleEvent;
      const open = toggleEvent.newState === 'open';
      setIsOpen(open);

      if (open && !CSS.supports('position-area', 'block-end') && triggerRef.current) {
        const triggerRect = triggerRef.current.getBoundingClientRect();
        const popRect = popoverEl.getBoundingClientRect();
        const margin = 8;
        const fitsBelow = triggerRect.bottom + popRect.height + margin <= window.innerHeight;
        const top = fitsBelow
          ? triggerRect.bottom + 6
          : Math.max(margin, triggerRect.top - popRect.height - 6);
        const left = Math.max(
          margin,
          Math.min(triggerRect.right - popRect.width, window.innerWidth - popRect.width - margin),
        );
        popoverEl.style.top = `${top}px`;
        popoverEl.style.left = `${left}px`;
      }
    };

    popoverEl.addEventListener('toggle', handleToggle);
    return () => popoverEl.removeEventListener('toggle', handleToggle);
  }, [supportsNativePopover]);

  const strokeColor = theme === 'dark' ? '#cccccc' : '#333333';
  const canvasFill = theme === 'dark' ? '#252526' : '#ffffff';

  const cardinalityRows: Array<{ type: RelationshipType; label: string }> = [
    { type: 'ONE_TO_ONE', label: 'One to One' },
    { type: 'ONE_TO_MANY', label: 'One to Many' },
    { type: 'MANY_TO_ONE', label: 'Many to One' },
    { type: 'MANY_TO_MANY', label: 'Many to Many' },
  ];

  return (
    <div className="relative shrink-0">
      <button
        ref={triggerRef}
        type="button"
        aria-expanded={isOpen}
        aria-controls={popoverId}
        aria-label="ERD notation legend"
        title="ERD Crow's Foot notation legend"
        {...(supportsNativePopover
          ? ({ popoverTarget: popoverId } as Record<string, string>)
          : { onClick: () => setIsOpen((prev) => !prev) })}
        className={`flex min-h-[28px] min-w-[28px] items-center justify-center gap-1 rounded-md px-2 py-1 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${
          isOpen
            ? 'bg-accent/15 text-accent'
            : 'text-muted hover:bg-surface-hover hover:text-content'
        }`}
      >
        <BookOpen size={14} aria-hidden="true" />
        <span className="hidden @[1220px]:inline">Legend</span>
      </button>

      <div
        ref={popoverRef}
        id={popoverId}
        {...(supportsNativePopover
          ? ({ popover: 'auto' } as Record<string, string>)
          : { hidden: !isOpen })}
        className={`anchored-popover w-72 rounded-lg border border-border bg-surface p-3.5 text-xs text-content shadow-xl ${
          !supportsNativePopover ? 'absolute right-0 top-full z-40 mt-1.5' : ''
        }`}
      >
        <div className="mb-2.5 text-[11px] font-semibold uppercase tracking-wider text-muted">
          Crow&apos;s Foot Notation
        </div>

        <div className="flex flex-col gap-2">
          {[
            {
              label: 'Exactly one (mandatory)',
              svg: (
                <svg width="36" height="16" viewBox="0 0 36 16" aria-hidden="true">
                  <path d="M 2 8 L 34 8 M 22 3 L 22 13 M 28 3 L 28 13" fill="none" stroke={strokeColor} strokeWidth="1.7" strokeLinecap="round" />
                </svg>
              ),
            },
            {
              label: 'Zero or one (optional)',
              svg: (
                <svg width="36" height="16" viewBox="0 0 36 16" aria-hidden="true">
                  <path d="M 2 8 L 34 8 M 27 3 L 27 13" fill="none" stroke={strokeColor} strokeWidth="1.7" strokeLinecap="round" />
                  <circle cx="17" cy="8" r="3.2" fill={canvasFill} stroke={strokeColor} strokeWidth="1.7" />
                </svg>
              ),
            },
            {
              label: 'One or many (mandatory)',
              svg: (
                <svg width="36" height="16" viewBox="0 0 36 16" aria-hidden="true">
                  <path d="M 2 8 L 34 8 M 18 3 L 18 13 M 22 8 L 34 2.5 M 22 8 L 34 13.5" fill="none" stroke={strokeColor} strokeWidth="1.7" strokeLinecap="round" />
                </svg>
              ),
            },
            {
              label: 'Zero or many (optional)',
              svg: (
                <svg width="36" height="16" viewBox="0 0 36 16" aria-hidden="true">
                  <path d="M 2 8 L 34 8 M 22 8 L 34 2.5 M 22 8 L 34 13.5" fill="none" stroke={strokeColor} strokeWidth="1.7" strokeLinecap="round" />
                  <circle cx="15" cy="8" r="3" fill={canvasFill} stroke={strokeColor} strokeWidth="1.7" />
                </svg>
              ),
            },
          ].map((row) => (
            <div key={row.label} className="flex items-center justify-between gap-2">
              <span className="text-muted">{row.label}</span>
              <span className="shrink-0">{row.svg}</span>
            </div>
          ))}
        </div>

        <div className="my-3 h-px bg-border" />

        <div className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-muted">
          Cardinality &amp; Line Style
        </div>

        <div className="grid grid-cols-2 gap-1.5">
          {cardinalityRows.map(({ type, label }) => {
            const color = getRelationshipColor(type, theme);
            return (
              <div key={type} className="flex items-center gap-1.5">
                <span
                  style={{ color, borderColor: color }}
                  className="rounded border px-1.5 py-0.5 font-mono text-[10px] font-semibold"
                >
                  {EDGE_LABELS[type]}
                </span>
                <span className="truncate text-[11px] text-muted">{label}</span>
              </div>
            );
          })}
        </div>

        <div className="mt-2.5 flex items-center justify-between border-t border-border pt-2 text-[11px] text-muted">
          <span>Solid: mandatory both ends</span>
          <span>Dashed: nullable</span>
        </div>
      </div>
    </div>
  );
};
