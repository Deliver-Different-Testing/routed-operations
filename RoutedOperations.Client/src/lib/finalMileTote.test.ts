import { describe, expect, it } from 'vitest';
import {
  TOTE_NEEDS_MASTER_MESSAGE,
  canRetryRouteTote,
  checkToteSave,
  initialToteScanning,
  isToteDraftChanged,
  routeToteFailureMessage,
  routeToteFailureReason,
  toteDraftFromRoute,
  toteMasterBody,
  toteSavePayload,
} from './finalMileTote';

// Final-mile route setup spec 3.2: the master job is optional. These rules are
// what stop a master-less final-mile route being refused or warned about, and
// what stop tote scanning being switched on without the master it needs.

describe('initialToteScanning', () => {
  it('is off for a new route and for a route without a master', () => {
    expect(initialToteScanning(undefined)).toBe(false);
    expect(initialToteScanning(null)).toBe(false);
    expect(initialToteScanning(0)).toBe(false);
  });

  it('is on for a route that already has a master', () => {
    expect(initialToteScanning(5372)).toBe(true);
  });
});

describe('checkToteSave', () => {
  it('saves a route with tote scanning off and no master without any message', () => {
    expect(checkToteSave({
      toteScanning: false, masterBookingId: null,
      initialMasterBookingId: null, initialMasterLabel: null,
    })).toEqual({ kind: 'ok' });
  });

  it('refuses tote scanning on with no master, with the exact message', () => {
    const r = checkToteSave({
      toteScanning: true, masterBookingId: null,
      initialMasterBookingId: null, initialMasterLabel: null,
    });
    expect(r).toEqual({ kind: 'refuse', message: 'Pick a master job, or turn tote scanning off.' });
    expect(TOTE_NEEDS_MASTER_MESSAGE).toBe('Pick a master job, or turn tote scanning off.');
  });

  it('refuses when the master was cleared but the switch was left on', () => {
    expect(checkToteSave({
      toteScanning: true, masterBookingId: null,
      initialMasterBookingId: 77, initialMasterLabel: 'P77 - Lab',
    }).kind).toBe('refuse');
  });

  it('saves an existing route with a master unchanged, no confirm', () => {
    expect(checkToteSave({
      toteScanning: true, masterBookingId: 77,
      initialMasterBookingId: 77, initialMasterLabel: 'P77 - Lab',
    })).toEqual({ kind: 'ok' });
  });

  it('asks before turning tote scanning off on a route that had a master, naming it', () => {
    expect(checkToteSave({
      toteScanning: false, masterBookingId: 77,
      initialMasterBookingId: 77, initialMasterLabel: 'P5372BIO - Burbank to Lab',
    })).toEqual({
      kind: 'confirm',
      message: 'Turning this off unbinds booking P5372BIO - Burbank to Lab from this route.',
    });
  });

  it('falls back to the booking id when the route has no label for its master', () => {
    const r = checkToteSave({
      toteScanning: false, masterBookingId: null,
      initialMasterBookingId: 77, initialMasterLabel: null,
    });
    expect(r).toEqual({ kind: 'confirm', message: 'Turning this off unbinds booking #77 from this route.' });
  });
});

describe('toteSavePayload', () => {
  it('sends the explicit clear (0) and no mode when tote scanning is off', () => {
    expect(toteSavePayload(false, 77, 2)).toEqual({ masterBookingId: 0, finalMileDeliveryMode: null });
    expect(toteSavePayload(false, null, 1)).toEqual({ masterBookingId: 0, finalMileDeliveryMode: null });
  });

  it('sends the master and its mode when tote scanning is on', () => {
    expect(toteSavePayload(true, 77, 2)).toEqual({ masterBookingId: 77, finalMileDeliveryMode: 2 });
  });
});

describe('switch on, master changed', () => {
  it('refuses clearing the master while the switch is still on', () => {
    // Why the picker help no longer says clearing unbinds the booking: with
    // the switch on, Clear + Save is refused, so nothing is unbound.
    const r = checkToteSave({ toteScanning: true, masterBookingId: null, initialMasterBookingId: 5372, initialMasterLabel: 'P5372BIO' });
    expect(r).toEqual({ kind: 'refuse', message: TOTE_NEEDS_MASTER_MESSAGE });
  });

  it('swaps to another master without a confirm (old master demoted silently, as on develop)', () => {
    expect(checkToteSave({ toteScanning: true, masterBookingId: 6000, initialMasterBookingId: 5372, initialMasterLabel: 'P5372BIO' }))
      .toEqual({ kind: 'ok' });
    expect(toteSavePayload(true, 6000, 2)).toEqual({ masterBookingId: 6000, finalMileDeliveryMode: 2 });
  });

  it('a route that never had a master still sends masterBookingId 0 with the switch off: same payload as develop', () => {
    expect(toteSavePayload(false, null, 1)).toEqual({ masterBookingId: 0, finalMileDeliveryMode: null });
  });
});

// FE5: the schedule drawer edits a route's tote state and saves it through the
// narrow master endpoint. Dirty decides whether Save sends the route at all;
// the body's expected master is what stops a stale drawer overwriting a
// change made on the route since it was opened.
describe('drawer tote draft', () => {
  const withMaster = toteDraftFromRoute({ masterBookingId: 900, masterBookingLabel: 'J900 - Lab', finalMileDeliveryMode: 2 });
  const without = toteDraftFromRoute({ masterBookingId: null });

  it('starts from the route the same way the editor does', () => {
    expect(withMaster).toEqual({ toteScanning: true, masterBookingId: 900, masterLabel: 'J900 - Lab', deliveryMode: 2 });
    expect(without).toEqual({ toteScanning: false, masterBookingId: null, masterLabel: null, deliveryMode: 1 });
  });

  it('is not dirty until something changes, so an untouched route is never sent', () => {
    expect(isToteDraftChanged(withMaster, { ...withMaster })).toBe(false);
    expect(isToteDraftChanged(without, { ...without })).toBe(false);
  });

  it('is dirty when the switch, the master or the mode with a master changes', () => {
    expect(isToteDraftChanged(withMaster, { ...withMaster, toteScanning: false })).toBe(true);
    expect(isToteDraftChanged(withMaster, { ...withMaster, masterBookingId: 901 })).toBe(true);
    expect(isToteDraftChanged(withMaster, { ...withMaster, deliveryMode: 1 })).toBe(true);
  });

  it('ignores the mode while no master is picked, since it is not sent', () => {
    expect(isToteDraftChanged(without, { ...without, deliveryMode: 2 })).toBe(false);
  });

  it('sends the master the drawer loaded as the expected one', () => {
    expect(toteMasterBody(withMaster, { ...withMaster, toteScanning: false }))
      .toEqual({ expectedMasterBookingId: 900, masterBookingId: 0, finalMileDeliveryMode: null });
    expect(toteMasterBody(without, { ...without, toteScanning: true, masterBookingId: 950, deliveryMode: 2 }))
      .toEqual({ expectedMasterBookingId: null, masterBookingId: 950, finalMileDeliveryMode: 2 });
  });
});

describe('drawer route save failure wording', () => {
  it('passes the endpoint own 400 and 409 words through', () => {
    expect(routeToteFailureReason(409, 'Changed by someone else.')).toBe('Changed by someone else.');
    expect(routeToteFailureReason(400, 'Only final-mile.')).toBe('Only final-mile.');
  });

  it('never shows raw error text for anything else', () => {
    expect(routeToteFailureReason(500, 'HTTP 500 at /recurring-routes/7/master-booking'))
      .toBe('The server could not save it right now.');
    expect(routeToteFailureReason(undefined, 'Failed to fetch')).toBe('The server could not save it right now.');
  });

  it('says the schedule was saved and the route was not, and offers a retry', () => {
    expect(routeToteFailureMessage(true, [{ routeName: 'North', reason: 'The server could not save it right now.', canRetry: true }]))
      .toBe('The schedule was saved. Tote scanning on North was not saved: The server could not save it right now. Save again to retry.');
  });

  it('does not offer a retry that would be refused the same way', () => {
    expect(canRetryRouteTote(409)).toBe(false);
    expect(canRetryRouteTote(500)).toBe(true);
    expect(routeToteFailureMessage(false, [{ routeName: 'North', reason: 'Changed by someone else.', canRetry: false }]))
      .toBe('Tote scanning on North was not saved: Changed by someone else.');
  });
});
