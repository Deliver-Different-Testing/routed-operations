import type { ReactNode } from 'react';
import { Badge, Box, Group, Text } from '@mantine/core';

interface PanelHeaderProps {
  /** Bare leading glyph; inherits the bar colour. */
  icon?: ReactNode;
  title: string;
  /** Trailing count, rendered as (n) after the title. */
  count?: number;
  /** Uppercase chip after the title. */
  badge?: string;
  /** Right-aligned slot for buttons / status. */
  action?: ReactNode;
  /** Render the title as an h1-h6 element (default: plain text). */
  headingLevel?: 1 | 2 | 3 | 4 | 5 | 6;
}

/** Fixed 48px card-panel header bar with a keyline divider (despatchweb PanelHeader). */
export function PanelHeader({ icon, title, count, badge, action, headingLevel }: PanelHeaderProps) {
  return (
    <Group
      gap="sm"
      px="md"
      py="xs"
      wrap="nowrap"
      data-testid="panel-header"
      style={{
        height: 48,
        boxSizing: 'border-box',
        flexShrink: 0,
        background: 'var(--dd-surface)',
        borderBottom: '1px solid var(--dd-outline-variant)',
      }}
    >
      {icon && <Box style={{ display: 'flex', alignItems: 'center', flexShrink: 0 }}>{icon}</Box>}
      <Group gap="xs" wrap="nowrap" style={{ flex: 1, minWidth: 0 }}>
        {title && (
          <Text
            truncate
            fw={700}
            c="inherit"
            component={headingLevel ? (`h${headingLevel}` as 'h3') : undefined}
            m={0}
            style={{ fontSize: '1.125rem', letterSpacing: '-0.01em', lineHeight: 1.2 }}
          >
            {count != null ? `${title} (${count})` : title}
          </Text>
        )}
        {badge && (
          <Badge variant="default" h={20} fw={700} style={{ fontSize: 'var(--mantine-font-size-xs)', letterSpacing: '0.6px', border: 'none' }}>
            {badge}
          </Badge>
        )}
      </Group>
      {action && <Box style={{ flexShrink: 0, display: 'flex', alignItems: 'center', gap: 4 }}>{action}</Box>}
    </Group>
  );
}
