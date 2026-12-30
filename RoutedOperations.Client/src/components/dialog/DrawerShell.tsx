import { useContext, useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { Drawer, Loader, LoadingOverlay, Stack, Text } from '@mantine/core';
import type { Location } from 'react-router';
import { DialogHeader } from './DialogHeader';
import { DialogFooter } from './DialogFooter';
import { DrawerPresenceContext } from './DrawerPresence';
import { dialogModalShadow } from './dialogStyles';
import { isTopGuard, useDiscardGuard } from './discardGuard';
import {
  DRAWER_MIN_WIDTH,
  clampDrawerWidth,
  clearStoredDrawerWidth,
  drawerWidthPercent,
  isPhoneWidth,
  keyDrawerWidth,
  maxDrawerWidth,
  readStoredDrawerWidth,
  resolveDrawerWidth,
  writeStoredDrawerWidth,
} from './drawerWidth';
import classes from './DrawerShell.module.css';

function safeStorage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export interface DrawerShellProps {
  opened: boolean;
  /** The real close. Called after the discard question (or straight away when
   *  nothing is dirty). Call it yourself after a successful save. */
  onClose: () => void;
  /** Width is remembered per key, e.g. "copy-schedule". */
  panelKey: string;
  title: string;
  subtitle?: string;
  /** True when the panel holds edits that closing would lose. */
  dirty?: boolean;
  /** True while a save runs: shows the loading cover and nothing closes it. */
  saving?: boolean;
  /** True while the panel's own data loads: shows the loading cover but can
   *  still be closed. */
  loading?: boolean;
  loadingMessage?: string;
  /** Footer content. Pass a function to get `requestClose` for a Cancel
   *  button, so Cancel asks the same question as Esc / X / backdrop / Back. */
  footer?: ReactNode | ((requestClose: () => void) => ReactNode);
  /** For panels opened from the URL (e.g. `?edit=`): say which same-page URL
   *  changes close this panel. Leaving the page always counts. */
  closesOnNavigate?: (from: Location, to: Location) => boolean;
  children: ReactNode;
}

const ESCAPE_LAYER = '[data-mantine-escape-popover], [aria-modal="true"]';

/**
 * The DFRNT side panel: slides in from the right over a light tint (no blur)
 * that also covers the side menu. Two thirds of the window by default; the
 * operator can drag (or arrow-key) the left edge, the width is kept per panel,
 * and double-clicking the edge goes back to two thirds. Full width with no
 * handle on a phone. Every way out runs through the discard guard.
 */
export function DrawerShell({
  opened: openedProp,
  onClose,
  panelKey,
  title,
  subtitle,
  dirty = false,
  saving = false,
  loading = false,
  loadingMessage,
  footer,
  closesOnNavigate,
  children,
}: DrawerShellProps) {
  // Inside a DrawerPresence the shell mounts closed and opens straight after:
  // Mantine only slides a panel whose `opened` changes. Two commits, because
  // its Portal adds the panel in the second one; opening in that same commit
  // would again mount it already open.
  const presence = useContext(DrawerPresenceContext);
  const [commits, setCommits] = useState(presence === null ? 2 : 0);
  useEffect(() => {
    if (commits < 2) setCommits(commits + 1);
  }, [commits]);
  const opened = openedProp && commits === 2 && (presence?.open ?? true);

  const guard = useDiscardGuard({ opened, dirty, saving, onClose, closesOnNavigate });
  const contentRef = useRef<HTMLDivElement>(null);

  const [viewport, setViewport] = useState(() => window.innerWidth);
  const [stored, setStored] = useState<number | null>(() => readStoredDrawerWidth(panelKey, safeStorage()));
  const [dragging, setDragging] = useState(false);

  // Re-read the saved width each time the panel opens.
  useEffect(() => {
    if (opened) setStored(readStoredDrawerWidth(panelKey, safeStorage()));
  }, [opened, panelKey]);

  useEffect(() => {
    const onResize = () => setViewport(window.innerWidth);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  // Esc. Mantine's own Escape handling is off (closeOnEscape={false}): it
  // closes every open modal at once and cannot ask first. This one only acts
  // for the top panel, skips an open select (Mantine marks its input) or any
  // popover, menu or dialog above the panel, and lets a local Escape handler
  // that calls preventDefault keep the key.
  useEffect(() => {
    if (!opened) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.isComposing || !isTopGuard(guard.id)) return;
      const target = e.target as Element | null;
      if (target?.getAttribute?.('data-mantine-stop-propagation') === 'true') return;
      const layer = e.composedPath().find((t) => t instanceof Element && t.matches(ESCAPE_LAYER));
      if (layer && layer !== contentRef.current) return;
      window.setTimeout(() => {
        if (!e.defaultPrevented) guard.requestClose();
      }, 0);
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [opened, guard]);

  const phone = isPhoneWidth(viewport);
  const width = resolveDrawerWidth(stored, viewport);
  const percent = drawerWidthPercent(width, viewport);

  const save = (w: number) => {
    setStored(w);
    writeStoredDrawerWidth(panelKey, w, safeStorage());
  };

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragging(true);
  };
  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!dragging) return;
    setStored(clampDrawerWidth(window.innerWidth - e.clientX, window.innerWidth));
  };
  const onPointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!dragging) return;
    setDragging(false);
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
    save(clampDrawerWidth(window.innerWidth - e.clientX, window.innerWidth));
  };
  const onDoubleClick = () => {
    setStored(null);
    clearStoredDrawerWidth(panelKey, safeStorage());
  };
  const onHandleKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const next = keyDrawerWidth(e.key, width, viewport, e.shiftKey);
    if (next == null) return;
    e.preventDefault();
    save(next);
  };

  const footerNode = typeof footer === 'function' ? footer(guard.requestClose) : footer;

  return (
    <Drawer.Root
      opened={opened}
      onClose={guard.requestClose}
      onExitTransitionEnd={presence?.onExited}
      position="right"
      size={phone ? '100%' : width}
      padding={0}
      shadow={dialogModalShadow}
      closeOnEscape={false}
      closeOnClickOutside
      trapFocus
      returnFocus
      // Through classNames, not a className on Drawer.Content: Mantine puts
      // that className on the inner wrapper too, which then stretches the
      // panel to full width.
      classNames={{ content: classes.content }}
    >
      <Drawer.Overlay backgroundOpacity={0.2} blur={0} />
      {/* data-mantine-escape-popover: a Mantine Modal open underneath (no
          ModalStack here) would otherwise close on an Esc pressed in this
          panel. Mantine skips Esc whose innermost layer carries it. */}
      <Drawer.Content
        ref={contentRef}
        aria-label={title}
        data-drawer-panel={panelKey}
        data-mantine-escape-popover
      >
        {!phone && (
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label="Drag to resize this panel. Double-click to reset to two thirds."
            aria-valuemin={Math.round((Math.min(DRAWER_MIN_WIDTH, maxDrawerWidth(viewport)) / viewport) * 100)}
            aria-valuemax={drawerWidthPercent(maxDrawerWidth(viewport), viewport)}
            aria-valuenow={percent}
            aria-valuetext={`${percent}% of the window`}
            title={`Panel width ${percent}%. Drag to resize, double-click to reset to two thirds.`}
            tabIndex={0}
            data-dragging={dragging || undefined}
            className={classes.handle}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={onPointerUp}
            onDoubleClick={onDoubleClick}
            onKeyDown={onHandleKeyDown}
          />
        )}
        <Drawer.Body className={classes.body}>
          <DialogHeader
            title={<Drawer.Title>{title}</Drawer.Title>}
            subtitle={subtitle}
            onClose={guard.requestClose}
            closeDisabled={saving}
          />
          <div data-dialog-scroll className={classes.scroll}>
            <div className={classes.padded}>{children}</div>
          </div>
          {footerNode != null && footerNode !== false && <DialogFooter>{footerNode}</DialogFooter>}
        </Drawer.Body>
        <LoadingOverlay
          visible={saving || loading}
          zIndex={30}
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
        {/* Where focus starts. Without it Mantine focuses the first tab stop,
            the resize handle, and draws its ring down the whole panel. It takes
            the first [data-autofocus] in the DOM, so this stays last and a
            field that carries the attribute wins. */}
        <div tabIndex={-1} data-autofocus className={classes.focusStart} />
      </Drawer.Content>
    </Drawer.Root>
  );
}
