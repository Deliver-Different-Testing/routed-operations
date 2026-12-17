import { describe, expect, it } from 'vitest';
import { depotOriginHeadline, pickupUseLabel, scheduleTotalsText } from './pickupGroupLabels';

// UC #1208: the panel called a no-collection sender filter "Pickup" while the
// Route tab hid it, so ops read a real setting as a false link.
describe('pickupUseLabel', () => {
  it('says no collection when the pickup group books none', () => {
    expect(pickupUseLabel(false)).toBe('Sender area (no collection)');
  });

  it('keeps Pickup when a collection is booked, or the server did not say', () => {
    expect(pickupUseLabel(true)).toBe('Pickup');
    expect(pickupUseLabel(undefined)).toBe('Pickup');
  });
});

describe('depotOriginHeadline', () => {
  it('names the sender area when no collection is booked', () => {
    expect(depotOriginHeadline('Hamilton', false, 'STD regional z1&2'))
      .toBe('From Hamilton, offered to senders in STD regional z1&2 (no collection booked)');
  });

  it('keeps the F24 lane-origin wording when there is no pickup group', () => {
    expect(depotOriginHeadline('Hamilton', false, null))
      .toBe('From Hamilton (lane origin, no collection booked)');
  });

  it('says only the depot when the chain books a collection', () => {
    expect(depotOriginHeadline('Hamilton', true, 'STD regional z1&2')).toBe('From Hamilton');
  });
});

describe('scheduleTotalsText', () => {
  it('says how many pickup schedules are only a sender area', () => {
    expect(scheduleTotalsText(0, 1, 1)).toBe('0 delivery schedules, 1 pickup schedule (1 of them sender area only, no collection)');
  });

  it('keeps the old wording when every pickup schedule books a collection', () => {
    expect(scheduleTotalsText(1, 1, 0)).toBe('1 delivery schedule, 1 pickup schedule');
  });
});
