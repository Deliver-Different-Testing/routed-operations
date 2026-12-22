import { useEffect, useState } from 'react';
import { Checkbox, Box, Group, Table } from '@mantine/core';
import { Modal } from '../common/Modal';
import { Button } from '../common/Button';
import type { BulkDuplicateJob, BulkImportJobCreateDto } from '../../services/bulkImportService';
// Same table look as the km-rated review, so the shared classes are reused.
import classes from './KmRatedReviewModal.module.css';

export interface DuplicateReviewRow {
  rowIndex: number;
  job: BulkImportJobCreateDto;
  matches: BulkDuplicateJob[];
}

interface Props {
  open: boolean;
  rows: DuplicateReviewRow[];
  onImportSelected: (selectedRowIndexes: Set<number>) => void;
  onCancel: () => void;
  importing: boolean;
}

/**
 * UC #1194. Shown before booking when /duplicate-check says some rows look like
 * jobs the client already has on that day (an Autogenerate import run twice
 * booked every row twice). Every row starts unticked, so the default is to skip
 * it; rows not listed here always import.
 */
export function DuplicateReviewModal({ open, rows, onImportSelected, onCancel, importing }: Props) {
  const [selected, setSelected] = useState<Set<number>>(new Set());
  useEffect(() => {
    if (open) setSelected(new Set());
  }, [open, rows]);

  function toggle(rowIndex: number) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(rowIndex)) next.delete(rowIndex);
      else next.add(rowIndex);
      return next;
    });
  }

  return (
    <Modal
      open={open}
      onClose={onCancel}
      title="Possible duplicate jobs"
      size="4xl"
      loading={importing}
      loadingMessage="Importing jobs. This may take up to 10 minutes for large batches."
      footer={
        <Group gap={0} justify="space-between" wrap="nowrap">
          <Button variant="ghost" onClick={onCancel} disabled={importing}>
            Cancel
          </Button>
          <Button variant="primary" onClick={() => onImportSelected(selected)} disabled={importing}>
            Import selected
          </Button>
        </Group>
      }
    >
      <Box className={classes.box1}>
        <Box fz="xs" className={classes.box3} data-testid="duplicate-intro">
          {rows.length === 1 ? 'This row looks' : `These ${rows.length} rows look`} like{' '}
          {rows.length === 1 ? 'a job' : 'jobs'} this client already has on the same day.
          Unticked rows are skipped and listed on the summary. Tick a row to book it anyway.
          All other rows import as normal.
        </Box>
        <Box bd="1px solid var(--dd-outline-variant)" bdrs="sm" className={classes.box5}>
          <Table className={classes.table1}>
            <Table.Thead className={classes.thead1}>
              <Table.Tr>
                <Table.Th className={classes.th1} />
                <Table.Th className={classes.th2}>Row</Table.Th>
                <Table.Th className={classes.th2}>To Address</Table.Th>
                <Table.Th className={classes.th2}>Reference</Table.Th>
                <Table.Th className={classes.th2}>Existing job</Table.Th>
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {rows.map((r) => (
                <Table.Tr
                  key={r.rowIndex}
                  data-testid="duplicate-row"
                  className={`${classes.tr1} ${selected.has(r.rowIndex) ? '' : classes.tr2}`}
                >
                  <Table.Td className={classes.td1}>
                    <Checkbox
                      checked={selected.has(r.rowIndex)}
                      onChange={() => toggle(r.rowIndex)}
                      aria-label={`Import row ${r.rowIndex + 1} anyway`}
                      size="xs"
                    />
                  </Table.Td>
                  <Table.Td className={classes.td1}>{r.rowIndex + 1}</Table.Td>
                  <Table.Td className={classes.td1}>
                    {[r.job.toCompany, r.job.toAddress, r.job.toSuburb ?? r.job.toCity].filter(Boolean).join(', ') || '-'}
                  </Table.Td>
                  <Table.Td className={classes.td1}>{r.job.clientRefA ?? '-'}</Table.Td>
                  <Table.Td className={classes.td3}>
                    {r.matches.map((m) => (
                      <div key={m.jobNumber}>{describeMatch(m)}</div>
                    ))}
                  </Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        </Box>
      </Box>
    </Modal>
  );
}

// "ZZT881B (Booked, booked 17/11/2026 15:38, archived)"
function describeMatch(m: BulkDuplicateJob): string {
  const parts = [m.status, m.bookedTime ? `booked ${new Date(m.bookedTime).toLocaleString()}` : null, m.archived ? 'archived' : null]
    .filter(Boolean);
  return parts.length > 0 ? `${m.jobNumber} (${parts.join(', ')})` : m.jobNumber;
}
