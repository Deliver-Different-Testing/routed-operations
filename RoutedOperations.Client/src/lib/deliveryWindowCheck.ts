/**
 * Rule 12: a ticked day with a blank delivery window start or end is refused
 * by the server with a raw "Invalid time format" error, so the drawer names
 * the days instead and holds Save. Index 0 = Monday.
 */
const NAMES = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

export interface WindowDay {
  enabled: boolean;
  startTime: string;
  endTime: string;
}

/** Names of the ticked days missing a start or end time, Monday first. */
export function daysMissingWindow(days: ReadonlyArray<WindowDay>): string[] {
  return days.flatMap((d, i) =>
    d.enabled && (d.startTime.trim() === '' || d.endTime.trim() === '') ? [NAMES[i] ?? `Day ${i + 1}`] : []);
}

/** The reason shown beside Save, or null when every ticked day has both times. */
export function deliveryWindowError(days: ReadonlyArray<WindowDay>): string | null {
  const missing = daysMissingWindow(days);
  return missing.length === 0
    ? null
    : `Enter a delivery window start and end time for ${missing.join(', ')}.`;
}
