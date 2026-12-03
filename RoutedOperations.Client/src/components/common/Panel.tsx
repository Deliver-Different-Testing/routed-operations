import { Box, Paper } from '@mantine/core';
import { PanelHeader } from './PanelHeader';

interface PanelProps {
  title?: string;
  actions?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
}

export function Panel({ title, actions, children, className }: PanelProps) {
  return (
    <Paper withBorder h="100%" display="flex" className={className} style={{ flexDirection: 'column', overflow: 'hidden' }}>
      {(title || actions) && <PanelHeader title={title ?? ''} action={actions} headingLevel={3} />}
      <Box flex={1} style={{ overflow: 'auto' }}>{children}</Box>
    </Paper>
  );
}
