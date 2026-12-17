import { useCallback, useState } from 'react';

const STORAGE_KEY = 'dd-schedule-chain-picture';

function readStored(): boolean {
  try {
    return window.localStorage.getItem(STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

/** Per-browser opt-in for the route picture above the schedule editor. Off until the user turns it on. */
export function useChainPictureSetting() {
  const [enabled, setEnabledState] = useState<boolean>(readStored);

  const setEnabled = useCallback((next: boolean) => {
    setEnabledState(next);
    try {
      window.localStorage.setItem(STORAGE_KEY, next ? '1' : '0');
    } catch {
      /* ignore: the choice still applies for this page view */
    }
  }, []);

  return [enabled, setEnabled] as const;
}
