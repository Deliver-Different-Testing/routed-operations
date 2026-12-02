import { Button } from '../common/Button';
import { Group, Text, Box } from '@mantine/core';
import classes from './ActionToolbar.module.css';

interface Props {
  selectedJobCount: number;
  onVoid: () => void;
  onUnvoid: () => void;
  onBulkMoveDate: () => void;
  onSendSelected: () => void;
  onClearSelection: () => void;
}

/**
 * Contextual bar above the Jobs list. Only shows when the operator has
 * multi-selected one or more jobs, so the read-only cockpit stays uncluttered
 * until an action is actually possible.
 */
export function ActionToolbar({
  selectedJobCount,
  onVoid,
  onUnvoid,
  onBulkMoveDate,
  onSendSelected,
  onClearSelection,
}: Props) {
  if (selectedJobCount === 0) return null;
  return (
    <Group gap={8} wrap="nowrap" px="sm" py={8} fz="xs" className={classes.c1}>
      <Text component="span" fw={500} className={classes.c2}>
        {selectedJobCount} job{selectedJobCount === 1 ? '' : 's'} selected
      </Text>
      <Box flex={1} />
      <Button variant="danger" size="sm" onClick={onVoid}>Void</Button>
      <Button variant="neutral" size="sm" onClick={onUnvoid}>Un-void</Button>
      <Button variant="secondary" size="sm" onClick={onBulkMoveDate}>Bulk move date...</Button>
      <Button
        variant="warning"
        size="sm"
        onClick={onSendSelected}
        title="Dispatch the selected jobs directly to Live (no locked run required)"
      >
        Send selected to Live
      </Button>
      <Button variant="ghost" size="sm" onClick={onClearSelection}>Clear</Button>
    </Group>
  );
}
