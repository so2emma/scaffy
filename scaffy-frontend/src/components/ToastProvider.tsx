'use client';

import React, { useEffect, useCallback, useRef, useState } from 'react';
import { useToastStore, Toast } from '../hooks/useToast';
import { CheckCircle, AlertTriangle, Info, X, AlertCircle } from 'lucide-react';

const iconMap = {
  success: CheckCircle,
  error: AlertCircle,
  warning: AlertTriangle,
  info: Info,
};

const accentMap: Record<Toast['type'], string> = {
  success: 'border-l-primary text-primary',
  error: 'border-l-danger text-danger',
  warning: 'border-l-amber-500 text-amber-500',
  info: 'border-l-sky-500 text-sky-500',
};

function ToastItem({ toast }: { toast: Toast }) {
  const removeToast = useToastStore((state) => state.removeToast);
  const [paused, setPaused] = useState(false);

  const handleDismiss = useCallback(() => {
    removeToast(toast.id);
  }, [toast.id, removeToast]);

  // Pause auto-dismiss while pointer hovers or keyboard focus is inside the toast
  useEffect(() => {
    if (paused) return;
    const timer = setTimeout(handleDismiss, toast.duration);
    return () => clearTimeout(timer);
  }, [toast.duration, handleDismiss, paused]);

  const Icon = iconMap[toast.type];
  const isUrgent = toast.type === 'error' || toast.type === 'warning';

  return (
    <div
      data-testid="toast-item"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
          setPaused(false);
        }
      }}
      className={`animate-toast-in pointer-events-auto flex items-start gap-2.5 rounded-xl border border-l-[3px] border-border bg-surface p-3 shadow-lg ${accentMap[toast.type]}`}
      role={isUrgent ? 'alert' : 'status'}
    >
      <div className="mt-px flex shrink-0 items-center justify-center">
        <Icon size={18} aria-hidden="true" />
      </div>
      <span className="flex-1 break-words text-sm leading-snug text-content">{toast.message}</span>
      <button
        type="button"
        className="-mt-px flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-subtle transition-colors hover:bg-surface-2 hover:text-content focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
        onClick={handleDismiss}
        aria-label="Close notification"
      >
        <X size={14} aria-hidden="true" />
      </button>
    </div>
  );
}

export const ToastProvider: React.FC = () => {
  const toasts = useToastStore((state) => state.toasts);
  const announcedRef = useRef<Set<string>>(new Set());
  const liveRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const newest = toasts[toasts.length - 1];
    if (!newest || announcedRef.current.has(newest.id)) return;
    announcedRef.current.add(newest.id);

    const doc = document as Document & { ariaNotify?: (text: string) => void };
    if (typeof doc.ariaNotify === 'function') {
      doc.ariaNotify(newest.message);
    } else if (liveRef.current) {
      liveRef.current.textContent = newest.message;
    }
  }, [toasts]);

  return (
    <>
      {/* Persistent off-screen live region fallback for browsers without document.ariaNotify() */}
      <div ref={liveRef} aria-live="polite" aria-atomic="true" className="visually-hidden" />
      <div
        role="region"
        aria-label="Notifications"
        data-testid="toast-region"
        className="pointer-events-none fixed bottom-4 right-4 z-[99999] flex w-[min(24rem,calc(100vw-2rem))] flex-col-reverse gap-2"
      >
        {toasts.map((toast) => (
          <ToastItem key={toast.id} toast={toast} />
        ))}
      </div>
    </>
  );
};
