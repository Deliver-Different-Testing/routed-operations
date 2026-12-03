import { StatusBadge } from '../common/StatusBadge';
import { kindIcon } from '../../lib/messageCentreSend';
import type { ChipKind } from '../../lib/messageCentre';
import { Group, Text } from '@mantine/core';

// A status badge with a glyph in front, so the state reads without colour.
export function StatusChip({ label, kind }: { label: string; kind: ChipKind }) {
  return (
    <Group component="span" display="inline-flex" gap={4} wrap="nowrap">
      <Text aria-hidden="true" component="span" w={12} ta="center" fz="xs" fw={700}>{kindIcon(kind)}</Text>
      <StatusBadge label={label} kind={kind} />
    </Group>
  );
}
