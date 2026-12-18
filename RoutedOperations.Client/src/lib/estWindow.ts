// Part 3: estimated delivery window display helpers.
//
// The server sends Est* as naive tenant-local strings ("yyyy-MM-ddTHH:mm:ss",
// no offset; RunService.NaiveLocal). They are read as wall-clock digits and
// never go through `new Date()`, so the operator's browser zone cannot shift
// them.

import { tenantTimeFromSpString } from './tenantDate';

const CLOCK = /(?:^|T|\s)(\d{1,2}):(\d{2})/;

/** "HH:mm" from a naive or ISO-ish string, or null when there is no clock part. */
export function clockOf(value: string | null | undefined): string | null {
  if (!value) return null;
  const m = CLOCK.exec(value.trim());
  if (!m) return null;
  return `${m[1].padStart(2, '0')}:${m[2]}`;
}

function minutesOf(value: string | null | undefined): number | null {
  const c = clockOf(value);
  if (!c) return null;
  const [h, m] = c.split(':').map((p) => parseInt(p, 10));
  return h * 60 + m;
}

/** Tenant-formatted clock: "09:40" (NZ) or "9:40 AM" (US). Empty when unset. */
export function estClock(value: string | null | undefined, isUsTenant: boolean): string {
  const c = clockOf(value);
  return c ? tenantTimeFromSpString(c, isUsTenant) : '';
}

/** "09:00-11:00" (NZ) or "9:00 AM-11:00 AM" (US). Empty when either end is unset. */
export function estWindowText(
  start: string | null | undefined,
  end: string | null | undefined,
  isUsTenant: boolean,
): string {
  const s = estClock(start, isUsTenant);
  const e = estClock(end, isUsTenant);
  return s && e ? `${s}-${e}` : '';
}

/** Run list stop row text, e.g. "ETA 09:40 · 09:00-11:00". Empty when there is no estimate. */
export function etaSummaryText(
  job: { estArrival?: string | null; estWindowStart?: string | null; estWindowEnd?: string | null },
  isUsTenant: boolean,
): string {
  const eta = estClock(job.estArrival, isUsTenant);
  if (!eta) return '';
  const win = estWindowText(job.estWindowStart, job.estWindowEnd, isUsTenant);
  return win ? `ETA ${eta} · ${win}` : `ETA ${eta}`;
}

/**
 * Spec R5: does the estimated window reach outside the booked window?
 * Compared as time of day (the booked window is stored on 1900-01-01).
 * A zero-width or missing booked window never flags: on Cheetah 203 of 204
 * jobs have start == end, which is not a promise to the customer. Mirrors
 * StopEtaCalculator.IsOutsideBookedWindow on the server.
 */
export function isOutsideBookedWindow(
  estStart: string | null | undefined,
  estEnd: string | null | undefined,
  bookedStart: string | null | undefined,
  bookedEnd: string | null | undefined,
): boolean {
  const es = minutesOf(estStart);
  const ee = minutesOf(estEnd);
  const bs = minutesOf(bookedStart);
  const be = minutesOf(bookedEnd);
  if (es == null || ee == null || bs == null || be == null) return false;
  if (be <= bs) return false;
  // An estimate window that crosses midnight ends "before" it starts; treat
  // the end as next day so it reads as late, not early.
  const eeAdj = ee < es ? ee + 24 * 60 : ee;
  return es < bs || eeAdj > be;
}
