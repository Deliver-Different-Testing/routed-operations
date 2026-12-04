import type { ReactNode } from 'react';
import { Group, Loader, Skeleton, Table, Text, VisuallyHidden } from '@mantine/core';

/** Inline "still working" line: a small spinner beside the text, announced as a status. */
export function LoadingState({ children = 'Loading...', centered = false }: { children?: ReactNode; centered?: boolean }) {
  return (
    <Group role="status" gap={8} p="sm" justify={centered ? 'center' : 'flex-start'} wrap="nowrap">
      <Loader size={14} />
      <Text component="span" fz="xs" c="dimmed">{children}</Text>
    </Group>
  );
}

/** Placeholder rows for a table whose data is loading. The text stays for screen readers. */
export function TableSkeletonRows({ colSpan, rows = 3 }: { colSpan: number; rows?: number }) {
  return (
    <>
      {Array.from({ length: rows }, (_, i) => (
        <Table.Tr key={i}>
          <Table.Td colSpan={colSpan}>
            <Skeleton h={14} radius="sm" />
            {i === 0 && <VisuallyHidden role="status">Loading...</VisuallyHidden>}
          </Table.Td>
        </Table.Tr>
      ))}
    </>
  );
}
