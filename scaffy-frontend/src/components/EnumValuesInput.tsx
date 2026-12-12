import React, { useState } from 'react';
import { Plus, X } from 'lucide-react';

interface EnumValuesInputProps {
  values?: string[];
  onChange: (values: string[]) => void;
  onCommit?: () => void;
  placeholder?: string;
  id?: string;
  ariaLabel?: string;
  className?: string;
  /** When true (e.g. inside the docked Entity Inspector), shows interactive tag chips alongside the comma-separated input */
  showChips?: boolean;
}

const parseEnumString = (raw: string): string[] => {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const part of raw.split(',')) {
    const cleaned = part.trim().toUpperCase().replace(/\s+/g, '_');
    if (cleaned && !seen.has(cleaned)) {
      seen.add(cleaned);
      result.push(cleaned);
    }
  }
  return result;
};

/**
 * Comma-friendly enum value input that preserves raw text while typing (never strips
 * trailing commas or spaces mid-keystroke) and normalizes cleanly on blur.
 */
export const EnumValuesInput: React.FC<EnumValuesInputProps> = ({
  values,
  onChange,
  onCommit,
  placeholder = 'PENDING, SHIPPED, DELIVERED',
  id,
  ariaLabel = 'Enum values',
  className = '',
  showChips = false,
}) => {
  const normalizedJoined = (values ?? []).join(', ');
  const [draft, setDraft] = useState(normalizedJoined);
  const [isFocused, setIsFocused] = useState(false);

  const displayedValue = isFocused ? draft : normalizedJoined;

  const handleFocus = () => {
    setDraft(normalizedJoined);
    setIsFocused(true);
  };

  const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const raw = e.target.value;
    setDraft(raw);
    onChange(parseEnumString(raw));
  };

  const handleBlur = () => {
    setIsFocused(false);
    const parsed = parseEnumString(draft);
    setDraft(parsed.join(', '));
    onChange(parsed);
    onCommit?.();
  };

  const handleRemoveChip = (chip: string) => {
    const next = (values ?? []).filter((v) => v !== chip);
    onChange(next);
    setDraft(next.join(', '));
    onCommit?.();
  };

  const handleQuickAdd = () => {
    const sourceText = isFocused ? draft : normalizedJoined;
    const parsed = parseEnumString(sourceText);
    if (parsed.length > 0) {
      onChange(parsed);
      setDraft(parsed.join(', '));
      onCommit?.();
    }
  };

  return (
    <div className="nodrag nopan flex flex-col gap-1.5">
      {showChips && (values?.length ?? 0) > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {values!.map((val) => (
            <span
              key={val}
              className="inline-flex items-center gap-1 rounded-md border border-border bg-surface px-2 py-0.5 font-mono text-[11px] font-medium text-content"
            >
              <span>{val}</span>
              <button
                type="button"
                onClick={() => handleRemoveChip(val)}
                aria-label={`Remove enum value ${val}`}
                className="rounded text-subtle transition-colors hover:text-danger focus-visible:outline-2 focus-visible:outline-accent"
              >
                <X size={11} aria-hidden="true" />
              </button>
            </span>
          ))}
        </div>
      )}
      <div className="flex items-center gap-1.5">
        <input
          id={id}
          type="text"
          aria-label={ariaLabel}
          autoCorrect="off"
          autoCapitalize="none"
          spellCheck={false}
          className={`nodrag nopan input !py-1.5 !text-xs font-mono ${className}`}
          value={displayedValue}
          onFocus={handleFocus}
          onChange={handleChange}
          onBlur={handleBlur}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
              e.preventDefault();
              handleQuickAdd();
            }
          }}
          placeholder={placeholder}
        />
        {showChips && (
          <button
            type="button"
            onClick={handleQuickAdd}
            title="Apply enum values"
            aria-label="Apply enum values"
            className="nodrag nopan flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-border bg-surface text-muted transition-colors hover:border-accent hover:text-accent"
          >
            <Plus size={13} aria-hidden="true" />
          </button>
        )}
      </div>
    </div>
  );
};

interface NumericConstraintInputProps {
  value: number | null | undefined;
  onChange: (value: number | null) => void;
  onCommit?: () => void;
  placeholder?: string;
  id?: string;
  ariaLabel: string;
  className?: string;
}

/**
 * Integer-only numeric input using type="text" + inputMode="numeric" so scientific-notation
 * characters ('e', 'E', '+', '-', '.') can never enter or get stuck in the field.
 */
export const NumericConstraintInput: React.FC<NumericConstraintInputProps> = ({
  value,
  onChange,
  onCommit,
  placeholder,
  id,
  ariaLabel,
  className = '',
}) => {
  const displayValue = value === null || value === undefined || Number.isNaN(value) ? '' : String(value);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const allowedNav = [
      'Backspace',
      'Delete',
      'Tab',
      'Escape',
      'Enter',
      'ArrowLeft',
      'ArrowRight',
      'ArrowUp',
      'ArrowDown',
      'Home',
      'End',
    ];
    if (allowedNav.includes(e.key)) return;
    if (!/^\d$/.test(e.key)) {
      e.preventDefault();
    }
  };

  const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const digits = e.target.value.replace(/\D/g, '');
    if (digits === '') {
      onChange(null);
      return;
    }
    const parsed = parseInt(digits, 10);
    onChange(Number.isFinite(parsed) ? parsed : null);
  };

  return (
    <input
      id={id}
      type="text"
      inputMode="numeric"
      pattern="[0-9]*"
      autoCorrect="off"
      autoCapitalize="none"
      spellCheck={false}
      aria-label={ariaLabel}
      className={`nodrag nopan input font-mono ${className}`}
      value={displayValue}
      onKeyDown={handleKeyDown}
      onChange={handleChange}
      onBlur={() => onCommit?.()}
      placeholder={placeholder}
    />
  );
};
