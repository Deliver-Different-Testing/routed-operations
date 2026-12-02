import { useMemo, useState } from 'react';
import { Checkbox, NativeSelect, TextInput, Group, Box, SimpleGrid } from '@mantine/core';
import { Modal } from '../common/Modal';
import { Button } from '../common/Button';
import { useRouteViewerLookups } from '../../hooks/queries/useRouteViewerLookups';
import { routeViewerService, type BulkJob } from '../../services/routeViewerService';
import classes from './MoveBackToRunBuilderDialog.module.css';

// Route Viewer "Move back to RunBuilder" dialog. Port of the legacy
// moveToRunBuilder.html md-dialog (RunViewer_Claude tpls). Replaces the
// Tier 1 window.confirm() shortcut in RvJobContextMenu with the full
// form: editable Speed dropdown, editable Book Time (datetime-local),
// Keep Job(s) checkbox. Submit hits
// POST /api/runviewer/jobs/move-back-to-runbuilder via
// routeViewerService.moveJobsBackToRunBuilder. Backend Void flag is the
// INVERSE of the Keep checkbox: keep=false means void the originals.

interface Props {
  jobs: BulkJob[];
  runDate: string;
  onClose: () => void;
  onSuccess: (message: string) => void;
  onError: (message: string) => void;
}

// datetime-local wants "YYYY-MM-DDTHH:mm" in local (not UTC) time. Node
// toISOString is UTC and off by the tz offset, so build it by hand.
function nowForDateTimeLocal(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function MoveBackToRunBuilderDialog({ jobs, runDate, onClose, onSuccess, onError }: Props) {
  const { speeds, isLoading: speedsLoading } = useRouteViewerLookups(runDate);
  const primary = jobs[0];
  const [speedId, setSpeedId] = useState<number>(primary?.speedId ?? 0);
  const [bookTime, setBookTime] = useState<string>(nowForDateTimeLocal());
  const [keep, setKeep] = useState<boolean>(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const bulkIds = useMemo(
    () => jobs.map((j) => j.bulkJobId).filter((id) => id > 0),
    [jobs],
  );

  const canSubmit = !submitting && speedId > 0 && !!bookTime && bulkIds.length > 0;
  const jobLabel = jobs.length === 1 ? 'this job' : `these ${jobs.length} jobs`;

  const submit = async () => {
    setSubmitting(true);
    setError(null);
    try {
      // Backend contract: `void` = "cancel originals after move". The
      // legacy checkbox is inverted ("Keep Job(s)?" ticked means DO NOT
      // void), so flip here.
      const voidOriginal = !keep;
      await routeViewerService.moveJobsBackToRunBuilder(bulkIds, bookTime, speedId, voidOriginal);
      onSuccess(`Moved ${jobs.length} ${jobs.length === 1 ? 'job' : 'jobs'} back to RunBuilder`);
    } catch (e) {
      const msg = (e as Error).message;
      setError(msg);
      onError(msg);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      open
      onClose={onClose}
      title="Move back to RunBuilder"
      size="md"
      loading={submitting}
      loadingMessage="Sending jobs back to RunBuilder..."
      footer={
        <Group gap={8} align="stretch" justify="flex-end" wrap="nowrap">
          <Button variant="neutral" onClick={onClose}>Cancel</Button>
          <Button variant="primary" onClick={submit} disabled={!canSubmit}>
            {submitting ? 'Moving...' : 'Move to RunBuilder'}
          </Button>
        </Group>
      }
    >
      <Box fz="xs" mb="sm" className={classes.c1}>
        Enter new booking details for {jobLabel}. Original(s) will be cancelled unless you tick Keep.
      </Box>

      <SimpleGrid cols={1} spacing="sm" fz="sm">
        <NativeSelect
          size="sm"
          label="Speed"
          aria-label="Speed"
          value={speedId}
          onChange={(e) => setSpeedId(Number(e.currentTarget.value))}
          disabled={speedsLoading}
          data={[
            ...(speedId === 0 ? [{ value: '0', label: '-- pick a speed --' }] : []),
            ...speeds.map((s) => ({ value: String(s.id), label: s.label })),
          ]}
        />

        <TextInput
          size="sm"
          type="datetime-local"
          label="Book Time"
          aria-label="Book Time"
          step={60}
          value={bookTime}
          onChange={(e) => setBookTime(e.currentTarget.value)}
        />

        <Checkbox
          size="sm"
          aria-label="Keep Jobs"
          checked={keep}
          onChange={(e) => setKeep(e.currentTarget.checked)}
          label="Keep Job(s)"
          description="Copy the jobs to RunBuilder without cancelling the originals."
        />
      </SimpleGrid>

      {error && <Box mt="sm" fz="xs" c="red">{error}</Box>}
    </Modal>
  );
}
