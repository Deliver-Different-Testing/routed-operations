// Part 5: the pin colour is what a dispatcher plans tomorrow's runs from.
// Spec rev 6 Part 5 R1: green = docked AND confirmed for the viewed date, so
// Dallin only schedules freight that has arrived. A confirmed job whose
// freight is still at the airport must NOT be green and must NOT pass the
// "On dock" chip. On hold must never be painted ready. Dock and confirmed are
// separate dimensions; these tests walk every combination.
import { describe, expect, it } from 'vitest';
import {
  jobDockState,
  jobDockStateDetail,
  jobDockStatus,
  matchesDockFilter,
  type DockFilterChip,
  type JobDockFacts,
  type JobDockState,
  type JobDockStatus,
} from './jobDockState';

const VIEW = '2026-12-22';

const DOCK: Record<'notDocked' | 'partDocked' | 'docked', JobDockFacts> = {
  notDocked: {},
  partDocked: { piecesTotal: 5, piecesDocked: 2 },
  docked: { dockedManualAt: '2026-12-21T09:00:00' },
};
const CONFIRM: Record<'unconfirmed' | 'confirmedToday' | 'confirmedOtherDate', JobDockFacts> = {
  unconfirmed: {},
  confirmedToday: { customerConfirmedDate: '2026-12-22T00:00:00' },
  confirmedOtherDate: { customerConfirmedDate: '2026-12-23' },
};

describe('jobDockStatus: every dock x confirmed combination', () => {
  // [dock, confirm, expected fill, expected ring]
  const cases: Array<[keyof typeof DOCK, keyof typeof CONFIRM, JobDockState, JobDockStatus['confirmRing']]> = [
    ['notDocked', 'unconfirmed', 'notDocked', undefined],
    ['notDocked', 'confirmedToday', 'notDocked', 'confirmedToday'],
    ['notDocked', 'confirmedOtherDate', 'notDocked', 'confirmedOtherDate'],
    ['partDocked', 'unconfirmed', 'partDocked', undefined],
    ['partDocked', 'confirmedToday', 'partDocked', 'confirmedToday'],
    ['partDocked', 'confirmedOtherDate', 'partDocked', 'confirmedOtherDate'],
    ['docked', 'unconfirmed', 'dockedUnconfirmed', undefined],
    ['docked', 'confirmedToday', 'confirmedToday', undefined],
    ['docked', 'confirmedOtherDate', 'confirmedOtherDate', undefined],
  ];
  it.each(cases)('%s + %s -> fill %s, ring %s', (dock, confirm, fill, ring) => {
    const s = jobDockStatus({ ...DOCK[dock], ...CONFIRM[confirm] }, VIEW);
    expect(s.state).toBe(fill);
    expect(s.confirmRing).toBe(ring);
    expect(s.dock).toBe(dock);
    expect(s.confirm).toBe(confirm);
  });

  it.each(Object.keys(DOCK) as Array<keyof typeof DOCK>)(
    'on hold wins the fill over %s, and keeps the confirmed ring so it is not lost',
    (dock) => {
      const s = jobDockStatus({ ...DOCK[dock], ...CONFIRM.confirmedToday, onHold: true }, VIEW);
      expect(s.state).toBe('onHold');
      expect(s.dock).toBe(dock);
      expect(s.confirmRing).toBe('confirmedToday');
    },
  );
});

describe('jobDockState (fill)', () => {
  it('no facts at all is not on dock', () => {
    expect(jobDockState({}, VIEW)).toBe('notDocked');
  });

  it('confirmed for the viewed date but not docked is NOT green (freight has not arrived)', () => {
    expect(jobDockState({ customerConfirmedDate: '2026-12-22T00:00:00' }, VIEW)).toBe('notDocked');
  });

  it('docked and confirmed for the viewed date is green', () => {
    expect(jobDockState({ customerConfirmedDate: VIEW, dockedManualAt: 'x' }, VIEW)).toBe('confirmedToday');
  });

  it('viewed date may be a date-time; only the day is compared', () => {
    expect(jobDockState({ customerConfirmedDate: '2026-12-22', dockedManualAt: 'x' }, '2026-12-22T00:00:00')).toBe(
      'confirmedToday',
    );
  });

  it('manual mark with no item rows is on dock (Cheetah has no in-depot scans)', () => {
    expect(jobDockState({ dockedManualAt: '2026-12-21T09:00:00', piecesTotal: 0 }, VIEW)).toBe('dockedUnconfirmed');
  });

  it('all pieces scanned is on dock without a manual mark', () => {
    expect(jobDockState({ piecesTotal: 3, piecesDocked: 3 }, VIEW)).toBe('dockedUnconfirmed');
  });

  it('manual mark beats a partial scan count', () => {
    expect(jobDockState({ dockedManualAt: 'x', piecesTotal: 3, piecesDocked: 1 }, VIEW)).toBe('dockedUnconfirmed');
  });

  it('items with no scans is not on dock', () => {
    expect(jobDockState({ piecesTotal: 5, piecesDocked: 0 }, VIEW)).toBe('notDocked');
  });
});

describe('jobDockStateDetail', () => {
  it('shows x of y pieces when there are item rows', () => {
    const job = { piecesTotal: 5, piecesDocked: 2 };
    expect(jobDockStateDetail(job, jobDockStatus(job, VIEW))).toBe('Part on dock (2 of 5 pieces)');
  });

  it('names the other date when docked and confirmed for another date', () => {
    const job = { customerConfirmedDate: '2026-12-23T00:00:00', dockedManualAt: 'x' };
    expect(jobDockStateDetail(job, jobDockStatus(job, VIEW))).toBe('On dock, confirmed for 2026-12-23');
  });

  it('says not on dock first when confirmed but the freight has not arrived', () => {
    const job = { customerConfirmedDate: VIEW };
    expect(jobDockStateDetail(job, jobDockStatus(job, VIEW))).toBe('Not on dock, confirmed for this date');
  });
});

describe('matchesDockFilter (OR within a group, AND across groups, dock chips test dock facts only)', () => {
  const combos: Array<{ name: string; s: JobDockStatus }> = [];
  for (const d of Object.keys(DOCK) as Array<keyof typeof DOCK>) {
    for (const c of Object.keys(CONFIRM) as Array<keyof typeof CONFIRM>) {
      for (const h of [false, true]) {
        combos.push({ name: `${d}/${c}${h ? '/hold' : ''}`, s: jobDockStatus({ ...DOCK[d], ...CONFIRM[c], onHold: h }, VIEW) });
      }
    }
  }
  const pass = (chips: DockFilterChip[]) =>
    combos.filter((x) => matchesDockFilter(x.s, new Set(chips))).map((x) => x.name);

  it('no chips shows everything', () => {
    expect(pass([])).toHaveLength(combos.length);
  });

  it('On dock passes docked and part docked only, never a confirmed job still in transit', () => {
    const names = pass(['onDock']);
    expect(names.every((n) => !n.startsWith('notDocked'))).toBe(true);
    expect(names).toContain('docked/confirmedToday');
    expect(names).toContain('partDocked/unconfirmed');
    expect(names).toContain('docked/unconfirmed/hold');
    expect(names).not.toContain('notDocked/confirmedToday');
  });

  it('Not on dock includes confirmed jobs whose freight has not arrived', () => {
    expect(pass(['notOnDock'])).toContain('notDocked/confirmedToday');
  });

  it('On dock AND Unconfirmed is the "call the customer" list', () => {
    expect(pass(['onDock', 'unconfirmed'])).toEqual([
      'partDocked/unconfirmed',
      'partDocked/unconfirmed/hold',
      'docked/unconfirmed',
      'docked/unconfirmed/hold',
    ]);
  });

  it('two chips in one group are OR', () => {
    expect(pass(['notOnDock', 'onDock'])).toHaveLength(combos.length);
  });

  it('On hold AND Confirmed finds held jobs that are confirmed', () => {
    expect(pass(['onHold', 'confirmed'])).toContain('docked/confirmedToday/hold');
    expect(pass(['onHold', 'confirmed']).every((n) => n.endsWith('/hold'))).toBe(true);
  });
});
