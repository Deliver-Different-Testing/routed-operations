import { Badge } from '@mantine/core';

interface StatusBadgeProps {
  label: string;
  kind?: 'default' | 'success' | 'warning' | 'error' | 'info';
}

const COLOR: Record<Required<StatusBadgeProps>['kind'], string> = {
  default: 'gray',
  success: 'green',
  warning: 'orange',
  error: 'red',
  info: 'brand',
};

export function StatusBadge({ label, kind = 'default' }: StatusBadgeProps) {
  return <Badge variant="light" color={COLOR[kind]} tt="none" fw={500}>{label}</Badge>;
}
