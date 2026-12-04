import { Modal } from '../common/Modal';
import { Button } from '../common/Button';
import { downloadCsv } from '../../lib/csvExport';
import type { DepotBucket, WizardState } from './wizardState';
import { sourceRowsCsv } from './sourceRowExport';
import { Group, Box, Table } from '@mantine/core';

import classes from './UnmatchedRowsModal.module.css';
interface Props {
  open: boolean;
  state: WizardState;
  isUs: boolean;
  // The Unmatched bucket (depotId 0) or a no-service depot bucket.
  bucket: DepotBucket | null;
  onClose: () => void;
}

/**
 * UnmatchedRowsModal - read-only review of the rows in a bucket that cannot
 * be imported (Unmatched postcodes, or a depot with no service for this
 * client such as an airline depot). Lists the basics per row and exports
 * the rows in the client's original file layout so they can be corrected
 * and re-imported. Legacy offered an Excel download of the unmatched rows
 * (FINAL-LEGACY-GAPS.md:196); tester report 2026-09-22 asked for a review
 * step like "Confirm km-rated jobs".
 */
export function UnmatchedRowsModal({ open, state, isUs, bucket, onClose }: Props) {
  const parsed = state.parsed;
  const m = state.mapping;
  const rowIndexes = bucket?.jobIndexes ?? [];
  const isUnmatched = bucket?.depotId === 0;
  const codeField = isUs ? 'toZipCode' : 'toPostCode';
  const codeLabel = isUs ? 'Zip' : 'Postcode';

  const cell = (rowIndex: number, field: string) => {
    const col = m[field];
    if (!col || !parsed) return '';
    return String(parsed.rows[rowIndex]?.[col] ?? '').trim();
  };

  const reason = (rowIndex: number) => {
    if (!isUnmatched) return `No service for this client at ${bucket?.depotName ?? 'this depot'}`;
    if (!m[codeField]) return `${codeLabel} column not mapped`;
    // #332: a kept sheet postcode is never swapped for the map's. An untouched
    // suggestion is already tried when the sheet postcode has no depot, so a
    // pending row only lands here when the map postcode has none either.
    const sg = isUs ? undefined : state.geocodeSuggestions[`pc:${rowIndex}`];
    if (sg?.decision === 'keep') {
      return `Sheet postcode ${sg.sheet || '(blank)'} kept (map says ${sg.map}); not covered by any depot`;
    }
    if (sg?.decision === 'pending') {
      return `Sheet postcode ${sg.sheet || '(blank)'} and map postcode ${sg.map} are not covered by any depot`;
    }
    return cell(rowIndex, codeField)
      ? `${codeLabel} not covered by any ${isUs ? 'region' : 'depot'}`
      : `Missing ${codeLabel.toLowerCase()}`;
  };

  function handleExport() {
    if (!parsed || !bucket) return;
    const slug = isUnmatched
      ? 'unmatched'
      : bucket.depotName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    downloadCsv(
      sourceRowsCsv(parsed, rowIndexes),
      `${slug}-rows-${new Date().toISOString().slice(0, 10)}.csv`
    );
  }

  const title = isUnmatched
    ? `Unmatched rows (${rowIndexes.length})`
    : `${bucket?.depotName ?? ''} - no service (${rowIndexes.length})`;

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={title}
      size="4xl"
      footer={
        <Group gap={0} justify="space-between" wrap="nowrap">
          <Button variant="ghost" onClick={onClose}>
            Close
          </Button>
          <Button
            variant="neutral"
            size="sm"
            onClick={handleExport}
            disabled={!parsed || rowIndexes.length === 0}
            title="Download these rows in the original file layout"
          >
            Export CSV
          </Button>
        </Group>
      }
    >
      <Box className={classes.box1}>
        <Box fz="xs" className={classes.box2}>
          These rows cannot be imported. Export CSV downloads them in your original
          file layout so you can correct them and import the file again.
        </Box>
        <Box bd="1px solid var(--dd-outline-variant)" bdrs="sm" className={classes.box3}>
          <Table className={classes.table1}>
            <Table.Thead className={classes.thead1}>
              <Table.Tr>
                <Table.Th className={classes.th1}>Row</Table.Th>
                <Table.Th className={classes.th1}>Name / Company</Table.Th>
                <Table.Th className={classes.th1}>Address</Table.Th>
                <Table.Th className={classes.th1}>{isUs ? 'City' : 'Suburb'}</Table.Th>
                <Table.Th className={classes.th1}>{codeLabel}</Table.Th>
                <Table.Th className={classes.th1}>Reason</Table.Th>
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {rowIndexes.map((i) => (
                <Table.Tr key={i} className={classes.tr1}>
                  {/* +2: header row plus 1-based numbering, matching the spreadsheet. */}
                  <Table.Td className={classes.td1}>{i + 2}</Table.Td>
                  <Table.Td className={classes.td1}>{cell(i, 'toCompany') || cell(i, 'toContact') || '-'}</Table.Td>
                  <Table.Td className={classes.td1}>{cell(i, 'toAddress') || '-'}</Table.Td>
                  <Table.Td className={classes.td1}>{cell(i, isUs ? 'toCity' : 'toSuburb') || '-'}</Table.Td>
                  <Table.Td className={classes.td2}>{cell(i, codeField) || '-'}</Table.Td>
                  <Table.Td className={classes.td3}>{reason(i)}</Table.Td>
                </Table.Tr>
              ))}
              {rowIndexes.length === 0 && (
                <Table.Tr>
                  <Table.Td colSpan={6} className={classes.td4}>
                    No rows.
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
