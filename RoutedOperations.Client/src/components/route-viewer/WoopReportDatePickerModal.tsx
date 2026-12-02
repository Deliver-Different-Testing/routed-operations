import { useState } from 'react';
import { TextInput, Group, Stack, Text } from '@mantine/core';
import { Modal } from '../common/Modal';
import { Button } from '../common/Button';

// Legacy woopReportForm.tpl (RunViewer AngularJS) collected
// fromDate + toDate before firing downloadWoopReport(). Route
// Viewer surfaces the same two-input date range picker as a
// small modal so operators pick the date window before hitting
// the WoopRunNumber XLSX endpoint. Both inputs default to today
// so a single-day report is one Download click away.

interface Props {
  open: boolean;
  onClose: () => void;
  onDownload: (fromDate: string, toDate: string) => void;
  /** Initial value for both inputs. Callers pass the current
   *  Route Viewer runDate (YYYY-MM-DD) so the default window
   *  matches the cockpit context. */
  defaultDate: string;
}

export function WoopReportDatePickerModal({ open, onClose, onDownload, defaultDate }: Props) {
  const [fromDate, setFromDate] = useState<string>(defaultDate);
  const [toDate, setToDate] = useState<string>(defaultDate);

  const handleDownload = () => {
    onDownload(fromDate, toDate);
    onClose();
  };

  // Disable Download when either date is blank or the window is
  // reversed (from > to). The backend tolerates a reversed range
  // but returns an empty XLSX, which surprises operators.
  const invalid = !fromDate || !toDate || fromDate > toDate;

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Woop Run Number Report"
      size="sm"
      footer={
        <Group gap={8} align="stretch" justify="flex-end" wrap="nowrap">
          <Button variant="neutral" onClick={onClose}>Cancel</Button>
          <Button variant="primary" onClick={handleDownload} disabled={invalid}>Download</Button>
        </Group>
      }
    >
      <Stack gap="sm">
        <TextInput
          size="sm"
          type="date"
          label="From date"
          value={fromDate}
          onChange={(e) => setFromDate(e.currentTarget.value)}
        />
        <TextInput
          size="sm"
          type="date"
          label="To date"
          value={toDate}
          onChange={(e) => setToDate(e.currentTarget.value)}
        />
        {invalid && fromDate && toDate && (
          <Text component="p" fz="xs" c="red">From date must be on or before To date.</Text>
        )}
      </Stack>
    </Modal>
  );
}
