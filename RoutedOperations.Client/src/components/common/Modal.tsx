import type { ReactNode } from 'react';
import { LoadingOverlay, Loader, Modal as MantineModal, Stack, Text } from '@mantine/core';
import { DialogShell } from '../dialog/DialogShell';
import { DialogHeader } from '../dialog/DialogHeader';
import { DialogFooter } from '../dialog/DialogFooter';

type ModalSize = 'sm' | 'md' | 'lg' | 'xl' | '2xl' | '3xl' | '4xl' | '5xl' | '6xl' | '7xl';

interface ModalProps {
  open: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
  footer?: ReactNode;
  /** Modal max-width. Defaults to 'lg'. */
  size?: ModalSize;
  /** When true, dims the modal body + shows a centered spinner. */
  loading?: boolean;
  /** Text shown under the spinner when loading is true. */
  loadingMessage?: string;
  /** When true, disables the built-in Escape-to-close handler.
   *  Only set this for modals where an accidental Esc must not
   *  discard operator input (e.g. a long booking wizard mid-flow). */
  disableEscapeClose?: boolean;
}

// Same max-widths the Tailwind max-w-* scale gave, in px.
const SIZE_PX: Record<ModalSize, number> = {
  sm: 384, md: 448, lg: 512, xl: 576, '2xl': 672, '3xl': 768, '4xl': 896, '5xl': 1024, '6xl': 1152, '7xl': 1280,
};

/**
 * The shared modal, on the DFRNT dialog shell (header bar / scrolling body /
 * footer bar). Escape and backdrop click close it (Mantine stacks nested
 * modals, so only the topmost handles Escape); a loading modal ignores Escape
 * so a keypress cannot cancel work mid-flight.
 */
export function Modal({
  open,
  onClose,
  title,
  children,
  footer,
  size = 'lg',
  loading = false,
  loadingMessage,
  disableEscapeClose = false,
}: ModalProps) {
  return (
    <DialogShell
      opened={open}
      onClose={onClose}
      size={SIZE_PX[size]}
      label={title}
      closeOnEscape={!loading && !disableEscapeClose}
      trapFocus
      styles={{ content: { position: 'relative' } }}
    >
      <DialogHeader
        title={<MantineModal.Title>{title}</MantineModal.Title>}
        onClose={onClose}
        closeDisabled={loading}
      />
      <div style={{ padding: 'var(--mantine-spacing-md)' }}>{children}</div>
      {/* Blocks the controls underneath while a request or heavy compute runs.
          Kept before the footer: DialogShell only treats a trailing DialogFooter as the footer. */}
      <LoadingOverlay
        visible={loading}
        zIndex={10}
        overlayProps={{ backgroundOpacity: 0.85 }}
        loaderProps={{
          children: (
            <Stack align="center" gap="sm" maw={448} px="md" aria-busy="true" aria-live="polite">
              <Loader />
              {loadingMessage && <Text fz="sm" ta="center">{loadingMessage}</Text>}
            </Stack>
          ),
        }}
      />
      {footer && <DialogFooter>{footer}</DialogFooter>}
    </DialogShell>
  );
}
