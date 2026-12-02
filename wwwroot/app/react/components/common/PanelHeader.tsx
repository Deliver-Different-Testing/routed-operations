import { memo, type ReactNode } from 'react';
import { Group, Text } from '@mantine/core';

interface PanelHeaderProps {
  /** Bare leading glyph, no chip behind it; it takes the bar's own text colour. */
  icon: ReactNode;
  title: string;
  /** Optional trailing count, shown as `(n)` after the title. */
  count?: number;
  /** Right-aligned slot for a button or a line of secondary copy. */
  action?: ReactNode;
  /** Heading level for the title. Defaults to a section heading. */
  order?: 2 | 3;
}

/**
 * The header at the top of every card panel, as on despatchweb: a plain bar with
 * a bare glyph, a bold title, an optional count and an optional action slot. A
 * keyline, not a change of colour, separates it from the body. Fixed 48px so
 * every panel's bar lines up whatever it carries.
 */
export const PanelHeader = memo(function PanelHeader({ icon, title, count, action, order = 2 }: PanelHeaderProps) {
  return (
    <Group
      gap="sm"
      px="md"
      py="xs"
      wrap="nowrap"
      h={48}
      style={{
        flexShrink: 0,
        boxSizing: 'border-box',
        background: 'var(--dd-surface)',
        borderBottom: '1px solid var(--dd-outline-variant)',
      }}
      data-testid="panel-header"
    >
      <span style={{ display: 'flex', alignItems: 'center', flexShrink: 0 }}>{icon}</span>
      <Text
        component={`h${order}`}
        truncate
        fw={700}
        m={0}
        style={{ flex: 1, minWidth: 0, fontSize: '1.125rem', letterSpacing: '-0.01em', lineHeight: 1.2 }}
      >
        {count != null ? `${title} (${count})` : title}
      </Text>
      {action && <span style={{ display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>{action}</span>}
    </Group>
  );
});
