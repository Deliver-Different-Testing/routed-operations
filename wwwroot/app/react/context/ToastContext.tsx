import { Notifications, notifications } from '@mantine/notifications';
import { createContext, useCallback, useContext, useEffect, useMemo } from 'react';

type ToastKind = 'info' | 'success' | 'warning' | 'error';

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
  const show = useCallback((message: string, kind: ToastKind = 'info') => {
    notifications.show({
      message,
      color: KIND_COLOR[kind],
      autoClose: 4000,
      withCloseButton: false,
      withBorder: true,
      ...({ 'data-kind': kind } as object),
    });
  }, []);

  // Drop any toast still on screen when the provider unmounts so it cannot
  // leak into the next tree (the notifications store is module-global).
  useEffect(() => () => { notifications.clean(); }, []);

  // Memoize the context value. Without this, every ToastProvider re-render
  // creates a fresh `{ show }` object. Consumers that pass `toast` into
  // useCallback / useEffect dep arrays then see it as "changed" on every
  // render, which produced an infinite fetch loop on BulkImport.tsx.
  const value = useMemo(() => ({ show }), [show]);

  return (
    <ToastContext.Provider value={value}>
      {children}
      <Notifications position="bottom-right" zIndex={400} limit={5} />
    </ToastContext.Provider>
  );
}

export function useToast() {
  return useContext(ToastContext);
}
