import { Text } from '@mantine/core';
import { tenantDateTime, tenantZoneLabel } from '../../lib/tenantDate';

/** Who made a recurring route and who last saved it (Part F, D10), from
 *  Routes.CreatedAt / CreatedBy / UpdatedAt / UpdatedBy, in tenant local
 *  time. Each empty field is left out; with nothing to show it renders
 *  nothing. CreatedBy / UpdatedBy hold the signed-in email, so no name
 *  lookup is needed. */
export function RouteAuditLine({
  createdAt,
  createdBy,
  updatedAt,
  updatedBy,
  isUsTenant,
  timeZone,
}: {
  createdAt: string | null | undefined;
  createdBy: string | null | undefined;
  updatedAt: string | null | undefined;
  updatedBy: string | null | undefined;
  isUsTenant: boolean;
  timeZone: string | null;
}) {
  const part = (label: string, at: string | null | undefined, by: string | null | undefined) => {
    const when = tenantDateTime(at, { isUsTenant, timeZone });
    const who = by?.trim();
    if (!when && !who) return '';
    return [label, when, who ? `by ${who}` : ''].filter(Boolean).join(' ');
  };
  const text = [part('Created', createdAt, createdBy), part('Modified', updatedAt, updatedBy)]
    .filter(Boolean)
    .join(' - ');
  if (!text) return null;
  // Rule 15: the stamps are UTC, shown in the tenant's zone.
  const zone = createdAt || updatedAt ? tenantZoneLabel({ isUsTenant, timeZone }) : '';
  return (
    <Text fz="xs" c="dimmed" data-testid="route-audit-line">
      {zone ? `${text} (${zone})` : text}
    </Text>
  );
}
