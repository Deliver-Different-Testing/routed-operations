import { Badge } from '@mantine/core';

// Speed (service-level) chip, coloured by job-type grouping (Recurring Routes
// spec 5.3). The spec keys colour off the grouping; since the grouping-id
// to category mapping isn't a stable contract across tenant DBs, we match the
// grouping NAME (Same-day = orange, Overnight = primary, Linehaul = secondary,
// everything else = grey).
function tone(groupingName: string | null): string {
  const g = (groupingName ?? '').toLowerCase();
  if (g.includes('same')) return 'orange';
  if (g.includes('overnight') || g.includes('over night')) return 'brand';
  if (g.includes('linehaul') || g.includes('line haul')) return 'reflex';
  return 'gray';
}

export function SpeedChip({
  shortName,
  name,
  groupingName,
}: {
  shortName: string;
  name: string;
  groupingName: string | null;
}) {
  const label = shortName || name || '-';
  return (
    <Badge variant="light" color={tone(groupingName)} tt="none" fw={500} title={name || undefined}>
      {label}
    </Badge>
  );
}
