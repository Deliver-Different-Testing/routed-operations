import { Button, Stack, Text, Title } from '@mantine/core';
import { Info } from 'lucide-react';
import { Icon } from '../icon/Icon';
import type { NoDataProps } from './types';
import classes from './NoData.module.css';

/** Empty state: icon, title, message and an optional action. Same contract as DespatchWeb's NoData. */
export function NoData({
  title = 'No data',
  message = 'Nothing here yet.',
  icon = <Icon lucide={Info} />,
  compact = false,
  showAction = false,
  actionText = 'Refresh',
  onAction,
}: NoDataProps) {
  return (
    <Stack align="center" justify="center" gap={0} p={compact ? 'sm' : 'lg'} ta="center" mih={compact ? undefined : 200}>
      <Text component="span" c="dimmed" opacity={0.7} mb="xs" className={classes.iconSlot} style={{ display: 'inline-flex' }}>
        {icon}
      </Text>
      <Title order={3} size="h5" fw={600} mb="xs">{title}</Title>
      <Text size="sm" c="dimmed" mb="md" maw={240}>{message}</Text>
      {showAction && <Button onClick={() => onAction?.()}>{actionText}</Button>}
    </Stack>
  );
}

export default NoData;
