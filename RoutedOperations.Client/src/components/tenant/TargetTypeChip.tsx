import { Badge } from '@mantine/core';
import type { AssignTargetType } from '@/services/recurringRouteService';

// Small Courier / Agent / NP type chip. Shared by the Routes tab, the Linehaul
// tab default-target column, and both roster grids (Recurring Routes Fixes 5/6).
export function TargetTypeChip({ type }: { type: AssignTargetType }) {
  const label = type === 'NetworkPartner' ? 'NP' : type;
  const color = type === 'Courier' ? 'brand' : type === 'Agent' ? 'grape' : 'orange';
  return <Badge variant="light" color={color} size="xs" tt="none" fw={500}>{label}</Badge>;
}
