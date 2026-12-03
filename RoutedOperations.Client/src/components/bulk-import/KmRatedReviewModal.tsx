import { useMemo } from 'react';
import { Modal } from '../common/Modal';
import { Button } from '../common/Button';
import { useAuth } from '../../context/AuthContext';
import { downloadCsv } from '../../lib/csvExport';
import type { BulkImportJobCreateDto } from '../../services/bulkImportService';
import { includedDepotBuckets } from './wizardState';
import type { WizardAction, WizardState } from './wizardState';
import {
  KM_RATED_DISCLAIMER,
  dtoToSourceLayout,
  sourceRowsCsv,
  type CsvCell,
} from './sourceRowExport';
import { Checkbox, Group, Box, Text, Table } from '@mantine/core';
import classes from './KmRatedReviewModal.module.css';
interface Props {
  open: boolean;
  state: WizardState;
  dispatch: (action: WizardAction) => void;
  onUploadSelected: (deselectedRows: BulkImportJobCreateDto[]) => void;
  onSkip: () => void;
  onCancel: () => void;
  importing: boolean;
}

/**
 * KmRatedReviewModal - Step 7. Presented when the first-pass /import call
 * returns `response.jobs` populated with km-rated rows (rows the server
 * priced by distance rather than by fixed-zone rate). The operator picks
 * which rows to actually book with those distance rates; deselected rows
 * are stashed as `failedImportJobs` for the closing "unimported" list.
 *
 * "Upload selected" fires the re-import with `isKmRatedJobs: true` (the
 * wizard's fireImport reads this flag from state.kmRatedConfirmed).
 * "Skip km-rated" closes the modal without any second call - matches
 * BulkImportHyper homeView.html:767 "Skip these jobs" which just advances
 * to the next depot rather than calling /import again.
 *
 * Mirrors homeView.html:642-768 in BulkImportHyper.
 */
export function KmRatedReviewModal({
  open,
  state,
  dispatch,
  onUploadSelected,
  onSkip,
  onCancel,
  importing,
}: Props) {
  const auth = useAuth();
  const isUs = auth.isUsTenant || state.client?.isUsTenant || false;
  const rows = state.kmRatedRows;
  const selectedCount = state.kmRatedSelected.size;
  const total = rows.length;
  const hasNoRateRows = rows.some((r) => !!r.errorMessage);
  // No-rate rows (US) can never be ticked by select-all, so "all" means
  // every row that has a rate; otherwise the header box would never clear.
  // Checked row by row, not by count: a no-rate row can still be ticked by
  // hand, so a count would read "all" while a rated row is still unticked.
  const selectable = rows.filter((r) => !r.errorMessage).length;
  const allSelected =
    selectable > 0 && rows.every((r, i) => !!r.errorMessage || state.kmRatedSelected.has(i));

  // How many rows of this depot already went to the server on the first
  // pass. perDepotResults carries it because fireImportForCurrentDepot
  // records the first-pass count before detouring here.
  const currentBucket = includedDepotBuckets(state)[state.currentDepotIndex] ?? null;
  const depotName = currentBucket?.depotName ?? '';
  const alreadyImported = state.perDepotResults
    .filter((r) => !currentBucket || r.depotId === currentBucket.depotId)
    .reduce((sum, r) => sum + r.imported, 0);

  // Currency formatter for the Amount column. NZ = NZD, US = USD.
  const fmtAmount = useMemo(() => {
    const code = isUs ? 'USD' : 'NZD';
    return (v: number | null | undefined) =>
      v == null
        ? '-'
        : v.toLocaleString(undefined, { style: 'currency', currency: code });
  }, [isUs]);

  function toggleAll() {
    dispatch({ type: 'SET_ALL_KMRATED_SELECTED', selected: !allSelected });
  }

  function handleUpload() {
    // Hand the de-selected rows back to the parent wizard so it can merge
    // them into failedImportJobsRef alongside any server-rejected rows the
    // upcoming /import call returns. Doing the merge here (instead of
    // dispatching directly) avoids the stale-closure hazard: the fireImport
    // path runs in the same tick and would otherwise spread pre-merge
    // state.failedImportJobs. Legacy homeControl.js failedImportJobs pattern.
    const deselected = rows.filter((_, i) => !state.kmRatedSelected.has(i));
    onUploadSelected(deselected);
  }

  function handleExport() {
    // Mirrors BulkImportHyper's `exportToExcel('kmRatedJobs')`, but exports
    // the client's whole original row (every column, original headers) with
    // the km-rated Amount as column A, so the file can be corrected and
    // re-imported as-is. Rows that couldn't be traced back to the source
    // file are laid out under the same headers from the server's copy.
    if (!state.parsed) return;
    const parsed = state.parsed;
    const csvRows: CsvCell[][] = [sourceRowsCsv(parsed, [], [])[0]];
    rows.forEach((j, i) => {
      const sourceRow = state.kmRatedSourceRows[i];
      const cells =
        sourceRow != null
          ? sourceRowsCsv(parsed, [sourceRow])[1]
          : dtoToSourceLayout(parsed, state.mapping, j);
      csvRows.push([j.amount ?? '', ...cells]);
    });
    downloadCsv(csvRows, `km-rated-jobs-${new Date().toISOString().slice(0, 10)}.csv`);
  }

  return (
    <Modal
      open={open}
      onClose={onCancel}
      title="Confirm km-rated jobs"
      size="4xl"
      loading={importing}
      loadingMessage="Booking selected km-rated jobs. This may take up to 10 minutes for large batches."
      footer={
        <Group gap={0} justify="space-between" wrap="nowrap">
          <Button variant="ghost" onClick={onCancel} disabled={importing}>
            Cancel
          </Button>
          <Group gap={8} align="stretch" wrap="nowrap">
            <Button
              variant="neutral"
              size="sm"
              onClick={handleExport}
              disabled={importing || rows.length === 0 || !state.parsed}
              title={KM_RATED_DISCLAIMER}
            >
              Export CSV
            </Button>
            <Button variant="neutral" onClick={onSkip} disabled={importing}>
              Skip km-rated
            </Button>
            <Button
              variant="primary"
              onClick={handleUpload}
              disabled={importing || selectedCount === 0}
            >
              {importing ? 'Uploading...' : `Upload selected (${selectedCount})`}
            </Button>
          </Group>
        </Group>
      }
    >
      <Box className={classes.box1}>
        {/* US spec M2: a failed "Upload selected" keeps this dialog open, so the
            reason (e.g. "rolled back, no jobs were saved") must show here, not
            only in the 4-second toast. */}
        {state.importError && (
          <Text
            data-testid="km-import-error"
            role="alert"
            component="p" fz="xs" c="red" bd="1px solid var(--dd-outline-variant)" bdrs="sm" px={8} py={6} className={classes.text1}
          >
            Import failed: {state.importError}
          </Text>
        )}
        {/* Say what already landed. The operator arrives here straight after
            a successful import and sees only the handful of rows that need a
            decision, which reads as "nothing imported" unless the rest is
            spelled out. Kevin 2026-10-29. */}
        {alreadyImported > 0 && (
          <Box
            data-testid="km-already-imported"
            fz="xs" c="green" bd="1px solid var(--dd-outline-variant)" bdrs="sm" px={8} py={6} className={classes.box2}
          >
            {alreadyImported} of {alreadyImported + total} job
            {alreadyImported + total === 1 ? '' : 's'}
            {depotName ? ` for ${depotName}` : ''} imported successfully. The {total} below
            {total === 1 ? ' is' : ' are'} rated by distance and still need{total === 1 ? 's' : ''} your
            confirmation.
          </Box>
        )}
        <Box fz="xs" className={classes.box3}>
          The rows below did not match a fixed-zone rate for this client. They will
          be booked at the km-rated price shown. Untick any rows you do not want
          to book; they will appear on the summary as unimported.
          {/* F11: the server never books a US row it could not price, even if
              ticked, so say so whenever a row carries a no-rate reason. */}
          {hasNoRateRows && (
            <span data-testid="km-no-rate-note">
              {' '}Rows with no rate (reason shown) will not be booked; they will
              appear on the summary as unimported.
            </span>
          )}
        </Box>
        <Box className={classes.box4}>
          Export CSV downloads these rows in your original file layout with the
          Amount in column A. {KM_RATED_DISCLAIMER}
        </Box>
        <Box bd="1px solid var(--dd-outline-variant)" bdrs="sm" className={classes.box5}>
          <Table className={classes.table1}>
            <Table.Thead className={classes.thead1}>
              <Table.Tr>
                <Table.Th className={classes.th1}>
                  <Checkbox checked={allSelected} onChange={toggleAll} aria-label="Toggle all" size="xs" />
                </Table.Th>
                <Table.Th className={classes.th2}>#</Table.Th>
                <Table.Th className={classes.th2}>Job Number</Table.Th>
                <Table.Th className={classes.th2}>To Address</Table.Th>
                <Table.Th className={classes.th2}>{isUs ? 'Zip' : 'Suburb'}</Table.Th>
                <Table.Th className={classes.th3}>Amount</Table.Th>
                <Table.Th className={classes.th2}>Error</Table.Th>
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {rows.map((r, i) => (
                <Table.Tr
                  key={i}
                  className={`${classes.tr1} ${ state.kmRatedSelected.has(i) ? '' : classes.tr2 }`}
                >
                  <Table.Td className={classes.td1}>
                    <Checkbox checked={state.kmRatedSelected.has(i)} onChange={() => dispatch({ type: 'TOGGLE_KMRATED_ROW', index: i })} size="xs" />
                  </Table.Td>
                  <Table.Td className={classes.td1}>{i + 1}</Table.Td>
                  <Table.Td className={classes.td2}>{r.jobNumber ?? '-'}</Table.Td>
                  <Table.Td className={classes.td1}>{r.toAddress ?? '-'}</Table.Td>
                  <Table.Td className={classes.td1}>{isUs ? r.toZipCode ?? '-' : r.toSuburb ?? '-'}</Table.Td>
                  <Table.Td className={classes.th3}>{fmtAmount(r.amount ?? null)}</Table.Td>
                  <Table.Td className={classes.td3}>{r.errorMessage ?? ''}</Table.Td>
                </Table.Tr>
              ))}
              {rows.length === 0 && (
                <Table.Tr>
                  <Table.Td colSpan={7} className={classes.td4}>
                    No km-rated rows to review.
                  </Table.Td>
                </Table.Tr>
              )}
            </Table.Tbody>
          </Table>
        </Box>
      </Box>
    </Modal>
  );
}
