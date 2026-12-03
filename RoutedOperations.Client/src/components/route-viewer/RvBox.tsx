import { createContext, useContext, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Group, Text, Box } from '@mantine/core';
import classes from './RvBox.module.css';

// Standard chrome wrapper for a cockpit box, in despatchweb's dispatch-card
// look: a rounded card on the container surface, a fixed 48px header with a
// bold title and the actions on the right, and a keyline (not a colour change)
// between header and body. Sizing is owned by the surrounding
// react-resizable-panels Panel; RvBox stays presentational.
/** Set by a BoxShell card. Inside one the shell draws the title bar, so RvBox
 *  renders only its body and moves its `actions` into the shell's header slot.
 *  Outside one (Customer Services) RvBox draws its own header as before. */
export const RvBoxShellSlot = createContext<{ headerSlot: HTMLElement | null } | null>(null);

interface Props {
  title: string;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
}

export function RvBox({ title, actions, children, className }: Props) {
  const shell = useContext(RvBoxShellSlot);
  if (shell) {
    return (
      <>
        {actions && shell.headerSlot ? createPortal(actions, shell.headerSlot) : null}
        <Box h="100%" mih={0} className={classes.c2}>{children}</Box>
      </>
    );
  }
  return (
    <div
      style={{
        background: 'var(--dd-surface-container)',
        border: '1px solid var(--mantine-color-default-border)',
        borderRadius: 'var(--mantine-radius-lg)',
      }}
      className={`${classes.c1} ${className ?? ''}`}
    >
      <Group
        style={{ height: 48, background: 'var(--dd-surface)', borderBottom: '1px solid var(--dd-outline-variant)' }}
        gap={8} wrap="nowrap" flex="none" px="md"
      >
        <Text
          style={{ fontSize: '1.125rem', letterSpacing: '-0.01em', lineHeight: 1.2, color: 'var(--mantine-color-text)' }}
          component="span" miw={0} flex={1} truncate fw={700}
        >
          {title}
        </Text>
        {actions}
      </Group>
      <Box flex={1} mih={0} className={classes.c2}>{children}</Box>
    </div>
  );
}
