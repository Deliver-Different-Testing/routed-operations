import { describe, expect, it } from 'vitest';
import { stopMinutesText } from './stopMinutesText';
import type { JobDetailExtras } from '../services/jobService';

// Why: the dispatcher reads this to see where a stop's planned time comes
// from (rate > service > tenant default > 5, spec R3). A label that hides a
// pickup / delivery difference, or names the wrong source, sends them to fix
// the wrong setting.
const extras = (over: Partial<JobDetailExtras>): JobDetailExtras => ({
  bulkJobId: 1, notes: null, trackingEmail: null, trackingMobile: null,
  proofOfDeliveryEmail: null, proofOfDeliveryMobile: null, ...over,
});

describe('stopMinutesText', () => {
  it('shows one label when both halves have the same minutes and source', () => {
    expect(stopMinutesText(extras({
      pickupStopMinutes: 12, pickupStopMinutesSource: 'rate', deliveryStopMinutes: 12, deliveryStopMinutesSource: 'rate',
    }))).toBe('12 min (from rate)');
    expect(stopMinutesText(extras({
      pickupStopMinutes: 30, pickupStopMinutesSource: 'service', deliveryStopMinutes: 30, deliveryStopMinutesSource: 'service',
    }))).toBe('30 min (from service)');
    expect(stopMinutesText(extras({
      pickupStopMinutes: 5, pickupStopMinutesSource: 'default', deliveryStopMinutes: 5, deliveryStopMinutesSource: 'default',
    }))).toBe('5 min (tenant default)');
  });

  it('labels each half when the minutes differ', () => {
    expect(stopMinutesText(extras({
      pickupStopMinutes: 4, pickupStopMinutesSource: 'service', deliveryStopMinutes: 9, deliveryStopMinutesSource: 'service',
    }))).toBe('Pickup 4 min (from service) / Delivery 9 min (from service)');
  });

  it('labels each half when the minutes match but the source does not', () => {
    // Service pickup 8 and tenant default 8: same number, two different settings.
    expect(stopMinutesText(extras({
      pickupStopMinutes: 8, pickupStopMinutesSource: 'service', deliveryStopMinutes: 8, deliveryStopMinutesSource: 'default',
    }))).toBe('Pickup 8 min (from service) / Delivery 8 min (tenant default)');
  });

  it('shows the sum behind a per-piece service, so 60 minutes does not look like a wrong setting', () => {
    expect(stopMinutesText(extras({
      pickupStopMinutes: 5, pickupStopMinutesSource: 'default', deliveryStopMinutes: 60, deliveryStopMinutesSource: 'service', deliveryStopPieces: 3,
    }))).toBe('Pickup 5 min (tenant default) / Delivery 60 min (from service, 20 min x 3 pieces)');
    // Same minutes and source on both halves, but only the delivery is per piece: keep both labels.
    expect(stopMinutesText(extras({
      pickupStopMinutes: 20, pickupStopMinutesSource: 'service', deliveryStopMinutes: 20, deliveryStopMinutesSource: 'service', deliveryStopPieces: 1,
    }))).toBe('Pickup 20 min (from service) / Delivery 20 min (from service, 20 min x 1 piece)');
  });

  it('shows "-" until the detail call returns', () => {
    expect(stopMinutesText(null)).toBe('-');
    expect(stopMinutesText(extras({}))).toBe('-');
  });
});
