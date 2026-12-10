/**
 * Spec 2026-12-09 M6: a schedule day is Collect from (StartTime), an
 * optional Collect by (PickupWindowEnd) and Deliver by (EndTime). Collect by,
 * when set, has to be after Collect from. ScheduleService.ValidateUpsert
 * refuses the same save; this gives the operator the reason inline first.
 * Not checked against Deliver by, because the spec does not ask for it.
 */

/** Same values and labels as the client override's Pickup time mode. */
export const PICKUP_TIME_MODES = [
  { value: 'window', label: 'Window' },
  { value: 'fixed', label: 'Fixed' },
  { value: 'on_demand', label: 'On demand' },
] as const;

/** "HH:mm" or "HH:mm:ss" to seconds since midnight; null when not a time. */
function toSeconds(t: string): number | null {
  const m = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(t.trim());
  if (!m) return null;
  return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3] ?? 0);
}

export function collectByError(collectFrom: string, collectBy: string | null): string | null {
  if (!collectBy) return null;
  const from = toSeconds(collectFrom);
  const by = toSeconds(collectBy);
  if (from == null || by == null || by > from) return null;
  return `Collect by must be after Collect from (${collectFrom.slice(0, 5)}).`;
}
