import { describe, expect, it, vi } from 'vitest';
import { LAYOUT_SCHEMA_VERSION, rowsToSnapshot, snapshotToRows } from './layoutSync';
import type { ILayout } from '../../../types/layout.interfaces';

const def: ILayout = { name: 'Default', layout: { columns: [{ id: 'c1', width: '100%', boxes: [{ name: 'a', height: '100%' }] }] } };
const mine: ILayout = { name: 'Mine', layout: { columns: [{ id: 'c1', width: '100%', boxes: [{ name: 'a', height: '100%' }] }] } };

describe('layoutSync', () => {
  it('stamps the schema version and never sends Default', () => {
    const rows = snapshotToRows({ layouts: [def, mine], lastActiveLayout: 'Mine', boxVisibility: {} }, def);
    expect(rows.map((r) => r.name)).toEqual(['Mine']);
    expect(JSON.parse(rows[0].layoutJson).schemaVersion).toBe(LAYOUT_SCHEMA_VERSION);
    expect(rows[0].isActive).toBe(true);
  });

  it('round-trips a saved layout and its active flag', () => {
    const rows = snapshotToRows({ layouts: [def, mine], lastActiveLayout: 'Mine', boxVisibility: {} }, def);
    const snap = rowsToSnapshot(rows, def);
    expect(snap.layouts.map((l) => l.name)).toEqual(['Default', 'Mine']);
    expect(snap.lastActiveLayout).toBe('Mine');
  });

  it('skips rows from a newer schema, rows with no layout and rows that are not JSON', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const snap = rowsToSnapshot([
      { name: 'Future', layoutJson: JSON.stringify({ schemaVersion: LAYOUT_SCHEMA_VERSION + 1, layout: mine.layout }), isActive: false },
      { name: 'Empty', layoutJson: 'null', isActive: false },
      { name: 'Junk', layoutJson: '{nope', isActive: false },
    ], def);
    expect(snap.layouts.map((l) => l.name)).toEqual(['Default']);
  });
});
