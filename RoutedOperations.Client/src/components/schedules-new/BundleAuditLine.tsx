import { Text } from '@mantine/core';
import { tenantDateTime } from '../../lib/tenantDate';

const NOT_RECORDED = 'Not recorded';

/** Who made the bundle and when, in tenant local time. A bundle row has no
 *  modified stamp, so unlike ScheduleAuditLine there is no second half.
 *  Older rows predate the stamp and read "Not recorded". */
export function BundleAuditLine({ createdUtc, createdBy, isUsTenant, timeZone }: {
  createdUtc: string | null | undefined;
  createdBy: string | null | undefined;
  isUsTenant: boolean;
  timeZone: string | null;
}) {
  const when = tenantDateTime(createdUtc, { isUsTenant, timeZone }) || NOT_RECORDED;
  const who = createdBy && createdBy.trim() !== '' ? createdBy : NOT_RECORDED;
  return (
    <Text fz="xs" c="dimmed" mt={4} data-testid="bundle-audit-line">
      Created {when} by {who}
    </Text>
  );
}
