import { Text } from '@mantine/core';
import { tenantDateTime } from '../../lib/tenantDate';
import type { ScheduleGroup } from '../../services/scheduleService';

/** One half of the line. A stamp missing both parts reads "Modified: not
 *  recorded" once, not "Modified Not recorded by Not recorded"; a stamp
 *  missing only one part leaves that part out. */
export function auditPart(label: string, when: string, who: string): string {
  if (!when && !who) return `${label}: not recorded`;
  if (!who) return `${label} ${when}`;
  if (!when) return `${label} by ${who}`;
  return `${label} ${when} by ${who}`;
}

/** Who made the schedule and who last changed it, in tenant local time.
 *  Older rows predate the stamp, so a missing value says it was not recorded. */
export function ScheduleAuditLine({ schedule, isUsTenant, timeZone }: {
  schedule: Pick<ScheduleGroup, 'createdUtc' | 'createdBy' | 'updatedUtc' | 'updatedBy'>;
  isUsTenant: boolean;
  timeZone: string | null;
}) {
  const when = (v: string | null | undefined) => tenantDateTime(v, { isUsTenant, timeZone }) || '';
  const who = (v: string | null | undefined) => (v && v.trim() !== '' ? v.trim() : '');
  return (
    <Text fz="xs" c="dimmed" mt={4} data-testid="schedule-audit-line">
      {auditPart('Created', when(schedule.createdUtc), who(schedule.createdBy))}
      {' · '}
      {auditPart('Modified', when(schedule.updatedUtc), who(schedule.updatedBy))}
    </Text>
  );
}
