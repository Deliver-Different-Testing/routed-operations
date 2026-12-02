import { Paper, Title } from '@mantine/core';

interface CardProps {
  title?: string;
  children: React.ReactNode;
  className?: string;
}

export function Card({ title, children, className }: CardProps) {
  return (
    <Paper withBorder p="md" className={className}>
      {title && <Title order={2} fz="md" fw={600} mb="sm">{title}</Title>}
      {children}
    </Paper>
  );
}
