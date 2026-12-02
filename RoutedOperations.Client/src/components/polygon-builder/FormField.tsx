import { Text } from '@mantine/core';
import classes from './FormField.module.css';

export function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className={classes.c1}>
      <Text component="span" display="block" fz="xs" mb={4} className={classes.c2}>{label}</Text>
      {children}
    </label>
  );
}
