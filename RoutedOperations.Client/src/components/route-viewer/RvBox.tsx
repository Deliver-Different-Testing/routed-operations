import { createContext, useContext, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Box } from '@mantine/core';
import { PanelHeader } from '../common/PanelHeader';
import { PANEL_ICON_CLASS, RoIcon, type RoIconName } from '../common/RoIcon';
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

/** The glyph each box title carries in a BoxShell header (runViewerBoxes), so a box looks the same standalone. */
const ICON_BY_TITLE: Record<string, RoIconName> = {
  Overview: 'home', 'Linehaul Region Overview': 'home',
  'Run List': 'route', 'Linehaul Runs': 'route', 'Print list': 'print',
  'Client Intel': 'headset', Couriers: 'truck', Map: 'map',
  'Scan Detail': 'scan', 'Bulk Scans': 'scan', 'Routed Scans': 'scan',
  Events: 'message', Exceptions: 'alert', Returns: 'repeat', 'Pre Assigned': 'users',
};

interface Props {
  title: string;
  /** Header glyph; defaults from the title. */
  icon?: RoIconName;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
}

export function RvBox({ title, icon, actions, children, className }: Props) {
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
        borderRadius: 'var(--mantine-radius-card)',
      }}
      className={`${classes.c1} ${className ?? ''}`}
    >
      <PanelHeader
        icon={<RoIcon name={icon ?? ICON_BY_TITLE[title] ?? 'box'} className={PANEL_ICON_CLASS} />}
        title={title}
        action={actions}
      />
      <Box flex={1} mih={0} className={classes.c2}>{children}</Box>
    </div>
  );
}
