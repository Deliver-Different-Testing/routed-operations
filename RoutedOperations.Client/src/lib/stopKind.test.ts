import { describe, expect, it } from 'vitest';
import {
  classifyStopKind, classifyStopKinds, findHubs, stopKindOf, stopPoint, stopPostcode,
  type StopKindJobShape,
} from './stopKind';

// Part 4 R1 / DESIGN 3.1. Why it matters: Cheetah bulk jobs all carry both
// pickup and delivery coordinates, so a rule that only looks at which
// coordinates exist would draw two pins for every job. The hub test is what
// keeps 203 of 204 Cheetah jobs as plain deliveries and turns a customer
// home -> depot job into a pickup at the customer's home.

const HUB = { lat: 41.881, lng: -87.623 };          // depot
const HOME_A = { lat: 41.95, lng: -87.70 };          // customer
const HOME_B = { lat: 41.80, lng: -87.60 };          // another customer

let nextId = 1;
const job = (
  from: { lat: number; lng: number } | null,
  to: { lat: number; lng: number } | null,
  over: Partial<StopKindJobShape> = {},
): StopKindJobShape => ({
  bulkJobId: nextId++,
  pickUpLatitude: from ? String(from.lat) : null,
  pickUpLongitude: from ? String(from.lng) : null,
  deliveryLatitude: to ? String(to.lat) : null,
  deliveryLongitude: to ? String(to.lng) : null,
  fromPostCode: 60601,
  toPostCode: 60640,
  ...over,
});

/** Three ordinary depot -> customer jobs make the depot a hub. */
const depotDay = () => [job(HUB, HOME_A), job(HUB, HOME_B), job(HUB, HOME_A)];

describe('findHubs', () => {
  it('a pickup point shared by 3 or more jobs is a hub; 2 is not', () => {
    expect(findHubs(depotDay())).toHaveLength(1);
    expect(findHubs([job(HUB, HOME_A), job(HUB, HOME_B)])).toHaveLength(0);
  });

  it('groups pickups a few metres apart as the same hub', () => {
    const near = { lat: HUB.lat + 0.0001, lng: HUB.lng };
    expect(findHubs([job(HUB, HOME_A), job(near, HOME_B), job(HUB, HOME_A)])).toHaveLength(1);
  });
});

describe('classifyStopKind', () => {
  it('rule 1: an explicit StopKind wins over the coordinates', () => {
    const hubs = findHubs(depotDay());
    expect(classifyStopKind(job(HUB, HOME_A, { stopKind: 2 }), hubs)).toBe('pickup');
    expect(classifyStopKind(job(HOME_A, HUB, { stopKind: 1 }), hubs)).toBe('delivery');
    expect(classifyStopKind(job(HUB, HOME_A, { stopKind: 3 }), hubs)).toBe('both');
  });

  it('rule 2: no delivery coordinates -> pickup (spec test 14)', () => {
    expect(classifyStopKind(job(HOME_A, null), [])).toBe('pickup');
  });

  it('rule 4: customer home -> depot is a pickup (spec test 13, EFW return)', () => {
    const hubs = findHubs(depotDay());
    expect(classifyStopKind(job(HOME_A, HUB), hubs)).toBe('pickup');
  });

  it('rule 5: away from the hub at both ends -> both', () => {
    const hubs = findHubs(depotDay());
    expect(classifyStopKind(job(HOME_A, HOME_B), hubs)).toBe('both');
  });

  it('rule 6: depot -> customer stays a delivery, so Cheetah keeps one pin per job', () => {
    const hubs = findHubs(depotDay());
    expect(classifyStopKind(job(HUB, HOME_A), hubs)).toBe('delivery');
  });

  it('hub -> hub transfer stays a delivery (today\'s behaviour)', () => {
    const hub2 = { lat: 42.2, lng: -88.0 };
    const hubs = findHubs([...depotDay(), job(hub2, HOME_A), job(hub2, HOME_B), job(hub2, HOME_A)]);
    expect(classifyStopKind(job(HUB, hub2), hubs)).toBe('delivery');
  });

  it('with no hub known, a job with both ends is a delivery, not two pins', () => {
    expect(classifyStopKind(job(HOME_A, HOME_B), [])).toBe('delivery');
  });

  it('treats "0" and empty coordinates as missing', () => {
    const j = job(HOME_A, null, { deliveryLatitude: '0', deliveryLongitude: '' });
    expect(classifyStopKind(j, [])).toBe('pickup');
  });
});

describe('classifyStopKinds', () => {
  it('works out hubs from the same loaded list', () => {
    const ret = job(HOME_A, HUB);
    const kinds = classifyStopKinds([...depotDay(), ret]);
    expect(kinds.get(ret.bulkJobId)).toBe('pickup');
    expect([...kinds.values()].filter((k) => k === 'delivery')).toHaveLength(3);
  });
});

describe('stop location helpers', () => {
  it('a pickup sits at the pickup address and pickup ZIP (spec test 15)', () => {
    const ret = job(HOME_A, HUB, { fromPostCode: 60625, toPostCode: 60601 });
    expect(stopPoint(ret, 'pickup')).toEqual(HOME_A);
    expect(stopPostcode(ret, 'pickup')).toBe(60625);
    expect(stopPostcode(ret, 'delivery')).toBe(60601);
  });

  it('stopKindOf falls back to the explicit code, then delivery', () => {
    expect(stopKindOf(job(HUB, HOME_A, { stopKind: 2 }))).toBe('pickup');
    expect(stopKindOf(job(HUB, HOME_A))).toBe('delivery');
  });
});
