// Width rules for DrawerShell, kept free of React so they can be tested on
// their own. All widths are CSS pixels.

/** Narrowest a panel can be dragged to (same as the design mock). */
export const DRAWER_MIN_WIDTH = 560;
/** Gap kept between the panel's inner edge and the window's left edge, so
 *  the drag handle can always be grabbed again (same as the design mock). */
export const DRAWER_EDGE_GAP = 12;
/** At or below this window width the panel is full width with no handle.
 *  Same breakpoint AppLayout uses for the phone menu. */
export const DRAWER_PHONE_MAX = 768;
/** Arrow-key step on the handle; Shift + arrow uses the big step. */
export const DRAWER_KEY_STEP = 16;
export const DRAWER_KEY_STEP_BIG = 64;

const STORAGE_PREFIX = 'dd-drawer-width:';

export function drawerStorageKey(panelKey: string): string {
  return `${STORAGE_PREFIX}${panelKey}`;
}

export function isPhoneWidth(viewportWidth: number): boolean {
  return viewportWidth <= DRAWER_PHONE_MAX;
}

/** Two thirds of the window: the default, not a limit. */
export function defaultDrawerWidth(viewportWidth: number): number {
  return Math.round((viewportWidth * 2) / 3);
}

/** Largest width that still leaves the handle reachable. */
export function maxDrawerWidth(viewportWidth: number): number {
  return Math.max(0, viewportWidth - DRAWER_EDGE_GAP);
}

/** Keep a width inside [min, window - gap]. When the window is too narrow
 *  for the minimum, the gap wins so the handle is never off screen. */
export function clampDrawerWidth(width: number, viewportWidth: number): number {
  const max = maxDrawerWidth(viewportWidth);
  const min = Math.min(DRAWER_MIN_WIDTH, max);
  if (!Number.isFinite(width)) return Math.min(Math.max(defaultDrawerWidth(viewportWidth), min), max);
  return Math.round(Math.min(Math.max(width, min), max));
}

/** Stored width, or null when nothing usable is stored or storage throws. */
export function readStoredDrawerWidth(panelKey: string, storage: Pick<Storage, 'getItem'> | null | undefined): number | null {
  try {
    const raw = storage?.getItem(drawerStorageKey(panelKey));
    if (raw == null || raw.trim() === '') return null;
    const n = Number(raw);
    return Number.isFinite(n) && n > 0 ? n : null;
  } catch {
    return null;
  }
}

/** Save a width. Storage that throws (private mode, quota) is ignored. */
export function writeStoredDrawerWidth(panelKey: string, width: number, storage: Pick<Storage, 'setItem'> | null | undefined): void {
  try {
    storage?.setItem(drawerStorageKey(panelKey), String(Math.round(width)));
  } catch {
    // Not saved; the panel still resizes for this visit.
  }
}

/** Forget a width so the panel goes back to two thirds. */
export function clearStoredDrawerWidth(panelKey: string, storage: Pick<Storage, 'removeItem'> | null | undefined): void {
  try {
    storage?.removeItem(drawerStorageKey(panelKey));
  } catch {
    // Nothing to do.
  }
}

/** The width to render: full window on a phone, else the stored width (or
 *  two thirds when none) clamped to the current window. */
export function resolveDrawerWidth(stored: number | null, viewportWidth: number): number {
  if (isPhoneWidth(viewportWidth)) return viewportWidth;
  return clampDrawerWidth(stored ?? defaultDrawerWidth(viewportWidth), viewportWidth);
}

/** Width after an arrow key on the handle. The handle is on the panel's
 *  left edge, so Left widens and Right narrows. Home / End go to the limits. */
export function keyDrawerWidth(key: string, width: number, viewportWidth: number, big: boolean): number | null {
  const step = big ? DRAWER_KEY_STEP_BIG : DRAWER_KEY_STEP;
  switch (key) {
    case 'ArrowLeft': return clampDrawerWidth(width + step, viewportWidth);
    case 'ArrowRight': return clampDrawerWidth(width - step, viewportWidth);
    case 'Home': return clampDrawerWidth(DRAWER_MIN_WIDTH, viewportWidth);
    case 'End': return maxDrawerWidth(viewportWidth);
    default: return null;
  }
}

/** Width as a whole percentage of the window, for the handle's label. */
export function drawerWidthPercent(width: number, viewportWidth: number): number {
  return viewportWidth > 0 ? Math.round((width / viewportWidth) * 100) : 100;
}
