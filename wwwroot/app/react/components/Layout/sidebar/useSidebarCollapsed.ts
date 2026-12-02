import { useCallback, useState } from 'react';

const STORAGE_KEY = 'dd-sidebar-collapsed';

function readStored(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.localStorage.getItem(STORAGE_KEY) === '1';
  } catch {
    /* localStorage unavailable — default to expanded */
  }
  return false;
}

function persist(collapsed: boolean): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, collapsed ? '1' : '0');
  } catch {
    /* ignore */
  }
}

/** Persisted full/rail state for the desktop sidebar (IntegrationManager / DFRNT CRM / configurator). */
export function useSidebarCollapsed() {
  const [collapsed, setCollapsedState] = useState<boolean>(readStored);

  const setCollapsed = useCallback((next: boolean) => {
    setCollapsedState(next);
    persist(next);
  }, []);

  const toggle = useCallback(() => {
    setCollapsedState((prev) => {
      const next = !prev;
      persist(next);
      return next;
    });
  }, []);

  return { collapsed, toggle, setCollapsed };
}
