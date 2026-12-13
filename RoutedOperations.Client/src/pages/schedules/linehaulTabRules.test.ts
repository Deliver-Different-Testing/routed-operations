import { describe, expect, it } from 'vitest';
import type { LinehaulRunRate, LinehaulSpeedCell } from '../../services/linehaulRateService';
import {
  addableSpeeds, clientLabelFor, customClientsText, inheritedFromText, sameNameIds, speedCellEditable, speedColumns, usedByText,
} from './linehaulTabRules';

const cell = (speedId: number | null, speedName: string, rateId: number | null): LinehaulSpeedCell =>
  ({ speedId, speedName, rateId, amount: rateId == null ? null : 10, amountPercentage: null });

const run = (runId: number, runSpeeds: Array<[number, string]>, priced: Array<[number, string]> = []): LinehaulRunRate => ({
  runId, runName: `Run ${runId}`, fromDepotId: 1, fromDepotName: 'A', toDepotId: 2, toDepotName: 'B',
  startTime: null, despatchTime: null,
  anySpeed: cell(null, 'Default price', null),
  speedCells: priced.map(([id, n]) => cell(id, n, 100 + id)),
  scheduleRateCount: 0, scheduleMinAmount: null, scheduleMaxAmount: null,
  usedByClients: [], usedByAllClientCount: 0, usedByNoClientCount: 0,
  runSpeeds: runSpeeds.map(([speedId, name]) => ({ speedId, name })),
});

describe('speedColumns (spec A1)', () => {
  it('draws no named speed column for a run with only a default price', () => {
    // Local NZ and Urgent prod today: every rate row has SpeedId NULL, so the
    // grid must be one Default price column and nothing else.
    expect(speedColumns([run(1, [[129, 'Overnight']])], [])).toEqual([]);
  });

  it('draws a speed only when the run books at it and has its own price for it', () => {
    // A price for a speed no schedule on the run books at is never matched by
    // rating (the job speed is the schedule speed), so it gets no column.
    const cols = speedColumns([run(1, [[129, 'Overnight']], [[129, 'Overnight'], [95, 'Economy']])], []);
    expect(cols).toEqual([{ speedId: 129, name: 'Overnight' }]);
  });

  it('keeps a column added with + Speed that saved nothing, for the run it was added on only', () => {
    const cols = speedColumns([run(1, [[129, 'Overnight']])], [
      { runId: 1, speedId: 129, name: 'Overnight' },
      { runId: 9, speedId: 95, name: 'Economy' },
    ]);
    expect(cols).toEqual([{ speedId: 129, name: 'Overnight' }]);
  });
});

describe('speedCellEditable / addableSpeeds (spec A3)', () => {
  const r = run(1, [[129, 'Overnight'], [128, 'Same day']]);

  it('a cell is typeable only under a speed the run books at', () => {
    expect(speedCellEditable(r, 129)).toBe(true);
    expect(speedCellEditable(r, 95)).toBe(false);
  });

  it('+ Speed offers the run\'s own speeds without a column, never the whole speed list', () => {
    expect(addableSpeeds(r, [{ speedId: 129, name: 'Overnight' }])).toEqual([{ speedId: 128, name: 'Same day' }]);
    expect(addableSpeeds(run(2, []), [])).toEqual([]);
  });
});

describe('sameNameIds (spec A5)', () => {
  it('flags schedules sharing a name, ignoring case and spaces, with the other ids', () => {
    const m = sameNameIds([
      { scheduleId: 1, scheduleName: 'Auckland > Waikato' },
      { scheduleId: 2, scheduleName: 'auckland > waikato ' },
      { scheduleId: 3, scheduleName: 'Taupo' },
    ]);
    expect(m.get(1)).toEqual([2]);
    expect(m.get(2)).toEqual([1]);
    expect(m.has(3)).toBe(false);
  });
});

describe('inheritedFromText (spec A4)', () => {
  it('names a schedule price as all-client only when a client is being viewed', () => {
    expect(inheritedFromText('schedule', true)).toBe("this schedule's all-client price");
    expect(inheritedFromText('schedule', false)).toBe("this schedule's price");
    expect(inheritedFromText('runDefault', true)).toBe("the run's Default price");
    expect(inheritedFromText('leg', false)).toBe("the leg's own Amount");
  });
});

describe('clientLabelFor (review F3)', () => {
  // The picked name is kept in state while the client lives in the URL. The
  // tab stays mounted behind another tab (hidden panels), so the URL can move
  // on while the state still holds the old pick. A name may only be shown for
  // the client it was picked for.
  it('says all clients when no client is in the URL, even with an old pick', () => {
    expect(clientLabelFor(null, { id: 9196, name: 'CRECA' })).toBe('all clients');
    expect(clientLabelFor(null, null)).toBe('all clients');
  });

  it('shows the picked name only for the client it was picked for', () => {
    expect(clientLabelFor(9196, { id: 9196, name: 'CRECA' })).toBe('CRECA');
  });

  it('falls back to the id when the URL names a different client than the pick', () => {
    expect(clientLabelFor(35329, { id: 9196, name: 'CRECA' })).toBe('Client #35329');
    expect(clientLabelFor(35329, null)).toBe('Client #35329');
  });
});

describe("customClientsText / usedByText (Nisa 11 Dec, L2 / L3)", () => {
  it('names one client, cuts several to two with +N, says when there is none', () => {
    expect(customClientsText([])).toEqual({ text: 'custom · no client', title: 'Custom schedule with no client linked' });
    expect(customClientsText(['Woop'])).toEqual({ text: 'custom · Woop', title: 'Woop' });
    expect(customClientsText(['Acumed', 'Globus', 'Paragon'])).toEqual({
      text: 'custom · Acumed, Globus +1', title: 'Acumed, Globus, Paragon',
    });
  });

  it('Used by: names then the all-client count, zero parts left out, none when nothing uses the run', () => {
    const u = (usedByClients: string[], usedByAllClientCount: number, usedByNoClientCount = 0) =>
      usedByText({ usedByClients, usedByAllClientCount, usedByNoClientCount });
    const live = ' · Live schedules only';
    expect(u([], 0)).toEqual({ text: 'none', names: '', counts: 'none', title: `No schedule uses this run${live}` });
    expect(u([], 14)).toEqual({ text: '14 all-client', names: '', counts: '14 all-client', title: `14 all-client${live}` });
    expect(u(['A', 'B', 'C', 'D'], 14)).toEqual({
      text: 'A, B +2 · 14 all-client', names: 'A, B', counts: ' +2 · 14 all-client', title: `A, B, C, D · 14 all-client${live}`,
    });
    expect(u(['A'], 0, 1)).toEqual({
      text: 'A · 1 custom, no client', names: 'A', counts: ' · 1 custom, no client', title: `A · 1 custom, no client${live}`,
    });
    expect(u(['A', 'B'], 0)).toEqual({ text: 'A, B', names: 'A, B', counts: '', title: `A, B${live}` });
  });

  it('Used by: the names are the only part that may be cut off, so text is always names + counts', () => {
    // Kevin 11 Dec (review R2): the cell truncates the names span only; the
    // +N and the counts sit in their own span and must carry everything else.
    for (const [c, a, n] of [[['A', 'B', 'C'], 3, 2], [['A'], 0, 0], [[], 5, 1]] as const) {
      const r = usedByText({ usedByClients: [...c], usedByAllClientCount: a, usedByNoClientCount: n });
      expect(r.names + r.counts).toBe(r.text);
    }
  });
});
