// Final-mile tote scanning switch in the Route editor (final-mile route setup
// spec 3.2). A final-mile route either uses tote scanning, and then needs a
// master job, or it does not, and then each delivery is its own job like any
// other recurring route. These are the save rules for that switch, kept out of
// the component so they can be tested without rendering the editor.

import type { FinalMileDeliveryModeValue } from '../services/recurringRouteService';

export const TOTE_NEEDS_MASTER_MESSAGE = 'Pick a master job, or turn tote scanning off.';

/** The switch opens on for an existing route that already has a master, and
 *  off for a new route or a route without one (spec 3.2.1). */
export function initialToteScanning(initialMasterBookingId: number | null | undefined): boolean {
  return (initialMasterBookingId ?? 0) > 0;
}

export interface ToteSaveInput {
  toteScanning: boolean;
  /** The master currently picked in the editor. */
  masterBookingId: number | null;
  /** The master the route had when the editor opened. */
  initialMasterBookingId: number | null | undefined;
  initialMasterLabel: string | null | undefined;
}

export type ToteSaveCheck =
  | { kind: 'ok' }
  | { kind: 'refuse'; message: string }
  | { kind: 'confirm'; message: string };

/** What Save must do before it sends a final-mile route.
 *
 *  - Switch on with no master: refused. This is the only place a master is
 *    required, and only because the user asked for tote scanning (3.2.4).
 *  - Switch off on a route that had a master: ask first, because the save
 *    unbinds that booking (3.2.5).
 *  - Anything else saves without a word. A route with no master never gets a
 *    warning (3.1). */
export function checkToteSave(input: ToteSaveInput): ToteSaveCheck {
  if (input.toteScanning) {
    return input.masterBookingId == null
      ? { kind: 'refuse', message: TOTE_NEEDS_MASTER_MESSAGE }
      : { kind: 'ok' };
  }
  if (initialToteScanning(input.initialMasterBookingId)) {
    const label = input.initialMasterLabel || `#${input.initialMasterBookingId}`;
    return {
      kind: 'confirm',
      message: `Turning this off unbinds booking ${label} from this route.`,
    };
  }
  return { kind: 'ok' };
}

/** The master fields a final-mile save sends. Switch off sends 0, the
 *  existing explicit clear, so a route that had a master loses it and a route
 *  that never had one is left as it is (the server demotes nothing). */
export function toteSavePayload(
  toteScanning: boolean,
  masterBookingId: number | null,
  deliveryMode: FinalMileDeliveryModeValue,
): { masterBookingId: number; finalMileDeliveryMode: FinalMileDeliveryModeValue | null } {
  if (!toteScanning || masterBookingId == null) {
    return { masterBookingId: 0, finalMileDeliveryMode: null };
  }
  return { masterBookingId, finalMileDeliveryMode: deliveryMode };
}

// --- Schedule drawer (FE5) -------------------------------------------------
// The drawer edits a final-mile route's tote state in place and saves it with
// PUT /recurring-routes/{id}/master-booking, which changes nothing else on
// the route. These keep the dirty check, the request body and the failure
// wording out of the drawer component.

/** One final-mile route's tote state as the drawer shows it. */
export interface RouteToteDraft {
  toteScanning: boolean;
  masterBookingId: number | null;
  masterLabel: string | null;
  deliveryMode: FinalMileDeliveryModeValue;
}

/** The drawer's starting state for a route, the same rule the editor uses. */
export function toteDraftFromRoute(route: {
  masterBookingId?: number | null;
  masterBookingLabel?: string | null;
  finalMileDeliveryMode?: FinalMileDeliveryModeValue;
}): RouteToteDraft {
  return {
    toteScanning: initialToteScanning(route.masterBookingId),
    masterBookingId: route.masterBookingId ?? null,
    masterLabel: route.masterBookingLabel ?? null,
    deliveryMode: route.finalMileDeliveryMode ?? 1,
  };
}

/** True when the operator changed something on this route. The mode only
 *  counts while a master is picked: without one it is not sent at all. */
export function isToteDraftChanged(baseline: RouteToteDraft, draft: RouteToteDraft): boolean {
  if (baseline.toteScanning !== draft.toteScanning) return true;
  if (baseline.masterBookingId !== draft.masterBookingId) return true;
  return draft.masterBookingId != null && baseline.deliveryMode !== draft.deliveryMode;
}

/** Body for the narrow master endpoint. The expected master is the one the
 *  drawer loaded, so a change made elsewhere since is refused, not overwritten. */
export function toteMasterBody(baseline: RouteToteDraft, draft: RouteToteDraft): {
  expectedMasterBookingId: number | null;
  masterBookingId: number;
  finalMileDeliveryMode: FinalMileDeliveryModeValue | null;
} {
  return {
    expectedMasterBookingId: baseline.masterBookingId,
    ...toteSavePayload(draft.toteScanning, draft.masterBookingId, draft.deliveryMode),
  };
}

/** Plain words for a route save the server refused. The endpoint's own 400
 *  and 409 messages are written for operators; anything else (a 500, a
 *  dropped connection) gets a fixed sentence rather than raw error text. */
export function routeToteFailureReason(status: number | undefined, serverMessage: string | undefined): string {
  if ((status === 400 || status === 409) && serverMessage) return serverMessage;
  if (status === 403) return 'You do not have permission to change routes.';
  if (status === 404) return 'The route no longer exists.';
  return 'The server could not save it right now.';
}

/** A 409 means the route changed elsewhere: saving again would be refused
 *  the same way, so the drawer does not offer it. */
export function canRetryRouteTote(status: number | undefined): boolean {
  return status !== 409 && status !== 404 && status !== 403;
}

/** The drawer footer message after one or more route saves failed. */
export function routeToteFailureMessage(
  scheduleSaved: boolean,
  failures: { routeName: string; reason: string; canRetry: boolean }[],
): string {
  const lead = scheduleSaved ? 'The schedule was saved. ' : '';
  const parts = failures.map((f) => `Tote scanning on ${f.routeName} was not saved: ${f.reason}`);
  const retry = failures.some((f) => f.canRetry) ? ' Save again to retry.' : '';
  return `${lead}${parts.join(' ')}${retry}`;
}
