import { describe, expect, it } from 'vitest';
import { CockpitBoxes, createCockpitBoxes, createDefaultCockpitLayout } from './cockpitBoxes';

describe('Route Builder default layout', () => {
  const layout = createDefaultCockpitLayout().layout;
  const placed = layout.columns.flatMap((c) => c.boxes.map((b) => b.name));

  it('places every panel exactly once', () => {
    expect([...placed].sort()).toEqual(Object.values(CockpitBoxes).sort());
    expect(Object.keys(createCockpitBoxes()).sort()).toEqual(Object.values(CockpitBoxes).sort());
  });

  it('has column widths and box heights that each add up to 100', () => {
    const pct = (s?: string) => parseFloat(s ?? '0');
    expect(layout.columns.reduce((n, c) => n + pct(c.width), 0)).toBe(100);
    for (const c of layout.columns) expect(c.boxes.reduce((n, b) => n + pct(b.height), 0)).toBe(100);
  });
});
