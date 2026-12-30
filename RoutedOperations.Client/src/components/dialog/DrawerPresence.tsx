import { createContext, Fragment, useCallback, useMemo, useState, type ReactNode } from 'react';

export interface DrawerPresenceState {
  open: boolean;
  /** The shell calls this once its slide-out has finished. */
  onExited: () => void;
}

/** Null when the shell's host keeps it mounted and drives `opened` itself. */
export const DrawerPresenceContext = createContext<DrawerPresenceState | null>(null);

interface Held<T> {
  value: T | null;
  open: boolean;
  /** One per opening, so a panel's own state starts fresh each time. */
  seq: number;
}

/**
 * For a panel that only exists while something is picked. Rendering it with
 * `{picked && <Panel />}` skips both slides: Mantine does not animate a drawer
 * that mounts already open, and unmounting cuts the closing one off. This keeps
 * the panel on its last value until the slide-out ends; `DrawerShell` reads
 * the context, so the panel itself needs nothing.
 */
export function DrawerPresence<T>({ value, children }: { value: T | null; children: (value: T) => ReactNode }) {
  const [held, setHeld] = useState<Held<T>>({ value: null, open: false, seq: 0 });
  // Adjusted while rendering, so no frame shows the previous value.
  if (value !== null && (!held.open || held.value !== value)) {
    setHeld({ value, open: true, seq: held.open ? held.seq : held.seq + 1 });
  } else if (value === null && held.open) {
    setHeld({ ...held, open: false });
  }

  const onExited = useCallback(() => {
    setHeld((h) => (h.open ? h : { ...h, value: null }));
  }, []);
  const state = useMemo(() => ({ open: held.open, onExited }), [held.open, onExited]);

  if (held.value === null) return null;
  return (
    <DrawerPresenceContext.Provider value={state}>
      <Fragment key={held.seq}>{children(held.value)}</Fragment>
    </DrawerPresenceContext.Provider>
  );
}
