import { Badge } from '@mantine/core';

// Route-class chip: primary First/Final Mile (Routes tab) vs secondary Middle Mile
// (Linehaul tab). Constant per tab in v1 (Recurring Routes spec 6); becomes a
// filter control if the two list views ever merge to a single table.
export function RouteTypeChip({ kind }: { kind: 'first-final' | 'middle' }) {
  const isMiddle = kind === 'middle';
  return (
    <Badge variant="light" color={isMiddle ? 'reflex' : 'brand'} tt="none" fw={500}>
      {isMiddle ? 'Middle Mile' : 'First/Final Mile'}
    </Badge>
  );
}
