import { useEffect, useEffectEvent, useState } from 'react';

interface PanelOptions {
  onOpen?: () => void;
  onClosed: () => void;
  duration?: number;
  tab?: string;
}

// Keep the contents mounted during exit, and cancel pending work on a quick reopen.
export function usePanelTransition(open: boolean, options: PanelOptions) {
  const [entered, setEntered] = useState(false);
  const { duration = 200, tab } = options;
  const onOpen = useEffectEvent(() => options.onOpen?.());
  const onClosed = useEffectEvent(options.onClosed);

  useEffect(() => {
    if (!open) return;
    const frame = requestAnimationFrame(() => onOpen());
    return () => cancelAnimationFrame(frame);
  }, [open, tab]);

  useEffect(() => {
    if (open) {
      const frame = requestAnimationFrame(() => setEntered(true));
      return () => cancelAnimationFrame(frame);
    }
    if (!entered) return;
    const timer = setTimeout(() => {
      setEntered(false);
      onClosed();
    }, duration);
    return () => clearTimeout(timer);
  }, [open, entered, duration]);

  return { visible: open || entered, animating: open && entered };
}
