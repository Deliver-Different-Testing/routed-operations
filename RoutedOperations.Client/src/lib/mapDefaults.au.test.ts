import { describe, expect, it } from 'vitest';
import { AU_CENTRE, hereCountryHint, tenantMapCentre } from './mapDefaults';
import { urgentFieldsFor } from '../components/bulk-import/wizardState';

describe('AU tenant', () => {
  it('geocodes in Australia, not New Zealand', () => {
    expect(hereCountryHint('AU')).toBe('AUS');
    expect(hereCountryHint('au')).toBe('AUS');
    expect(hereCountryHint('NZ')).toBe('NZL');
    expect(hereCountryHint('US')).toBe('USA');
    expect(hereCountryHint(null, true)).toBe('USA');
    expect(hereCountryHint(null)).toBe('NZL');
  });

  it('centres the fallback pin on Sydney', () => {
    expect(tenantMapCentre(false, 'AU')).toEqual(AU_CENTRE);
  });

  it('asks for Suburb, State and Post Code as optional text, with no NZ suburb', () => {
    const fields = urgentFieldsFor(false, 'routed', true, false, undefined, false, false, true);
    const byKey = Object.fromEntries(fields.map((f) => [f.key, f]));

    expect(byKey.toSuburb).toBeUndefined();
    expect(byKey.toPostCode).toBeUndefined();
    expect(byKey.toCity).toMatchObject({ label: 'Suburb' });
    expect(byKey.toState).toMatchObject({ label: 'State' });
    expect(byKey.toZipCode).toMatchObject({ label: 'Post Code' });
    for (const k of ['toCity', 'toState', 'toZipCode']) expect(byKey[k].required).toBeFalsy();
  });

  it('leaves NZ asking for a required To Suburb', () => {
    const fields = urgentFieldsFor(false, 'routed', true);
    expect(fields.find((f) => f.key === 'toSuburb')?.required).toBe(true);
    expect(fields.find((f) => f.key === 'toCity')).toBeUndefined();
  });

  it('asks for optional From Suburb, State and Post Code on AU on-demand uploads', () => {
    const fields = urgentFieldsFor(false, 'onDemand', true, false, undefined, false, false, true);
    const byKey = Object.fromEntries(fields.map((f) => [f.key, f]));

    expect(byKey.fromSuburb).toBeUndefined();
    expect(byKey.fromPostCode).toBeUndefined();
    expect(byKey.fromCity).toMatchObject({ label: 'From Suburb' });
    expect(byKey.fromState).toMatchObject({ label: 'From State' });
    expect(byKey.fromZipCode).toMatchObject({ label: 'From Post Code' });
    for (const k of ['fromCity', 'fromState', 'fromZipCode']) expect(byKey[k].required).toBeFalsy();
    expect(byKey.speed).toBeDefined();
  });

  it('keeps NZ on-demand asking for From Suburb', () => {
    const fields = urgentFieldsFor(false, 'onDemand', true);
    expect(fields.find((f) => f.key === 'fromSuburb')).toBeDefined();
    expect(fields.find((f) => f.key === 'fromCity')).toBeUndefined();
  });
});
