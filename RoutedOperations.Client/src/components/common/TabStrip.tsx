import type { ReactNode } from 'react';
import { Button, Group } from '@mantine/core';

interface Props<K extends string> {
  tabs: { key: K; label: string }[];
  active: K;
  onChange: (key: K) => void;
  /** Extra controls after the tabs (e.g. an external link). */
  children?: ReactNode;
}

/**
 * Segmented tab strip used by the multi-tab pages: a tonal tray with a hairline
 * border and the active tab raised on the tenant primary (SegmentedToggle look).
 */
export function TabStrip<K extends string>({ tabs, active, onChange, children }: Props<K>) {
  return (
    <Group
      gap={2}
      wrap="nowrap"
      p={2}
      w="fit-content"
      style={{
        background: 'var(--dd-surface)',
        border: '1px solid var(--dd-outline-variant)',
        borderRadius: 'var(--mantine-radius-sm)',
      }}
    >
      {tabs.map(({ key, label }) => (
        <Button
          key={key}
          type="button"
          size="compact-sm"
          fw={600}
          variant={active === key ? 'filled' : 'subtle'}
          color={active === key ? 'brand' : 'gray'}
          onClick={() => onChange(key)}
          style={active === key ? { boxShadow: 'var(--mantine-shadow-sm)' } : undefined}
        >
          {label}
        </Button>
      ))}
      {children}
    </Group>
  );
}
