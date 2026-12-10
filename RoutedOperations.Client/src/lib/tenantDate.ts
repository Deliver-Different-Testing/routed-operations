// Tenant-aware date formatting for Route Viewer. Legacy RunViewer used
// AngularJS `$filter('date')` with per-user locale detection; the target
// side uses `Intl.DateTimeFormat` so we do the same but hand it the
// tenant's IANA timezone rather than trusting the browser clock. This
// matters because operators triage jobs sitting in a different timezone
// from their own machine (a US NP dispatcher reviewing NZ pickups etc.)
// and the row's "Ready 09:00" needs to read as the depot's 09:00, not
// the operator's.
//
// Format contract:
//   US tenant: MM/dd/yyyy (short), MM/dd/yyyy h:mm a (long)
//   NZ / other: dd/MM/yyyy (short), dd/MM/yyyy HH:mm (long)
//   Missing tenant claim: default to US ordering per legacy behaviour.

import { windowsToIana } from './timezone';

interface TenantDateOptions {
  isUsTenant: boolean;
  /** Windows or IANA timezone string. Falls back to browser tz when null. */
  timeZone: string | null;
}

function normaliseTz(input: string | null): string | undefined {
  if (!input) return undefined;
  // Values coming from AWS SSM look like Windows names ("Pacific Standard
  // Time"); values coming from the tenant DB may already be IANA
  // ("America/Los_Angeles"). Intl.DateTimeFormat only accepts IANA.
  if (input.includes('/')) return input;
  return windowsToIana(input);
}

function toDate(value: Date | string | number | null | undefined): Date | null {
  if (value == null || value === '') return null;
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** Short date. e.g. `05/08/2026` (NZ) or `08/05/2026` (US). */
export function tenantDate(
  value: Date | string | number | null | undefined,
  opts: TenantDateOptions,
): string {
  const d = toDate(value);
  if (!d) return '';
  const timeZone = normaliseTz(opts.timeZone);
  return new Intl.DateTimeFormat(opts.isUsTenant ? 'en-US' : 'en-NZ', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    timeZone,
  }).format(d);
}

/** Long date + time. */
export function tenantDateTime(
  value: Date | string | number | null | undefined,
  opts: TenantDateOptions,
): string {
  const d = toDate(value);
  if (!d) return '';
  const timeZone = normaliseTz(opts.timeZone);
  return new Intl.DateTimeFormat(opts.isUsTenant ? 'en-US' : 'en-NZ', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: opts.isUsTenant,
    timeZone,
  }).format(d);
}

/**
 * Long date + time for a value that is ALREADY the tenant's wall clock
 * (no offset on the wire, e.g. tblBulkEvent.Created / ClosedDate).
 * #1169: tenantDateTime would read it as browser-local and shift it again.
 * The digits are shown exactly as stored: parse as UTC, format as UTC.
 */
export function tenantWallClockDateTime(
  value: string | null | undefined,
  opts: TenantDateOptions, // timeZone is ignored on purpose: the value is already tenant time
): string {
  if (!value) return '';
  const hasOffset = /(Z|[+-]\d{2}:?\d{2})$/i.test(value);
  const d = toDate(hasOffset ? value : `${value}Z`);
  if (!d) return '';
  return new Intl.DateTimeFormat(opts.isUsTenant ? 'en-US' : 'en-NZ', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: opts.isUsTenant,
    timeZone: 'UTC',
  }).format(d);
}

/** Time only, HH:mm. Used in the scanList box "Time" column. */
export function tenantTime(
  value: Date | string | number | null | undefined,
  opts: TenantDateOptions,
): string {
  const d = toDate(value);
  if (!d) return '';
  const timeZone = normaliseTz(opts.timeZone);
  return new Intl.DateTimeFormat(opts.isUsTenant ? 'en-US' : 'en-NZ', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: opts.isUsTenant,
    timeZone,
  }).format(d);
}

/** SP-emitted "dd/MM/yyyy" string re-formatter. RVW SPs use SQL
 *  CONVERT(..., 103) so wire values always arrive as `dd/MM/yyyy`
 *  regardless of tenant. This mirrors legacy filters.js `tenantDate`
 *  which detects the pre-formatted string and swaps digit order for US
 *  tenants rather than round-tripping through Date parsing. */
export function tenantDateFromSpString(
  input: string | null | undefined,
  isUsTenant: boolean,
): string {
  if (!input) return '';
  const trimmed = input.trim();
  if (!trimmed) return '';
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(trimmed);
  if (!m) return trimmed;
  const dd = m[1].padStart(2, '0');
  const mm = m[2].padStart(2, '0');
  const yyyy = m[3];
  return isUsTenant ? `${mm}/${dd}/${yyyy}` : `${dd}/${mm}/${yyyy}`;
}

/** SP-emitted "HH:mm:ss" or "HH:mm" string re-formatter. US tenants
 *  render as 12-hour "h:mm AM/PM"; NZ tenants strip the trailing
 *  ":ss" and keep 24-hour "HH:mm". Matches legacy `tenantDateTime`
 *  time-portion logic. */
export function tenantTimeFromSpString(
  input: string | null | undefined,
  isUsTenant: boolean,
): string {
  if (!input) return '';
  const trimmed = input.trim();
  if (!trimmed) return '';
  const m = /^(\d{1,2}):(\d{2})(?::\d{2})?$/.exec(trimmed);
  if (!m) return trimmed;
  const hh = parseInt(m[1], 10);
  const mm = m[2];
  if (!isUsTenant) return `${hh.toString().padStart(2, '0')}:${mm}`;
  const period = hh >= 12 ? 'PM' : 'AM';
  const h12 = hh % 12 === 0 ? 12 : hh % 12;
  return `${h12}:${mm} ${period}`;
}

/** ISO yyyy-MM-dd for the tenant's *today*. Used as the `pickDate` default
 *  filter value + as the `runDate` param on the initial run-list load. */
export function tenantTodayYmd(opts: TenantDateOptions): string {
  const timeZone = normaliseTz(opts.timeZone);
  const parts = new Intl.DateTimeFormat('en-CA', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    timeZone,
  }).formatToParts(new Date());
  const year = parts.find((p) => p.type === 'year')?.value ?? '1970';
  const month = parts.find((p) => p.type === 'month')?.value ?? '01';
  const day = parts.find((p) => p.type === 'day')?.value ?? '01';
  return `${year}-${month}-${day}`;
}

/** Calendar arithmetic on a yyyy-MM-dd string. No clock, no timezone: the
 *  input is already a tenant date, so the answer is too. */
export function addDaysYmd(ymd: string, days: number): string {
  const [y, m, d] = ymd.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + days));
  return t.toISOString().slice(0, 10);
}

/**
 * Tenant-local "now" as a Date carrying the tenant's wall-clock fields.
 *
 * This is NOT an instant. The returned Date's Y/M/D/H/m are the tenant's
 * wall clock, expressed in the browser's own timezone, so it can only be
 * compared against other Dates built the same way from tenant-local parts
 * (e.g. `new Date(y, m - 1, d, hh, mm)` for a schedule start time). That is
 * exactly the comparison the server makes: BulkImportJobFactory compares
 * TimeZoneUtility.GetTenantNow() against BookDate + StartTime - CutoffHours,
 * both as tenant wall clock. Using `new Date()` here instead would compare
 * the operator's clock against the tenant's, which only agrees when the two
 * are in the same timezone.
 */
export function tenantNowWallClock(opts: TenantDateOptions): Date {
  const timeZone = normaliseTz(opts.timeZone);
  const parts = new Intl.DateTimeFormat('en-CA', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    timeZone,
  }).formatToParts(new Date());
  const part = (type: string, fallback: number) => {
    const raw = parts.find((p) => p.type === type)?.value;
    const n = raw == null ? NaN : Number(raw);
    return Number.isNaN(n) ? fallback : n;
  };
  return new Date(
    part('year', 1970),
    part('month', 1) - 1,
    part('day', 1),
    part('hour', 0),
    part('minute', 0),
  );
}

/** The hour (0-23) on the tenant's clock. Falls back to the browser's hour
 *  only when the zone is missing or not one Intl knows. */
export function tenantHour(now: Date, opts: TenantDateOptions): number {
  const timeZone = normaliseTz(opts.timeZone);
  try {
    const text = new Intl.DateTimeFormat('en-GB', { hour: 'numeric', hourCycle: 'h23', timeZone }).format(now);
    const hour = Number.parseInt(text, 10);
    if (!Number.isNaN(hour)) return hour;
  } catch {
    // Unknown zone name: use the browser's hour below.
  }
  return now.getHours();
}

/** The tenant's zone in words for the top bar: `Pacific time`,
 *  `New Zealand time`. Accepts a Windows name like the rest of this file.
 *  Falls back to the zone as given when Intl does not know it. */
export function tenantZoneLabel(opts: TenantDateOptions, now: Date = new Date()): string {
  const timeZone = normaliseTz(opts.timeZone);
  if (!timeZone) return '';
  try {
    const name = new Intl.DateTimeFormat('en-US', { timeZone, timeZoneName: 'longGeneric' })
      .formatToParts(now)
      .find((p) => p.type === 'timeZoneName')?.value;
    if (name) return name.replace(/ Time$/, ' time');
  } catch {
    // Unknown zone name: show it as given.
  }
  return opts.timeZone ?? '';
}

/** Today's date written out, by the tenant's clock and in the tenant's
 *  order: `Tuesday, December 1` (US) or `Tuesday, 1 December` (NZ / other). */
export function tenantLongDate(now: Date, opts: TenantDateOptions): string {
  const locale = opts.isUsTenant ? 'en-US' : 'en-NZ';
  const options: Intl.DateTimeFormatOptions = { weekday: 'long', day: 'numeric', month: 'long' };
  try {
    return new Intl.DateTimeFormat(locale, { ...options, timeZone: normaliseTz(opts.timeZone) }).format(now);
  } catch {
    return new Intl.DateTimeFormat(locale, options).format(now);
  }
}
