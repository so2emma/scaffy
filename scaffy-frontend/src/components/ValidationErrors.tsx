import React, { useEffect, useId, useRef, useState } from 'react';
import { AlertCircle, CheckCircle2, ChevronDown } from 'lucide-react';
import { ValidationError } from '../store/useDiagramStore';

export type { ValidationError };

interface ValidationErrorsProps {
  errors: ValidationError[];
  entityCount: number;
  onErrorClick?: (targetName: string) => void;
}

/**
 * Compact toolbar validation status pill + viewport-aware anchored popover.
 * Replaces the legacy bottom-left floating overlay so it never obstructs the
 * Sidebar, React Flow Controls, or CodePreviewDrawer.
 */
export const ValidationErrors: React.FC<ValidationErrorsProps> = ({
  errors,
  entityCount,
  onErrorClick,
}) => {
  const popoverId = useId();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const [isOpen, setIsOpen] = useState(false);
  const [supportsNativePopover] = useState(() =>
    typeof window !== 'undefined' && typeof HTMLElement !== 'undefined'
      ? Object.hasOwn(HTMLElement.prototype, 'popover')
      : true,
  );

  // Sync aria-expanded and apply viewport-clamped JS positioning fallback when CSS Anchor Positioning is unavailable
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
  }, [supportsNativePopover, errors.length]);

  if (entityCount === 0 && errors.length === 0) return null;

  if (errors.length === 0) {
    return (
      <div
        data-testid="validation-status-pill"
        className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md border border-success/30 bg-success/10 px-2 text-xs font-medium text-success"
        title="Schema passed validation with zero errors"
      >
        <CheckCircle2 size={13} aria-hidden="true" />
        <span className="hidden @[900px]:inline">Valid</span>
      </div>
    );
  }

  const closePopover = () => {
    if (supportsNativePopover) {
      popoverRef.current?.hidePopover();
    } else {
      setIsOpen(false);
    }
  };

  return (
    <div className="relative shrink-0">
      <button
        ref={triggerRef}
        type="button"
        data-testid="validation-status-pill"
        aria-expanded={isOpen}
        aria-controls={popoverId}
        {...(supportsNativePopover
          ? ({ popoverTarget: popoverId } as Record<string, string>)
          : { onClick: () => setIsOpen((prev) => !prev) })}
        title={`${errors.length} schema validation issue${errors.length === 1 ? '' : 's'} — click to view`}
        className="inline-flex h-7 items-center gap-1.5 rounded-md border border-danger/40 bg-danger/10 px-2 text-xs font-semibold text-danger transition-colors hover:bg-danger/15 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-danger"
      >
        <AlertCircle size={13} aria-hidden="true" />
        <span>
          {errors.length} {errors.length === 1 ? 'Issue' : 'Issues'}
        </span>
        <ChevronDown
          size={12}
          className={`transition-transform duration-150 ${isOpen ? 'rotate-180' : ''}`}
          aria-hidden="true"
        />
      </button>

      <div
        ref={popoverRef}
        id={popoverId}
        data-testid="validation-popover"
        {...(supportsNativePopover
          ? ({ popover: 'auto' } as Record<string, string>)
          : { hidden: !isOpen })}
        className={`anchored-popover w-[min(22rem,calc(100vw-2rem))] rounded-lg border border-border bg-surface p-0 text-content shadow-xl ${
          !supportsNativePopover ? 'absolute right-0 top-full z-40 mt-1.5' : ''
        }`}
      >
        <div className="flex items-center justify-between border-b border-border bg-surface-2 px-3.5 py-2.5">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-danger">
            <AlertCircle size={14} aria-hidden="true" />
            <span>Validation Issues ({errors.length})</span>
          </div>
          <span className="text-[11px] text-muted">Click to focus</span>
        </div>

        <ul className="scroll-thin max-h-64 divide-y divide-border overflow-y-auto p-1.5">
          {errors.map((error, idx) => (
            <li key={`${error.target}-${error.property ?? idx}-${idx}`}>
              <button
                type="button"
                onClick={() => {
                  closePopover();
                  onErrorClick?.(error.target);
                }}
                className="flex w-full flex-col gap-0.5 rounded-md px-2.5 py-2 text-left text-xs transition-colors hover:bg-surface-hover focus-visible:outline-2 focus-visible:outline-accent"
              >
                <div className="flex items-center gap-1.5">
                  <span className="rounded bg-danger/10 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-danger">
                    {error.type}
                  </span>
                  <span className="truncate font-semibold text-content">
                    {error.target}
                    {error.property ? (
                      <span className="font-mono font-normal text-muted">.{error.property}</span>
                    ) : null}
                  </span>
                </div>
                <span className="text-muted">{error.message}</span>
              </button>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
};
