import { useCallback, useEffect, useMemo, useRef } from 'react';
import { useBlocker, type Location } from 'react-router';
import { useConfirm } from '../../context/ConfirmContext';

/**
 * One discard guard for every way out of a panel: Esc, the X, a backdrop
 * click (the scrim also covers the side menu), the panel's own Cancel and the
 * browser Back button. A dirty panel asks "Discard unsaved changes?" once; a
 * clean one closes without asking. While a save runs nothing closes it; a
 * successful save closes it by calling `onClose` directly, so it never asks.
 *
 * Open panels sit on one stack, so with two panels open only the top one
 * reacts and asks. Back is handled by `<DiscardGuardHost />`, which needs the
 * data router (index.tsx); without it (MemoryRouter tests) everything except
 * Back still works.
 */

interface GuardEntry {
  id: number;
  dirty: () => boolean;
  saving: () => boolean;
  /** Same-page URL changes only count as leaving when this says so. */
  closesOnNavigate?: (from: Location, to: Location) => boolean;
  /** Resolves true when the operator chose to discard (or nothing was dirty). */
  ask: () => Promise<boolean>;
  close: () => void;
}

const stack: GuardEntry[] = [];
let nextId = 1;

/** The panel the operator is looking at, or undefined when none is open. */
export function topGuard(): GuardEntry | undefined {
  return stack[stack.length - 1];
}

export function isTopGuard(id: number): boolean {
  return topGuard()?.id === id;
}

function leaves(entry: GuardEntry, from: Location, to: Location): boolean {
  if (from.pathname !== to.pathname) return true;
  return entry.closesOnNavigate?.(from, to) ?? false;
}

export const DISCARD_QUESTION = {
  title: 'Discard unsaved changes?',
  message: 'Your changes in this panel have not been saved. Discard them and close it?',
  confirmLabel: 'Discard changes',
  cancelLabel: 'Keep editing',
  danger: true,
} as const;

export interface DiscardGuardOptions {
  opened: boolean;
  dirty: boolean;
  saving?: boolean;
  onClose: () => void;
  closesOnNavigate?: (from: Location, to: Location) => boolean;
}

export interface DiscardGuard {
  /** Registry id; the shell uses it to check it is the top panel. */
  id: number;
  /** Every way out (Esc, X, backdrop, Cancel) goes through here. */
  requestClose: () => void;
}

export function useDiscardGuard({ opened, dirty, saving = false, onClose, closesOnNavigate }: DiscardGuardOptions): DiscardGuard {
  const confirm = useConfirm();
  const idRef = useRef(0);
  if (idRef.current === 0) idRef.current = nextId++;
  const id = idRef.current;

  // Refs so the stack entry and the router blocker always read today's values.
  const latest = useRef({ dirty, saving, onClose, closesOnNavigate, confirm });
  latest.current = { dirty, saving, onClose, closesOnNavigate, confirm };
  const pending = useRef<Promise<boolean> | null>(null);

  const ask = useCallback((): Promise<boolean> => {
    if (!latest.current.dirty) return Promise.resolve(true);
    // A second way out while the question is up reuses it: ask once.
    if (!pending.current) {
      pending.current = latest.current.confirm(DISCARD_QUESTION).finally(() => { pending.current = null; });
    }
    return pending.current;
  }, []);

  const requestClose = useCallback(() => {
    if (latest.current.saving) return;
    void ask().then((discard) => {
      if (discard && !latest.current.saving) latest.current.onClose();
    });
  }, [ask]);

  useEffect(() => {
    if (!opened) return;
    const entry: GuardEntry = {
      id,
      dirty: () => latest.current.dirty,
      saving: () => latest.current.saving,
      closesOnNavigate: (from, to) => latest.current.closesOnNavigate?.(from, to) ?? false,
      ask,
      close: () => latest.current.onClose(),
    };
    stack.push(entry);
    return () => {
      const i = stack.indexOf(entry);
      if (i >= 0) stack.splice(i, 1);
    };
  }, [opened, id, ask]);

  // Reload or closing the tab: the browser shows its own question.
  useEffect(() => {
    if (!opened || !dirty) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [opened, dirty]);

  return useMemo(() => ({ id, requestClose }), [id, requestClose]);
}

/**
 * Asks before the browser Back button (or any in-app navigation) leaves a
 * dirty panel. Mount once, inside the data router. Only the top panel is
 * asked about; a save in progress holds the page without asking.
 */
export function DiscardGuardHost() {
  const blocker = useBlocker(({ currentLocation, nextLocation }) => {
    const top = topGuard();
    if (!top || !leaves(top, currentLocation, nextLocation)) return false;
    return top.saving() || top.dirty();
  });

  useEffect(() => {
    if (blocker.state !== 'blocked') return;
    const top = topGuard();
    if (!top || top.saving()) {
      blocker.reset();
      return;
    }
    let live = true;
    void top.ask().then((discard) => {
      if (!live) return;
      if (discard) {
        top.close();
        blocker.proceed();
      } else {
        blocker.reset();
      }
    });
    return () => { live = false; };
  }, [blocker]);

  return null;
}
