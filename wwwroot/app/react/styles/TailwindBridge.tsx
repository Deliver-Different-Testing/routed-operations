import { useEffect } from 'react';
import { useMantineTheme } from '@mantine/core';
import { contrastRatio } from './md3';

/** "#rrggbb" -> "r g b" (space-separated channels, so Tailwind can add an alpha). */
function channels(hex: string): string {
  const n = parseInt(hex.slice(1), 16);
  return `${(n >> 16) & 255} ${(n >> 8) & 255} ${n & 255}`;
}

/**
 * Bridges the tenant's primary to screens that are still Tailwind. tailwind.config.js reads
 * `rgb(var(--c-primary) / <alpha-value>)`, so `bg-brand-cyan/20`, `text-dfrnt-cyan-text` etc. follow the
 * tenant's Branding (the `brand` ramp) until each screen moves to Mantine. Remove with the Tailwind brand
 * colours in the cleanup phase of docs/plans/mantine-brand-migration.md.
 */
export function TailwindBridge() {
  const brand = useMantineTheme().colors.brand;
  useEffect(() => {
    // Text on white needs 4.5:1: take the mildest ramp step that reaches it.
    const text = brand.slice(3).find((shade) => contrastRatio(shade, '#ffffff') >= 4.5) ?? brand[9];
    const root = document.documentElement.style;
    root.setProperty('--c-primary', channels(brand[5]));
    root.setProperty('--c-primary-text', channels(text));
    root.setProperty('--c-primary-tint', channels(brand[1]));
  }, [brand]);
  return null;
}
