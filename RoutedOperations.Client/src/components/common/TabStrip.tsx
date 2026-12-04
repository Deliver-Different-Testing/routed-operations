import type { ReactNode } from 'react';
import { Tabs } from '@mantine/core';

interface Props<K extends string> {
  tabs: { key: K; label: string }[];
  active: K;
  onChange: (key: K) => void;
  /** Extra controls after the tabs (e.g. an external link). */
  children?: ReactNode;
}

/**
 * Tab strip for the multi-tab pages, on Mantine Tabs (pills variant) so it
 * gets roving keyboard focus and tab semantics. Panels are rendered by the
 * page, not here.
 */
export function TabStrip<K extends string>({ tabs, active, onChange, children }: Props<K>) {
  return (
    <Tabs variant="pills" radius="sm" value={active} onChange={(v) => v && onChange(v as K)} w="fit-content">
      <Tabs.List
        p={2}
        style={{ background: 'var(--dd-surface)', border: '1px solid var(--dd-outline-variant)', borderRadius: 'var(--mantine-radius-sm)' }}
      >
        {tabs.map(({ key, label }) => (
          <Tabs.Tab key={key} value={key} fw={600}>
            {label}
          </Tabs.Tab>
        ))}
        {children}
      </Tabs.List>
    </Tabs>
  );
}
