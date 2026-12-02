import { Notification, Stack } from '@mantine/core';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';

type Toast = { id: number; message: string; kind: 'info' | 'success' | 'warning' | 'error' };
type ToastKind = Toast['kind'];

interface ToastApi {
  show: (message: string, kind?: ToastKind) => void;
}

const KIND_COLOR: Record<ToastKind, string> = {
  info: 'grape',
  success: 'green',
  warning: 'orange',
  error: 'red',
};

const ToastContext = createContext<ToastApi>({ show: () => undefined });

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  // Track outstanding auto-dismiss timers so unmount can cancel them. Without
  // this, a toast fired seconds before unmount fires setToasts after the tree
  // is gone - harmless in prod, but crashes jsdom in tests as an unhandled
  // ReferenceError which CI treats as a job failure.
  const timers = useRef<Set<ReturnType<typeof setTimeout>>>(new Set());

  const show = useCallback((message: string, kind: ToastKind = 'info') => {
    const id = Date.now() + Math.random();
    setToasts((prev) => [...prev, { id, message, kind }]);
    const handle = setTimeout(() => {
      timers.current.delete(handle);
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 4000);
    timers.current.add(handle);
  }, []);

  useEffect(() => () => {
    timers.current.forEach(clearTimeout);
    timers.current.clear();
  }, []);

  // Memoize the context value. Without this, every ToastProvider re-render
  // (triggered by the `toasts` state change from setToasts) creates a fresh
  // `{ show }` object. Consumers that pass `toast` into useCallback / useEffect
  // dep arrays then see it as "changed" on every render, which produced an
  // infinite fetch loop on BulkImport.tsx before this fix.
  const value = useMemo(() => ({ show }), [show]);

  return (
    <ToastContext.Provider value={value}>
      {children}
      <Stack gap="xs" style={{ position: 'fixed', bottom: 16, right: 16, zIndex: 400 }}>
        {toasts.map((t) => (
          <Notification
            key={t.id}
            data-kind={t.kind}
            color={KIND_COLOR[t.kind]}
            withCloseButton={false}
            withBorder
          >
            {t.message}
          </Notification>
        ))}
      </Stack>
    </ToastContext.Provider>
  );
}

export function useToast() {
  return useContext(ToastContext);
}
