import type { ReactNode } from 'react';
import { Button, Stack, Text } from '@mantine/core';
import { notifications } from '@mantine/notifications';

export interface ToastAction {
  label: string;
  onClick: () => void;
  /** When set, the toast stays up as a busy indicator with this text instead of closing on click. */
  busyLabel?: string;
}

export interface PersistentToastOptions {
  title?: string;
  icon?: ReactNode;
}

let idCounter = 0;

/**
 * Persistent toast on the app's existing Mantine <Notifications/> (see ToastProvider).
 * Stays until its action is used or the returned function is called.
 */
export function showPersistentToast(
  message: string,
  action: ToastAction,
  options: PersistentToastOptions = {},
): () => void {
  const id = `persistent-toast-${++idCounter}`;
  const run = () => {
    action.onClick();
    if (!action.busyLabel) {
      notifications.hide(id);
      return;
    }
    notifications.update({
      id,
      message: action.busyLabel,
      loading: true,
      autoClose: false,
      withCloseButton: false,
    });
  };
  notifications.show({
    id,
    title: options.title,
    icon: options.icon,
    autoClose: false,
    withCloseButton: true,
    withBorder: true,
    closeButtonProps: { 'aria-label': 'Close notification' },
    message: (
      <Stack gap="xs">
        <Text size="sm">{message}</Text>
        <Button size="xs" onClick={run}>{action.label}</Button>
      </Stack>
    ),
  });
  return () => notifications.hide(id);
}
