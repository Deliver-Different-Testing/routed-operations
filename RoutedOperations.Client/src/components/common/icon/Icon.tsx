/**
 * Icon - the single DFRNT icon wrapper (brand book p.17), same contract as DespatchWeb.
 *
 * Enforces the brand icon spec so no call site has to remember the props:
 *   - stroke width 1.25 on both libraries (Lucide and Tabler both default to 2).
 *   - one consistent default size.
 *
 * Which library:
 *   - Tabler (`tabler={IconTruck}`): transport and logistics (trucks, routes, cargo, maps).
 *   - Lucide (`lucide={Search}`): generic UI chrome (close, search, menu, chevrons, user).
 */
import type { CSSProperties } from 'react';
import type { LucideIcon } from 'lucide-react';

/** Lucide's `stroke` is the colour and its width is `strokeWidth`; Tabler's `stroke` IS the width. */
export type TablerIcon = (typeof import('@tabler/icons-react'))['IconTruck'];
export type { LucideIcon };

export const DEFAULT_ICON_STROKE = 1.25;
/** Dense in-app UI default (controls, list rows, inline glyphs). */
export const UI_ICON_SIZE = 20;
/** Brand-book default for feature and marketing icons. */
export const BRAND_ICON_SIZE = 36;

export interface IconProps {
  lucide?: LucideIcon;
  tabler?: TablerIcon;
  size?: number;
  /** Overrides the brand 1.25 stroke - rarely needed. */
  stroke?: number;
  color?: string;
  className?: string;
  style?: CSSProperties;
  'aria-label'?: string;
  'aria-hidden'?: boolean;
}

export function Icon({
  lucide: Lucide,
  tabler: Tabler,
  size = UI_ICON_SIZE,
  stroke = DEFAULT_ICON_STROKE,
  ...rest
}: IconProps) {
  if (Lucide) return <Lucide size={size} strokeWidth={stroke} {...rest} />;
  if (Tabler) return <Tabler size={size} stroke={stroke} {...rest} />;
  return null;
}

export default Icon;
