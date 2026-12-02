import { Box, Group, Paper, Title } from '@mantine/core';

interface PanelProps {
  title?: string;
  actions?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
}

export function Panel({ title, actions, children, className }: PanelProps) {
  return (
    <Paper withBorder h="100%" display="flex" className={className} style={{ flexDirection: 'column', overflow: 'hidden' }}>
      {(title || actions) && (
        <Group justify="space-between" px="sm" py={8} style={{ borderBottom: '1px solid var(--dd-outline-variant)', background: 'var(--dd-surface)' }}>
          {title && <Title order={3} fz="sm" fw={600}>{title}</Title>}
          {actions && <Group gap="xs">{actions}</Group>}
        </Group>
      )}
      <Box flex={1} style={{ overflow: 'auto' }}>{children}</Box>
    </Paper>
  );
}
