import { Text } from '@mantine/core';
import { tenantDateTime, tenantZoneLabel } from '../../lib/tenantDate';

/** Who last changed a schedule, bundle or zone group (Part F, D6), in tenant
 *  local time. Shown only when ModifiedBy is set: with no stamp it renders
 *  nothing, never a created date or a "not recorded" placeholder. A
 *  ContactID with no contact row shows the date without a name. */
export function ChangedByLine({
  modifiedDate,
  modifiedBy,
  modifiedByName,
  isUsTenant,
  timeZone,
  testId = 'changed-by-line',
  withZone = false,
}: {
  modifiedDate: string | null | undefined;
  modifiedBy: number | null | undefined;
  modifiedByName: string | null | undefined;
  isUsTenant: boolean;
  timeZone: string | null;
  testId?: string;
  /** Name the tenant zone after the time. Lists show it once instead (ZoneNote). */
  withZone?: boolean;
}) {
  if (!modifiedBy || modifiedBy <= 0) return null;
  const when = tenantDateTime(modifiedDate, { isUsTenant, timeZone });
  const name = modifiedByName?.trim();
  const zone = withZone && when ? tenantZoneLabel({ isUsTenant, timeZone }) : '';
  const text = [name ? `Changed by ${name}` : 'Changed', when ? `on ${when}` : '', zone ? `(${zone})` : '']
    .filter(Boolean)
    .join(' ');
  return (
    <Text fz="xs" c="dimmed" data-testid={testId}>
      {text}
    </Text>
  );
}

/** One zone label for a list of changed-by lines (rule 15). The stamps are
 *  UTC and shown in the tenant's zone. Nothing when the zone is unknown. */
export function ZoneNote({ isUsTenant, timeZone, testId = 'zone-note' }: { isUsTenant: boolean; timeZone: string | null; testId?: string }) {
  const zone = tenantZoneLabel({ isUsTenant, timeZone });
  if (!zone) return null;
  return (
    <Text fz="xs" c="dimmed" data-testid={testId}>
      Change times are in {zone}.
    </Text>
  );
}
