import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  autoMatchColumn,
  effectiveNzPostCode,
  includedDepotBuckets,
  initialWizardState,
  nextPendingDepotIndex,
  parseMoney,
  urgentFieldsFor,
  wizardReducer,
  type DepotBucket,
  type UrgentField,
  type WizardState,
} from './wizardState';

// wizardState is a pure reducer + a couple of pure helpers. Every action,
// selector and helper is exercised here so downstream modal tests can focus
// on UI behaviour rather than state shape.

function makeClient(id: number, isUs = false) {
  return { id, code: `C${id}`, name: `Client ${id}`, isUsTenant: isUs };
}

describe('initialWizardState', () => {
  it('boots on step=newImport with an empty payload', () => {
    const s = initialWizardState();
    expect(s.step).toBe('newImport');
    expect(s.client).toBeNull();
    expect(s.file).toBeNull();
    expect(s.parsed).toBeNull();
    expect(s.importType).toBe('routed');
    expect(s.mapping).toEqual({});
    expect(s.selectedRegions.size).toBe(0);
    expect(s.depots).toEqual([]);
    expect(s.currentDepotIndex).toBe(0);
    expect(s.speedId).toBe(0);
    expect(s.scheduleId).toBeNull();
    expect(s.perDepotResults).toEqual([]);
  });

  it('defaults bookDate to a valid yyyy-MM-dd string', () => {
    expect(initialWizardState().bookDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  // #881: the default was cut from toISOString(), the UTC date, so before
  // 13:00 NZDT every NZ operator was offered TODAY as "tomorrow" and a file
  // with no Book Date booked for today.
  describe('default bookDate is the tenant\'s tomorrow, not the UTC one', () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    it('NZ tenant at 11:34 NZDT on 10 Nov gets 11 Nov', () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-11-10T11:34:00+13:00'));
      expect(initialWizardState('Pacific/Auckland').bookDate).toBe('2026-11-11');
      // The Windows name the Hub sends resolves the same way.
      expect(initialWizardState('New Zealand Standard Time').bookDate).toBe('2026-11-11');
    });

    it('US tenant at 20:00 PST on 10 Nov gets 11 Nov whatever the browser zone', () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-11-10T20:00:00-08:00'));
      expect(initialWizardState('America/Los_Angeles').bookDate).toBe('2026-11-11');
    });

    it('rolls over a month end', () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-11-30T09:00:00+13:00'));
      expect(initialWizardState('Pacific/Auckland').bookDate).toBe('2026-12-01');
    });

    it('RESET keeps the tenant zone', () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-11-10T11:34:00+13:00'));
      const s = initialWizardState('Pacific/Auckland');
      expect(wizardReducer({ ...s, bookDate: '2026-11-20' }, { type: 'RESET' }).bookDate).toBe('2026-11-11');
    });
  });
});

describe('wizardReducer - navigation + basics', () => {
  it('RESET returns a fresh initial state regardless of the incoming state', () => {
    const s: WizardState = { ...initialWizardState(), step: 'summary', client: makeClient(1) };
    const next = wizardReducer(s, { type: 'RESET' });
    expect(next.step).toBe('newImport');
    expect(next.client).toBeNull();
  });

  it('GOTO transitions the step', () => {
    const s = initialWizardState();
    const next = wizardReducer(s, { type: 'GOTO', step: 'mapColumns' });
    expect(next.step).toBe('mapColumns');
  });

  it('unknown action falls through to default and returns state unchanged', () => {
    const s = initialWizardState();
    const next = wizardReducer(s, { type: 'UNKNOWN' } as any);
    expect(next).toBe(s);
  });
});

describe('wizardReducer - SET_CLIENT wipe semantics', () => {
  it('first-time client selection keeps other state intact', () => {
    const s: WizardState = {
      ...initialWizardState(),
      mapping: { jobNumber: 'JOB' },
      file: new File(['x'], 'x.csv'),
    };
    const next = wizardReducer(s, { type: 'SET_CLIENT', client: makeClient(1) });
    expect(next.client?.id).toBe(1);
    expect(next.mapping).toEqual({ jobNumber: 'JOB' });
    expect(next.file).not.toBeNull();
  });

  it('same-id re-selection is a no-op refresh', () => {
    const s: WizardState = {
      ...initialWizardState(),
      client: makeClient(1),
      mapping: { jobNumber: 'JOB' },
    };
    const next = wizardReducer(s, { type: 'SET_CLIENT', client: makeClient(1) });
    expect(next.mapping).toEqual({ jobNumber: 'JOB' });
  });

  it('switching client wipes previous state entirely', () => {
    const s: WizardState = {
      ...initialWizardState(),
      client: makeClient(1),
      mapping: { jobNumber: 'JOB' },
      file: new File(['x'], 'x.csv'),
      speedId: 5,
    };
    const next = wizardReducer(s, { type: 'SET_CLIENT', client: makeClient(2) });
    expect(next.client?.id).toBe(2);
    expect(next.mapping).toEqual({});
    expect(next.file).toBeNull();
    expect(next.speedId).toBe(0);
  });

  it('clearing client (setting null) after having one keeps state', () => {
    const s: WizardState = { ...initialWizardState(), client: makeClient(1) };
    const next = wizardReducer(s, { type: 'SET_CLIENT', client: null });
    expect(next.client).toBeNull();
  });
});

describe('wizardReducer - primitive setters', () => {
  it('SET_FILE writes the file', () => {
    const f = new File(['x'], 'x.csv');
    const next = wizardReducer(initialWizardState(), { type: 'SET_FILE', file: f });
    expect(next.file).toBe(f);
  });

  it('SET_IMPORT_TYPE switches routed <-> onDemand', () => {
    const s1 = wizardReducer(initialWizardState(), { type: 'SET_IMPORT_TYPE', importType: 'onDemand' });
    expect(s1.importType).toBe('onDemand');
    const s2 = wizardReducer(s1, { type: 'SET_IMPORT_TYPE', importType: 'routed' });
    expect(s2.importType).toBe('routed');
  });

  it('SET_PARSED stores the parsed file', () => {
    const parsed = { headers: ['A'], rows: [{ A: '1' }] };
    const next = wizardReducer(initialWizardState(), { type: 'SET_PARSED', parsed });
    expect(next.parsed).toBe(parsed);
  });

  it('SET_MAPPING replaces the mapping wholesale', () => {
    const s = { ...initialWizardState(), mapping: { a: '1' } };
    const next = wizardReducer(s, { type: 'SET_MAPPING', mapping: { b: '2' } });
    expect(next.mapping).toEqual({ b: '2' });
  });

  it('PATCH_MAPPING merges the field into existing mapping', () => {
    const s = { ...initialWizardState(), mapping: { a: '1' } };
    const next = wizardReducer(s, { type: 'PATCH_MAPPING', field: 'b', column: '2' });
    expect(next.mapping).toEqual({ a: '1', b: '2' });
  });

  it('SET_OPTIONS merges partial options', () => {
    const s = initialWizardState();
    const next = wizardReducer(s, {
      type: 'SET_OPTIONS',
      options: { overrideFromContact: 'Bob' },
    });
    expect(next.options.overrideFromContact).toBe('Bob');
    // other options preserved
    expect(next.options.stopType).toBe('mapped');
  });

  it('SET_FIXED_ZIP records the bad -> corrected mapping', () => {
    const s = initialWizardState();
    const next = wizardReducer(s, { type: 'SET_FIXED_ZIP', badZip: '02110', corrected: '02111' });
    expect(next.fixedZips['02110']).toBe('02111');
  });

  // NZ suburb names repeat (two Newtons), so the picked tucSuburb id is kept
  // with the fix; a later fix without an id must not leave a stale one.
  it('SET_FIXED_ZIP keeps the picked suburb id and clears it on a fix without one', () => {
    const s = initialWizardState();
    const picked = wizardReducer(s, { type: 'SET_FIXED_ZIP', badZip: 'nuton|1010', corrected: 'Newton', suburbId: 6 });
    expect(picked.fixedSuburbIds['nuton|1010']).toBe(6);
    const cleared = wizardReducer(picked, { type: 'SET_FIXED_ZIP', badZip: 'nuton|1010', corrected: '' });
    expect(cleared.fixedSuburbIds['nuton|1010']).toBeUndefined();
  });

  it('SET_FIXED_ADDRESS records coords keyed by row index', () => {
    const s = initialWizardState();
    const next = wizardReducer(s, {
      type: 'SET_FIXED_ADDRESS',
      rowIndex: 3,
      coords: { lat: 1, lng: 2 },
    });
    expect(next.fixedAddresses[3]).toEqual({ lat: 1, lng: 2 });
  });

  it('SET_FIXED_FROM_ADDRESS records origin coords keyed by row index', () => {
    const s = initialWizardState();
    const next = wizardReducer(s, {
      type: 'SET_FIXED_FROM_ADDRESS',
      rowIndex: 5,
      coords: { lat: 10, lng: 20 },
    });
    expect(next.fixedFromAddresses[5]).toEqual({ lat: 10, lng: 20 });
  });

  it('SET_SELECTED_REGIONS replaces the set', () => {
    const s = initialWizardState();
    const next = wizardReducer(s, { type: 'SET_SELECTED_REGIONS', regions: new Set(['1', '2']) });
    expect([...next.selectedRegions]).toEqual(['1', '2']);
  });

  it('TOGGLE_REGION adds when absent, removes when present', () => {
    let s = initialWizardState();
    s = wizardReducer(s, { type: 'TOGGLE_REGION', region: '1' });
    expect(s.selectedRegions.has('1')).toBe(true);
    s = wizardReducer(s, { type: 'TOGGLE_REGION', region: '1' });
    expect(s.selectedRegions.has('1')).toBe(false);
    s = wizardReducer(s, { type: 'TOGGLE_REGION', region: '2' });
    expect(s.selectedRegions.has('2')).toBe(true);
  });

  it('SET_RBD_DATE stores the date value (or null)', () => {
    const s = initialWizardState();
    const next = wizardReducer(s, { type: 'SET_RBD_DATE', date: '2026-01-01' });
    expect(next.rateByDistanceDate).toBe('2026-01-01');
    const clear = wizardReducer(next, { type: 'SET_RBD_DATE', date: null });
    expect(clear.rateByDistanceDate).toBeNull();
  });

  it('SET_CLIENT_SETTINGS stores or clears settings', () => {
    const settings = { id: 1 } as any;
    const s = wizardReducer(initialWizardState(), { type: 'SET_CLIENT_SETTINGS', settings });
    expect(s.clientSettings).toBe(settings);
    const cleared = wizardReducer(s, { type: 'SET_CLIENT_SETTINGS', settings: null });
    expect(cleared.clientSettings).toBeNull();
  });

  it('SET_BOOK_DATE / SET_BOOK_TIME / SET_SPEED_ID / SET_SCHEDULE_ID', () => {
    let s = wizardReducer(initialWizardState(), { type: 'SET_BOOK_DATE', date: '2026-06-01' });
    expect(s.bookDate).toBe('2026-06-01');
    s = wizardReducer(s, { type: 'SET_BOOK_TIME', time: '12:34' });
    expect(s.bookTime).toBe('12:34');
    s = wizardReducer(s, { type: 'SET_SPEED_ID', speedId: 7 });
    expect(s.speedId).toBe(7);
    s = wizardReducer(s, { type: 'SET_SCHEDULE_ID', scheduleId: 9 });
    expect(s.scheduleId).toBe(9);
    s = wizardReducer(s, { type: 'SET_SCHEDULE_ID', scheduleId: null });
    expect(s.scheduleId).toBeNull();
  });

  it('SET_ON_HOLD / SET_NATIONWIDE_DOC edit nested options only', () => {
    let s = wizardReducer(initialWizardState(), { type: 'SET_ON_HOLD', value: true });
    expect(s.options.onHold).toBe(true);
    expect(s.options.nationwideDoc).toBe(false);
    s = wizardReducer(s, { type: 'SET_NATIONWIDE_DOC', value: true });
    expect(s.options.nationwideDoc).toBe(true);
    expect(s.options.onHold).toBe(true);
  });

  it('SET_DEPOTS / SET_CURRENT_DEPOT / ADD/RESET_PER_DEPOT_RESULT', () => {
    let s = wizardReducer(initialWizardState(), {
      type: 'SET_DEPOTS',
      depots: [{ depotId: 1, depotName: 'A', jobIndexes: [0] }],
    });
    expect(s.depots).toHaveLength(1);
    s = wizardReducer(s, { type: 'SET_CURRENT_DEPOT', index: 3 });
    expect(s.currentDepotIndex).toBe(3);
    s = wizardReducer(s, {
      type: 'ADD_PER_DEPOT_RESULT',
      result: { depotId: 1, imported: 5, failed: 1 },
    });
    expect(s.perDepotResults).toHaveLength(1);
    s = wizardReducer(s, {
      type: 'ADD_PER_DEPOT_RESULT',
      result: { depotId: 2, imported: 3, failed: 0 },
    });
    expect(s.perDepotResults).toHaveLength(2);
    s = wizardReducer(s, { type: 'RESET_PER_DEPOT_RESULTS' });
    expect(s.perDepotResults).toEqual([]);
  });
});

describe('wizardReducer - Batch D export + postcode fixes', () => {
  // A suburb the map suggests replaces the operator's pick, so the picked
  // tucSuburb id must go too, or the select shows the old pick.
  it('an accepted suburb suggestion drops the picked suburb id for that key', () => {
    let s = wizardReducer(initialWizardState(), { type: 'SET_FIXED_ZIP', badZip: 'nuton|1010', corrected: 'Newton', suburbId: 6 });
    s = wizardReducer(s, {
      type: 'ADD_GEOCODE_SUGGESTION', key: 'sub:1',
      suggestion: { kind: 'suburb', rowIndex: 1, sheet: 'Nuton', map: 'Grafton', zipKey: 'nuton|1010', decision: 'pending' },
    });
    s = wizardReducer(s, { type: 'DECIDE_SUGGESTION', key: 'sub:1', decision: 'accept' });
    expect(s.fixedZips['nuton|1010']).toBe('Grafton');
    expect(s.fixedSuburbIds['nuton|1010']).toBeUndefined();
  });

  // #332: the map's value is used only once the operator accepts it, and
  // keeping the sheet value takes an earlier accept back out.
  it('a geocode suggestion reaches fixedPostCodes / fixedZips only when accepted', () => {
    let s = wizardReducer(initialWizardState(), {
      type: 'ADD_GEOCODE_SUGGESTION', key: 'pc:1',
      suggestion: { kind: 'postCode', rowIndex: 1, sheet: '0614', map: '1062', decision: 'pending' },
    });
    s = wizardReducer(s, {
      type: 'ADD_GEOCODE_SUGGESTION', key: 'sub:1',
      suggestion: { kind: 'suburb', rowIndex: 1, sheet: 'Ponsonbie', map: 'Ponsonby', zipKey: 'ponsonbie|1011', decision: 'pending' },
    });
    expect(s.fixedPostCodes).toEqual({});
    expect(s.fixedZips).toEqual({});

    s = wizardReducer(s, { type: 'DECIDE_SUGGESTION', key: 'pc:1', decision: 'accept' });
    s = wizardReducer(s, { type: 'DECIDE_SUGGESTION', key: 'sub:1', decision: 'accept' });
    expect(s.fixedPostCodes).toEqual({ 1: '1062' });
    expect(s.fixedZips).toEqual({ 'ponsonbie|1011': 'Ponsonby' });

    s = wizardReducer(s, { type: 'DECIDE_SUGGESTION', key: 'pc:1', decision: 'keep' });
    s = wizardReducer(s, { type: 'DECIDE_SUGGESTION', key: 'sub:1', decision: 'keep' });
    expect(s.fixedPostCodes).toEqual({});
    expect(s.fixedZips).toEqual({});

    // Re-geocoding on Back / Next must not wipe the decision.
    s = wizardReducer(s, {
      type: 'ADD_GEOCODE_SUGGESTION', key: 'pc:1',
      suggestion: { kind: 'postCode', rowIndex: 1, sheet: '0614', map: '1062', decision: 'pending' },
    });
    expect(s.geocodeSuggestions['pc:1'].decision).toBe('keep');
  });

  it('SET_KMRATED keeps the source row per km-rated row, null when not given', () => {
    const rows = [{}, {}] as any;
    let s = wizardReducer(initialWizardState(), { type: 'SET_KMRATED', rows, sourceRows: [4, null] });
    expect(s.kmRatedSourceRows).toEqual([4, null]);
    s = wizardReducer(s, { type: 'SET_KMRATED', rows });
    expect(s.kmRatedSourceRows).toEqual([null, null]);
  });
});

describe('wizardReducer - km-rated flow', () => {
  it('SET_KMRATED stores rows and pre-ticks every one by default', () => {
    const rows = [{}, {}, {}] as any[];
    const s = wizardReducer(initialWizardState(), { type: 'SET_KMRATED', rows });
    expect(s.kmRatedRows).toEqual(rows);
    expect(s.kmRatedSelected.size).toBe(3);
  });

  it('SET_KMRATED leaves rows the server could not rate unticked, so they are not booked unpriced by default', () => {
    const rows = [{ amount: 42 }, { amount: null, errorMessage: 'No rate for Same Day to 64030' }, {}] as any[];
    const s = wizardReducer(initialWizardState(), { type: 'SET_KMRATED', rows });
    expect([...s.kmRatedSelected].sort()).toEqual([0, 2]);
  });

  it('TOGGLE_KMRATED_ROW flips selection', () => {
    let s = wizardReducer(initialWizardState(), { type: 'SET_KMRATED', rows: [{}, {}] as any });
    s = wizardReducer(s, { type: 'TOGGLE_KMRATED_ROW', index: 0 });
    expect(s.kmRatedSelected.has(0)).toBe(false);
    s = wizardReducer(s, { type: 'TOGGLE_KMRATED_ROW', index: 0 });
    expect(s.kmRatedSelected.has(0)).toBe(true);
  });

  it('SET_ALL_KMRATED_SELECTED true re-ticks all, false empties', () => {
    let s = wizardReducer(initialWizardState(), { type: 'SET_KMRATED', rows: [{}, {}, {}] as any });
    s = wizardReducer(s, { type: 'SET_ALL_KMRATED_SELECTED', selected: false });
    expect(s.kmRatedSelected.size).toBe(0);
    s = wizardReducer(s, { type: 'SET_ALL_KMRATED_SELECTED', selected: true });
    expect(s.kmRatedSelected.size).toBe(3);
  });

  it('SET_ALL_KMRATED_SELECTED true keeps rows with an errorMessage unticked, so "Toggle all" cannot book unpriced US rows', () => {
    const rows = [{ amount: 42 }, { amount: null, errorMessage: 'No rate for Same Day to 64030' }] as any[];
    let s = wizardReducer(initialWizardState(), { type: 'SET_KMRATED', rows });
    s = wizardReducer(s, { type: 'SET_ALL_KMRATED_SELECTED', selected: false });
    s = wizardReducer(s, { type: 'SET_ALL_KMRATED_SELECTED', selected: true });
    expect([...s.kmRatedSelected]).toEqual([0]);
  });

  it('SET_KMRATED_CONFIRMED toggles the flag', () => {
    const s = wizardReducer(initialWizardState(), { type: 'SET_KMRATED_CONFIRMED', value: true });
    expect(s.kmRatedConfirmed).toBe(true);
  });

  it('SET_FAILED_IMPORT_JOBS replaces the failed list', () => {
    const jobs = [{ jobNumber: 'A' }, { jobNumber: 'B' }] as any;
    const s = wizardReducer(initialWizardState(), { type: 'SET_FAILED_IMPORT_JOBS', jobs });
    expect(s.failedImportJobs).toEqual(jobs);
  });

  it('SET_PICKUP_JOB stores or clears the pickup payload', () => {
    const payload = { pickupJob: { time: '2026-01-01T00:00' } } as any;
    let s = wizardReducer(initialWizardState(), { type: 'SET_PICKUP_JOB', payload });
    expect(s.pickupJobPayload).toBe(payload);
    s = wizardReducer(s, { type: 'SET_PICKUP_JOB', payload: null });
    expect(s.pickupJobPayload).toBeNull();
  });

  it('APPLY_TEMPLATE overwrites mapping + stamps templateId onto options', () => {
    const s = wizardReducer(initialWizardState(), {
      type: 'APPLY_TEMPLATE',
      templateId: 7,
      mapping: { toAddress: 'Address' },
    });
    expect(s.mapping).toEqual({ toAddress: 'Address' });
    expect(s.options.templateId).toBe(7);
  });
});

describe('urgentFieldsFor', () => {
  it.each(['onDemand', 'routed'] as const)('AU %s asks for a required Vehicle column', (jobType) => {
    const vehicle = urgentFieldsFor(false, jobType, false, false, undefined, false, false, true).find((f) => f.key === 'vehicle');
    expect(vehicle?.required).toBe(true);
  });

  it('AU on-demand offers optional Base, Fuel and Driver Pay columns; routed, NZ and US do not', () => {
    const keys = (fields: { key: string }[]) => fields.map((f) => f.key);
    const au = urgentFieldsFor(false, 'onDemand', false, false, undefined, false, false, true);
    for (const key of ['base', 'fuel', 'driverPay']) {
      expect(au.find((f) => f.key === key)?.required).toBeFalsy();
      expect(keys(au)).toContain(key);
      expect(keys(urgentFieldsFor(false, 'routed', false, false, undefined, false, false, true))).not.toContain(key);
      expect(keys(urgentFieldsFor(false, 'onDemand', false))).not.toContain(key);
      expect(keys(urgentFieldsFor(true, 'onDemand', false))).not.toContain(key);
    }
  });

  it('NZ has no Vehicle column', () => {
    expect(urgentFieldsFor(false, 'onDemand', false).find((f) => f.key === 'vehicle')).toBeUndefined();
    expect(urgentFieldsFor(false, 'routed', false).find((f) => f.key === 'vehicle')).toBeUndefined();
  });

  // UC-1171: a US file may name the vehicle; a blank or unmapped one takes the booking page's default.
  it.each(['onDemand', 'routed'] as const)('US %s offers an optional Vehicle column', (jobType) => {
    const vehicle = urgentFieldsFor(true, jobType, false).find((f) => f.key === 'vehicle');
    expect(vehicle).toBeDefined();
    expect(vehicle?.required).toBeFalsy();
    expect(vehicle?.aliases).not.toContain('Size');
  });

  it('NZ routed without autogen requires Job Number + To Address + To Contact + To Contact Phone', () => {
    const fields = urgentFieldsFor(false, 'routed', false);
    const requiredKeys = fields.filter((f) => f.required).map((f) => f.key);
    expect(requiredKeys).toContain('jobNumber');
    expect(requiredKeys).toContain('toAddress');
    expect(requiredKeys).toContain('toContact');
    expect(requiredKeys).toContain('toContactPhone');
  });

  it('autogenerate removes Job Number entirely from the field list', () => {
    const fields = urgentFieldsFor(false, 'routed', true);
    expect(fields.find((f) => f.key === 'jobNumber')).toBeUndefined();
  });

  it('on-demand exposes bookDate + bookTime', () => {
    const fields = urgentFieldsFor(false, 'onDemand', false);
    const keys = fields.map((f) => f.key);
    expect(keys).toContain('bookDate');
    expect(keys).toContain('bookTime');
  });

  it('NZ on-demand exposes fromSuburb + fromPostCode', () => {
    const fields = urgentFieldsFor(false, 'onDemand', false);
    const keys = fields.map((f) => f.key);
    expect(keys).toContain('fromSuburb');
    expect(keys).toContain('fromPostCode');
  });

  it('US routed with routeStartsFromClientSite exposes from* fields', () => {
    const fields = urgentFieldsFor(true, 'routed', false, true);
    const keys = fields.map((f) => f.key);
    expect(keys).toContain('fromAddress');
    expect(keys).toContain('fromCity');
    expect(keys).toContain('fromState');
    expect(keys).toContain('fromZipCode');
  });

  it('US routed without routeStartsFromClientSite hides from* address fields', () => {
    const fields = urgentFieldsFor(true, 'routed', false, false);
    const keys = fields.map((f) => f.key);
    expect(keys).not.toContain('fromAddress');
    expect(keys).not.toContain('fromCity');
  });

  it('US on-demand exposes stop type toggle', () => {
    const fields = urgentFieldsFor(true, 'onDemand', false);
    const keys = fields.map((f) => f.key);
    expect(keys).toContain('stopType');
  });

  it('NZ tenant does not expose zip / state / stopType field', () => {
    const fields = urgentFieldsFor(false, 'routed', false);
    const keys = fields.map((f) => f.key);
    expect(keys).not.toContain('toZipCode');
    expect(keys).not.toContain('toState');
    expect(keys).not.toContain('stopType');
  });

  it('client overrides mark refA / refB required and prefix message into label', () => {
    const fields = urgentFieldsFor(false, 'routed', true, false, {
      referenceAMandatory: true,
      referenceAMessage: 'PO Number',
      referenceBMandatory: false,
      referenceBMessage: null,
    });
    const refA = fields.find((f) => f.key === 'clientRefA')!;
    const refB = fields.find((f) => f.key === 'clientRefB')!;
    expect(refA.required).toBe(true);
    expect(refA.label).toBe('Ref A (PO Number)');
    expect(refB.required).toBe(false);
    expect(refB.label).toBe('Ref B');
  });

  it('stockSizeOverridden hides length/width/height/weight rows', () => {
    const fields = urgentFieldsFor(false, 'routed', true, false, undefined, true);
    const keys = fields.map((f) => f.key);
    expect(keys).not.toContain('length');
    expect(keys).not.toContain('weight');
  });
});

describe('autoMatchColumn', () => {
  const field = (key: string, label: string, aliases: string[] = []): UrgentField => ({
    key,
    label,
    aliases,
    showFor: 'both',
  });

  it('exact match on the field key wins', () => {
    expect(autoMatchColumn(field('toAddress', 'To Address'), ['ToAddress', 'Something'])).toBe(
      'ToAddress'
    );
  });

  it('exact match on the stripped key (to/from prefix removed)', () => {
    expect(autoMatchColumn(field('toContact', 'To Contact'), ['Contact'])).toBe('Contact');
  });

  it('exact match on an alias', () => {
    expect(
      autoMatchColumn(field('toContact', 'To Contact', ['Recipient']), ['Recipient'])
    ).toBe('Recipient');
  });

  it('longest alias wins to avoid short-alias hijack', () => {
    // toContactPhone has a longer alias `contactphone` that should beat
    // toContact's shorter `contact` for a header of `ContactPhone`.
    const f = field('toContactPhone', 'To Contact Phone', ['Contact Phone']);
    expect(autoMatchColumn(f, ['ContactPhone'])).toBe('ContactPhone');
  });

  it('startsWith match aligns on from/to prefixes', () => {
    // Header `PickupAddressLine1` shares the `pickupaddress` prefix with
    // the alias `Pickup Address` (both from-prefixed) so startsWith fires.
    expect(
      autoMatchColumn(field('fromAddress', 'From Address', ['Pickup Address']), ['PickupAddressLine1'])
    ).toBe('PickupAddressLine1');
  });

  it('substring match with min length 3 (short aliases like H/W never match)', () => {
    const f = field('height', 'Height', ['H']);
    expect(autoMatchColumn(f, ['Contact'])).toBe('');
  });

  it('from-prefixed field will not match a to-prefixed header', () => {
    const f = field('fromAddress', 'From Address', ['Pickup']);
    // 'DeliveryAddress' has a to-prefix ("delivery"), fromAddress has from-prefix,
    // so prefix-guard blocks the substring match.
    expect(autoMatchColumn(f, ['DeliveryAddress'])).toBe('');
  });

  it('neutral field (no from/to prefix on key) accepts either header side', () => {
    const f = field('weight', 'Weight', ['Wgt']);
    expect(autoMatchColumn(f, ['Weight'])).toBe('Weight');
  });

  it('empty customer columns returns empty string', () => {
    expect(autoMatchColumn(field('foo', 'Foo'), [])).toBe('');
  });

  it('no match returns empty string', () => {
    expect(autoMatchColumn(field('foo', 'Foo', ['Bar']), ['Baz'])).toBe('');
  });
});

// Tester report 2026-09-22: Back from the schedule picker re-ticked every
// depot, reset the cursor to depot 1 (risking a double import) and the next
// depot opened with the previous depot's service + schedule.
describe('wizardReducer - per-depot loop', () => {
  const buckets: DepotBucket[] = [
    { depotId: 1, depotName: 'Auckland', jobIndexes: [0, 1] },
    { depotId: 2, depotName: 'Christchurch', jobIndexes: [2] },
    { depotId: 3, depotName: 'Wellington', jobIndexes: [3] },
    { depotId: 0, depotName: 'Unmatched', jobIndexes: [4] },
  ];

  function seeded(): WizardState {
    return wizardReducer(initialWizardState(), { type: 'SEED_DEPOTS', depots: buckets });
  }

  it('SEED_DEPOTS pre-ticks every real depot on first load, never Unmatched', () => {
    const s = seeded();
    expect([...s.selectedRegions].sort()).toEqual(['1', '2', '3']);
    expect(s.depots).toBe(buckets);
  });

  it('SEED_DEPOTS on re-entry (Back then Next) keeps the operator unticks', () => {
    let s = seeded();
    s = wizardReducer(s, { type: 'TOGGLE_REGION', region: '2' });
    s = wizardReducer(s, { type: 'SEED_DEPOTS', depots: buckets });
    expect([...s.selectedRegions].sort()).toEqual(['1', '3']);
  });

  it('SEED_DEPOTS ticks newly appearing depots and prunes vanished ones', () => {
    let s = wizardReducer(initialWizardState(), {
      type: 'SEED_DEPOTS',
      depots: [{ depotId: 0, depotName: 'Unmatched', jobIndexes: [0] }],
    });
    expect(s.selectedRegions.size).toBe(0);
    // Depot lookup arrives: Auckland replaces Unmatched and is pre-ticked.
    s = wizardReducer(s, {
      type: 'SEED_DEPOTS',
      depots: [{ depotId: 1, depotName: 'Auckland', jobIndexes: [0] }],
    });
    expect([...s.selectedRegions]).toEqual(['1']);
    s = wizardReducer(s, {
      type: 'SEED_DEPOTS',
      depots: [{ depotId: 2, depotName: 'Christchurch', jobIndexes: [0] }],
    });
    expect([...s.selectedRegions]).toEqual(['2']);
  });

  it('SEED_DEPOTS never ticks a no-service depot', () => {
    const s = wizardReducer(initialWizardState(), {
      type: 'SEED_DEPOTS',
      depots: [
        { depotId: 1, depotName: 'Auckland', jobIndexes: [0] },
        { depotId: 9, depotName: 'Air NZ Cargo', jobIndexes: [1], noService: true },
      ],
    });
    expect([...s.selectedRegions]).toEqual(['1']);
    expect(includedDepotBuckets(s).map((b) => b.depotId)).toEqual([1]);
  });

  it('completed depots are skipped so Back then Next cannot import them twice', () => {
    let s = seeded();
    s = wizardReducer(s, { type: 'START_PENDING_DEPOT' });
    expect(s.currentDepotIndex).toBe(0);
    s = wizardReducer(s, { type: 'MARK_DEPOT_DONE', depotId: 1 });
    // Operator goes Back to Select Depots and Next again.
    s = wizardReducer(s, { type: 'SEED_DEPOTS', depots: buckets });
    expect(s.selectedRegions.has('1')).toBe(true);
    s = wizardReducer(s, { type: 'START_PENDING_DEPOT' });
    expect(includedDepotBuckets(s)[s.currentDepotIndex].depotId).toBe(2);
    s = wizardReducer(s, { type: 'MARK_DEPOT_DONE', depotId: 2 });
    expect(nextPendingDepotIndex(s, 0)).toBe(2);
    s = wizardReducer(s, { type: 'MARK_DEPOT_DONE', depotId: 3 });
    expect(nextPendingDepotIndex(s, 0)).toBe(-1);
  });

  it('SET_CURRENT_DEPOT clears service, schedule and time but keeps bookDate', () => {
    let s = seeded();
    s = wizardReducer(s, { type: 'SET_BOOK_DATE', date: '2026-09-29' });
    s = wizardReducer(s, { type: 'SET_SPEED_ID', speedId: 95 });
    s = wizardReducer(s, { type: 'SET_SCHEDULE_ID', scheduleId: 12 });
    s = wizardReducer(s, { type: 'SET_BOOK_TIME', time: '12:00' });
    s = wizardReducer(s, { type: 'SET_CURRENT_DEPOT', index: 1 });
    expect(s.currentDepotIndex).toBe(1);
    expect(s.speedId).toBe(0);
    expect(s.scheduleId).toBeNull();
    expect(s.bookTime).toBe('');
    expect(s.bookDate).toBe('2026-09-29');
  });

  it('RESET clears completed depots', () => {
    let s = wizardReducer(seeded(), { type: 'MARK_DEPOT_DONE', depotId: 1 });
    s = wizardReducer(s, { type: 'RESET' });
    expect(s.completedDepotIds.size).toBe(0);
  });
});

// The server rejects the whole batch with "From Contact is required (map a
// column or set the Override From Contact batch option)." on every row, so
// the wizard has to stop the operator at the mapping step rather than four
// steps later at the import. Urgent staging 2026-10-29.
describe('From Contact is required', () => {
  it('marks fromContact required on both tenants and both import types', () => {
    for (const isUs of [false, true]) {
      for (const jobType of ['routed', 'onDemand'] as const) {
        const field = urgentFieldsFor(isUs, jobType, false).find((f) => f.key === 'fromContact');
        expect(field, `${isUs ? 'US' : 'NZ'} / ${jobType}`).toBeDefined();
        expect(field!.required, `${isUs ? 'US' : 'NZ'} / ${jobType}`).toBe(true);
      }
    }
  });
});

describe('importError', () => {
  it('starts clear, holds the server reason, and can be cleared again', () => {
    let s = initialWizardState();
    expect(s.importError).toBeNull();
    s = wizardReducer(s, {
      type: 'SET_IMPORT_ERROR',
      message: 'These job number(s) already exist for this date: WN1,WN2',
    });
    expect(s.importError).toContain('already exist');
    s = wizardReducer(s, { type: 'SET_IMPORT_ERROR', message: null });
    expect(s.importError).toBeNull();
  });
});

// #332 round 4 (Steve 26 Nov): which postcode NZ depot grouping tries instead
// of the sheet's. Untouched (pending) falls back to the map postcode only when
// the sheet postcode matches no depot; Keep sheet never does; Accept always does.
describe('effectiveNzPostCode', () => {
  const sg = (decision: 'pending' | 'accept' | 'keep') =>
    ({ kind: 'postCode' as const, rowIndex: 0, sheet: '0614', map: '1062', decision });

  it('pending + sheet postcode has no depot -> map postcode', () => {
    expect(effectiveNzPostCode(false, undefined, sg('pending'))).toBe('1062');
  });
  it('pending + sheet postcode has a depot -> sheet stands', () => {
    expect(effectiveNzPostCode(true, undefined, sg('pending'))).toBeNull();
  });
  it('keep -> sheet stands, depot or not', () => {
    expect(effectiveNzPostCode(false, undefined, sg('keep'))).toBeNull();
    expect(effectiveNzPostCode(true, undefined, sg('keep'))).toBeNull();
  });
  it('accept -> accepted postcode, even when the sheet has a depot', () => {
    expect(effectiveNzPostCode(true, '1062', sg('accept'))).toBe('1062');
    expect(effectiveNzPostCode(false, '1062', sg('accept'))).toBe('1062');
  });
  it('no suggestion, or a suburb suggestion -> sheet stands', () => {
    expect(effectiveNzPostCode(false, undefined, undefined)).toBeNull();
    expect(effectiveNzPostCode(false, undefined, { ...sg('pending'), kind: 'suburb' })).toBeNull();
  });
});

// #332 round 4 review: row-keyed suggestions must not survive a new file or a
// changed mapping, because a pending postcode suggestion now moves a row.
describe('wizardReducer - stale #332 suggestions', () => {
  const withSuggestion = (): WizardState => ({
    ...initialWizardState(),
    mapping: { toPostCode: 'Postcode' },
    geocodeSuggestions: {
      'pc:0': { kind: 'postCode', rowIndex: 0, sheet: '0614', map: '1062', decision: 'pending' },
    },
    fixedPostCodes: { 0: '1062' },
  });

  it('SET_PARSED drops suggestions and accepted postcodes', () => {
    const next = wizardReducer(withSuggestion(), { type: 'SET_PARSED', parsed: { headers: [], rows: [] } });
    expect(next.geocodeSuggestions).toEqual({});
    expect(next.fixedPostCodes).toEqual({});
  });

  it('SET_MAPPING with the same mapping keeps them, a changed one drops them', () => {
    const same = wizardReducer(withSuggestion(), { type: 'SET_MAPPING', mapping: { toPostCode: 'Postcode' } });
    expect(Object.keys(same.geocodeSuggestions)).toEqual(['pc:0']);
    expect(same.fixedPostCodes).toEqual({ 0: '1062' });
    const changed = wizardReducer(withSuggestion(), { type: 'SET_MAPPING', mapping: { toPostCode: 'PC' } });
    expect(changed.geocodeSuggestions).toEqual({});
    expect(changed.fixedPostCodes).toEqual({});
  });

  it('PATCH_MAPPING to the same column keeps them, a new column drops them', () => {
    const same = wizardReducer(withSuggestion(), { type: 'PATCH_MAPPING', field: 'toPostCode', column: 'Postcode' });
    expect(Object.keys(same.geocodeSuggestions)).toEqual(['pc:0']);
    const changed = wizardReducer(withSuggestion(), { type: 'PATCH_MAPPING', field: 'toPostCode', column: 'PC' });
    expect(changed.geocodeSuggestions).toEqual({});
    expect(changed.fixedPostCodes).toEqual({});
  });

  it('a replaced postcode suggestion drops the earlier Accept', () => {
    const next = wizardReducer(withSuggestion(), {
      type: 'ADD_GEOCODE_SUGGESTION',
      key: 'pc:0',
      suggestion: { kind: 'postCode', rowIndex: 0, sheet: '0614', map: '1063', decision: 'pending' },
    });
    expect(next.geocodeSuggestions['pc:0'].map).toBe('1063');
    expect(next.fixedPostCodes).toEqual({});
  });
});

describe('parseMoney', () => {
  it.each([
    ['45', 45],
    ['$45.00', 45],
    ['1,250.50', 1250.5],
    [' $ 1,200 ', 1200],
  ])('reads %s as %d', (raw, expected) => {
    expect(parseMoney(raw)).toBe(expected);
  });

  it.each([null, '', '   ', 'abc', '12kg'])('reads %s as no value', (raw) => {
    expect(parseMoney(raw as string | null)).toBeNull();
  });
});
