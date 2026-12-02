import type { ReactNode } from 'react';
import { Button, Group, Paper } from '@mantine/core';

interface Props<K extends string> {
  tabs: { key: K; label: string }[];
  active: K;
  onChange: (key: K) => void;
  /** Extra controls after the tabs (e.g. an external link). */
  children?: ReactNode;
}

/** Segmented tab strip used by the multi-tab pages. The active tab takes the tenant primary. */
export function TabStrip<K extends string>({ tabs, active, onChange, children }: Props<K>) {
  return (
    <Paper withBorder radius="md" p={2} w="fit-content" shadow="xs">
      <Group gap={2} wrap="nowrap">
        {tabs.map(({ key, label }) => (
          <Button
            key={key}
            type="button"
            size="compact-sm"
            fw={600}
            variant={active === key ? 'filled' : 'subtle'}
            color={active === key ? 'brand' : 'gray'}
            onClick={() => onChange(key)}
          >
            {label}
          </Button>
        ))}
        {children}
      </Group>
    </Paper>
  );
}
