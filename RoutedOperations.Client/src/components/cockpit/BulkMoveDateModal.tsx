import { useState } from 'react';
import { TextInput, Group, Box } from '@mantine/core';
import { Modal } from '../common/Modal';
import { Button } from '../common/Button';
import { todayIso } from '../../lib/formatters';
import classes from './BulkMoveDateModal.module.css';

interface Props {
  open: boolean;
  jobCount: number;
  onClose: () => void;
  onConfirm: (newDate: string, runName: string) => Promise<void>;
}

export function BulkMoveDateModal({ open, jobCount, onClose, onConfirm }: Props) {
  const [date, setDate] = useState(todayIso());
  const [runName, setRunName] = useState('');
  const [busy, setBusy] = useState(false);
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={`Move ${jobCount} job${jobCount === 1 ? '' : 's'} to another date`}
      footer={
        <Group gap={8} align="stretch" justify="flex-end" wrap="nowrap">
          <Button variant="neutral" size="sm" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            size="sm"
            data-primary="true"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              try { await onConfirm(date, runName); } finally { setBusy(false); }
            }}
          >
            {busy ? 'Moving...' : 'Move jobs'}
          </Button>
        </Group>
      }
    >
      <Box fz="sm" className={classes.c1}>
        <TextInput
          type="date"
          label="New book date"
          size="xs"
          value={date}
          onChange={(e) => setDate(e.currentTarget.value)}
        />
        <TextInput
          type="text"
          label="Reason / run name (for the audit log)"
          size="xs"
          value={runName}
          onChange={(e) => setRunName(e.currentTarget.value)}
          placeholder="e.g. Rescheduled - client request"
        />
      </Box>
    </Modal>
  );
}
