import { useEffect, useState } from 'react';
import { Box, Group, TextInput } from '@mantine/core';
import type { Run } from '../../types';
import { Modal } from '../common/Modal';
import { Button } from '../common/Button';

interface Props {
  run: Run | null;
  onClose: () => void;
  /** "HH:mm", or null to clear back to the default start. */
  onSave: (runId: number, startTime: string | null) => void;
}

/**
 * Part 3 "Set start time" for a run (tblBulkRun.PlannedStartTime). Empty
 * clears it, and the estimate falls back to the earliest ready time, then
 * 07:00. Tenant wall-clock time; no date and no zone.
 */
export function SetStartTimeModal({ run, onClose, onSave }: Props) {
  const [value, setValue] = useState('');

  useEffect(() => {
    setValue(run?.plannedStartTime ?? '');
  }, [run]);

  if (!run) return null;
  const valid = value === '' || /^([01]?\d|2[0-3]):[0-5]\d$/.test(value);

  return (
    <Modal
      open
      onClose={onClose}
      title={`Start time for "${run.name ?? `#${run.id}`}"`}
      footer={
        <Group gap={8} align="stretch" justify="flex-end" wrap="nowrap">
          <Button variant="neutral" onClick={onClose}>Cancel</Button>
          <Button
            variant="primary"
            onClick={() => onSave(run.id, value === '' ? null : value)}
            disabled={!valid}
            data-primary="true"
          >
            Save
          </Button>
        </Group>
      }
    >
      <Box fz="sm">
        <Box fz="xs" mb={8}>
          When the run leaves. Estimated arrival times are worked out from this. Leave empty to use the earliest ready time, or 07:00.
        </Box>
        <TextInput
          type="time"
          aria-label="Run start time"
          value={value}
          onChange={(e) => setValue(e.currentTarget.value)}
          error={valid ? undefined : 'Use HH:MM'}
          autoFocus
        />
      </Box>
    </Modal>
  );
}
