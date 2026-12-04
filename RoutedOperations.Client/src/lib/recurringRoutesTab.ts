export type RecurringRoutesTab = 'routes' | 'linehaul' | 'roster' | 'linehaul-roster';

export const RECURRING_ROUTES_TABS: { key: RecurringRoutesTab; label: string }[] = [
  { key: 'routes', label: 'Routes' },
  { key: 'linehaul', label: 'Linehaul' },
  { key: 'roster', label: 'Route Roster' },
  { key: 'linehaul-roster', label: 'Linehaul Roster' },
];

/** Reads the ?tab= value; anything unknown falls back to the Routes tab. */
export function parseRecurringRoutesTab(value: string | null): RecurringRoutesTab {
  return RECURRING_ROUTES_TABS.find((t) => t.key === value)?.key ?? 'routes';
}
