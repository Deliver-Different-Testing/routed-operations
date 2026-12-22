import { useMemo } from 'react';
import { Modal } from '../common/Modal';
import { Button } from '../common/Button';
import { useAuth } from '../../context/AuthContext';
import type { WizardState } from './wizardState';
import { postcodeLabel, cityLabel } from '../../lib/tenantLabels';
import { downloadCsv } from '../../lib/csvExport';
import { Group, Box, SimpleGrid, Text, Table } from '@mantine/core';

import classes from './ImportSummaryModal.module.css';
interface Props {
  open: boolean;
  state: WizardState;
  onClose: () => void;
  // UC #1194. Rows that booked but whose follow-up step failed. Counted as imported.
  warnings?: string[];
}

/**
 * ImportSummaryModal - final summary shown after every depot has fired. Shows
 * total imported / failed counts and a table of un-imported rows (from
 * state.failedImportJobs + per-depot skipped km-rated). Mirrors
 * BulkImportHyper's homeView.html "Unimported Jobs" block which appears
 * after the loop completes if any rows didn't land.
 *
 * When the operator ticks "Skip km-rated" in KmRatedReviewModal, those rows
 * flow into state.failedImportJobs. Any per-depot server-side rejects are
 * accumulated on state.perDepotResults.failed (count only - the row detail
 * comes back via the /import response body which the wizard toasts).
 */
export function ImportSummaryModal({ open, state, onClose, warnings = [] }: Props) {
  const auth = useAuth();
  const isUs = auth.isUsTenant || state.client?.isUsTenant || false;

  const totals = useMemo(() => {
    const imported = state.perDepotResults.reduce((s, r) => s + r.imported, 0);
    const failed = state.perDepotResults.reduce((s, r) => s + r.failed, 0);
    return { imported, failed };
  }, [state.perDepotResults]);

  const perDepot = state.perDepotResults;
  const failedRows = state.failedImportJobs;
  // A refused truck row (no rate, cross-region and so on) has a reason to show.
  const showReason = failedRows.some((j) => !!j.errorMessage);

  function handleExportFailed() {
    if (failedRows.length === 0) return;
    const suburbHeader = cityLabel(isUs);
    const postHeader = postcodeLabel(isUs);
    const csvRows: (string | number | null | undefined)[][] = [
      ['Job Number', 'To Address', suburbHeader, postHeader, ...(showReason ? ['Reason'] : [])],
    ];
    for (const j of failedRows) {
      csvRows.push([
        j.jobNumber ?? '',
        j.toAddress ?? '',
        (isUs ? j.toCity : j.toSuburb) ?? '',
        (isUs ? j.toZipCode : j.toPostCode) ?? '',
        ...(showReason ? [j.errorMessage ?? ''] : []),
      ]);
    }
    downloadCsv(csvRows, `unimported-jobs-${new Date().toISOString().slice(0, 10)}.csv`);
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={totals.failed > 0 ? 'Import Summary - some jobs skipped' : 'Import Summary'}
      size="3xl"
      footer={
        <Group gap={0} justify="space-between" wrap="nowrap">
          {failedRows.length > 0 ? (
            <Button
              variant="neutral"
              size="sm"
              onClick={handleExportFailed}
              title="Download the unimported job list as CSV"
            >
              Export unimported CSV
            </Button>
          ) : (
            <span />
          )}
          <Button variant="primary" onClick={onClose}>
            Close
          </Button>
        </Group>
      }
    >
      <Box className={classes.box1}>
        <SimpleGrid cols={2} spacing="sm">
          <Box bd="1px solid var(--dd-outline-variant)" bg="var(--mantine-color-green-light)" bdrs="sm" p="sm" className={classes.box2}>
            <Box fz="xs" className={classes.box3}>Imported</Box>
            <Box fw={600} c="green" className={classes.box4}>{totals.imported}</Box>
          </Box>
          <div
            className={`${classes.div1} ${ totals.failed > 0 ? classes.div2 : classes.div3 }`}
          >
            <Box fz="xs" className={classes.box3}>Failed / Skipped</Box>
            <div
              className={`${classes.div4} ${ totals.failed > 0 ? classes.div5 : classes.div6 }`}
            >
              {totals.failed}
            </div>
          </div>
        </SimpleGrid>

        {perDepot.length > 1 && (
          <Box bd="1px solid var(--dd-outline-variant)" bdrs="sm" className={classes.box5}>
            <Box fz="xs" fw={500} px="sm" py={8} className={classes.box6}>
              Per-depot breakdown
            </Box>
            <Table className={classes.table1}>
              <Table.Thead className={classes.thead1}>
                <Table.Tr>
                  <Table.Th className={classes.th1}>Depot</Table.Th>
                  <Table.Th className={classes.th2}>Imported</Table.Th>
                  <Table.Th className={classes.th2}>Failed</Table.Th>
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {perDepot.map((r, i) => {
                  const bucket = state.depots.find((d) => d.depotId === r.depotId);
                  return (
                    <Table.Tr key={`${r.depotId}-${i}`} className={classes.tr1}>
                      <Table.Td className={classes.td1}>
                        {bucket?.depotName ?? `Depot ${r.depotId}`}
                      </Table.Td>
                      <Table.Td className={classes.td2}>{r.imported}</Table.Td>
                      <Table.Td className={classes.td3}>
                        {r.failed > 0 ? r.failed : ''}
                      </Table.Td>
                    </Table.Tr>
                  );
                })}
              </Table.Tbody>
            </Table>
          </Box>
        )}

        {warnings.length > 0 && (
          <Box bd="1px solid var(--dd-outline-variant)" bg="var(--mantine-color-yellow-light)" bdrs="sm" className={classes.box7} data-testid="summary-warnings">
            <Box fz="xs" fw={500} px="sm" py={8} className={classes.box8}>
              Imported with a warning ({warnings.length})
            </Box>
            {warnings.map((w, i) => (
              <Text key={i} component="p" fz="xs" px="sm" pb={6} m={0} data-testid="summary-warning">
                {w}
              </Text>
            ))}
          </Box>
        )}

        {failedRows.length > 0 && (
          <Box bd="1px solid var(--dd-outline-variant)" bg="var(--mantine-color-orange-light)" bdrs="sm" className={classes.box7}>
            <Box fz="xs" fw={500} px="sm" py={8} className={classes.box8}>
              Unimported jobs ({failedRows.length})
            </Box>
            <Box mah={256} className={classes.box9}>
              <Table className={classes.table1}>
                <Table.Thead className={classes.thead2}>
                  <Table.Tr>
                    <Table.Th className={classes.th1}>Job Number</Table.Th>
                    <Table.Th className={classes.th1}>To Address</Table.Th>
                    <Table.Th className={classes.th1}>To Suburb</Table.Th>
                    <Table.Th className={classes.th1}>{postcodeLabel(isUs)}</Table.Th>
                    {showReason && <Table.Th className={classes.th1}>Reason</Table.Th>}
                  </Table.Tr>
                </Table.Thead>
                <Table.Tbody>
                  {failedRows.map((j, i) => (
                    <Table.Tr key={`${j.jobNumber ?? ''}-${i}`} className={classes.tr2}>
                      <Table.Td className={classes.td1}>{j.jobNumber ?? ''}</Table.Td>
                      <Table.Td className={classes.td1}>{j.toAddress ?? ''}</Table.Td>
                      <Table.Td className={classes.td1}>{j.toSuburb ?? j.toCity ?? ''}</Table.Td>
                      <Table.Td className={classes.td1}>{j.toPostCode ?? j.toZipCode ?? ''}</Table.Td>
                      {showReason && (
                        <Table.Td className={classes.td4} data-testid="summary-reason">
                          {j.errorMessage ?? ''}
                        </Table.Td>
                      )}
                    </Table.Tr>
                  ))}
                </Table.Tbody>
              </Table>
            </Box>
          </Box>
        )}

        {failedRows.length === 0 && totals.failed === 0 && (
          <Text component="p" fz="xs" className={classes.text1}>
            All jobs imported successfully.
          </Text>
        )}
      </Box>
    </Modal>
  );
}
