import { useState } from 'react';
import { TextInput } from '@mantine/core';
import { Modal } from '../common/Modal';
import { Button } from '../common/Button';
import { todayIso } from '../../lib/formatters';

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
        <div className="flex justify-end gap-2">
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
        </div>
      }
    >
      <div className="space-y-3 text-sm">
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
      </div>
    </Modal>
  );
}
