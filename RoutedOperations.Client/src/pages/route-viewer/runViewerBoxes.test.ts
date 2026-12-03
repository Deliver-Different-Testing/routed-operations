import { describe, expect, it } from 'vitest';
import { RvBoxes, SLIM_BOXES, createDefaultRunViewerLayout, createRunViewerBoxes } from './runViewerBoxes';

describe('Route Viewer default layout', () => {
  const layout = createDefaultRunViewerLayout().layout;
  const placed = layout.columns.flatMap((c) => c.boxes.map((b) => b.name));

  it('places every panel exactly once', () => {
    expect([...placed].sort()).toEqual(Object.values(RvBoxes).sort());
    expect(Object.keys(createRunViewerBoxes()).sort()).toEqual(Object.values(RvBoxes).sort());
  });

  it('has column widths and box heights that each add up to 100', () => {
    const pct = (s?: string) => parseFloat(s ?? '0');
    expect(layout.columns.reduce((n, c) => n + pct(c.width), 0)).toBe(100);
    for (const c of layout.columns) expect(c.boxes.reduce((n, b) => n + pct(b.height), 0)).toBe(100);
  });

  it('keeps the slim admin panels together in one column', () => {
    const col = layout.columns.find((c) => c.boxes.some((b) => b.name === RvBoxes.PreAssigned));
    expect(col?.boxes.map((b) => b.name)).toEqual(SLIM_BOXES);
  });
});
