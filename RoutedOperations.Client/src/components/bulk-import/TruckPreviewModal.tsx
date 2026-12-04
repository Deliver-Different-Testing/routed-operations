import { Modal } from '../common/Modal';
import { Button } from '../common/Button';
import { truckPreviewTotals, type WizardState } from './wizardState';
import { Group, Box, SimpleGrid, Text, Table } from '@mantine/core';

import classes from './TruckPreviewModal.module.css';
interface Props {
  open: boolean;
  state: WizardState;
  onBack: () => void;
  onImport: () => void;
  onCancel: () => void;
  importing: boolean;
}

// Truck rows are NZ only, so the currency is always NZD.
const money = (v: number | null) =>
  v == null ? '' : v.toLocaleString(undefined, { style: 'currency', currency: 'NZD' });

/**
 * TruckPreviewModal - the last stop before /import when a truck speed is in
 * play. Shows the price /bulk-import/truck-preview worked out for each truck
 * row, and flags in amber the rows the import would refuse, with the reason.
 * Importing still runs the same checks, and refused rows still reach the summary.
 */
export function TruckPreviewModal({ open, state, onBack, onImport, onCancel, importing }: Props) {
  const preview = state.truckPreview;
  const rows = preview?.rows ?? [];
  const totals = truckPreviewTotals(preview);
  const other = preview?.otherRowCount ?? 0;
  // The server sends a customer no rate or fuel, and tells us which view to draw.
  const customer = preview?.customerPricing === true;

  return (
    <Modal
      open={open}
      onClose={onCancel}
      title="Check Truck Prices"
      size="6xl"
      loading={importing}
      loadingMessage="Importing jobs for this depot..."
      footer={
        <Group gap={0} justify="space-between" wrap="nowrap">
          <Button variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
          <Group gap={8} align="stretch" wrap="nowrap">
            <Button variant="neutral" onClick={onBack} disabled={importing}>
              Back
            </Button>
            <Button variant="primary" onClick={onImport} disabled={importing}>
              Import {totals.importCount} job{totals.importCount === 1 ? '' : 's'}
            </Button>
          </Group>
        </Group>
      }
    >
      <Box className={classes.box1}>
        <SimpleGrid cols={3} spacing="sm">
          <Box bd="1px solid var(--dd-outline-variant)" bdrs="sm" p="sm" className={classes.box2}>
            <Box fz="xs" className={classes.box3}>Truck jobs to import</Box>
            <Box fw={600} c="green" className={classes.box4} data-testid="truck-preview-count">
              {totals.wouldImport}
            </Box>
          </Box>
          <div
            className={`${classes.div1} ${ totals.wouldReject > 0 ? classes.div2 : classes.div3 }`}
          >
            <Box fz="xs" className={classes.box3}>Would be rejected</Box>
            <div
              className={`${classes.div4} ${totals.wouldReject > 0 ? classes.div5 : classes.div6}`}
              data-testid="truck-preview-rejected-count"
            >
              {totals.wouldReject}
            </div>
          </div>
          <Box bd="1px solid var(--dd-outline-variant)" bdrs="sm" p="sm" className={classes.box2}>
            <Box fz="xs" className={classes.box3}>{customer ? 'Total price (Excl GST)' : 'Total price (rate + fuel)'}</Box>
            <Box fw={600} className={classes.box5} data-testid="truck-preview-total">
              {money(totals.totalPrice)}
            </Box>
          </Box>
        </SimpleGrid>

        {state.importError && (
          <Text
            data-testid="truck-preview-import-error"
            role="alert"
            component="p" fz="xs" c="red" bd="1px solid var(--dd-outline-variant)" bdrs="sm" px={8} py={6} className={classes.text1}
          >
            Import failed: {state.importError}
          </Text>
        )}

        {other > 0 && (
          <Text component="p" fz="xs" className={classes.box3} data-testid="truck-preview-other">
            {other} other job{other === 1 ? ' is' : 's are'} not on a truck speed and will be priced at import as usual.
          </Text>
        )}

        <Box bd="1px solid var(--dd-outline-variant)" bdrs="sm" mah={384} className={classes.box6}>
          <Table className={classes.table1}>
            <Table.Thead className={classes.thead1}>
              <Table.Tr>
                <Table.Th className={classes.th1}>Job Number</Table.Th>
                <Table.Th className={classes.th1}>Speed</Table.Th>
                <Table.Th className={classes.th1}>From</Table.Th>
                <Table.Th className={classes.th1}>To</Table.Th>
                <Table.Th className={classes.th2}>Pallets</Table.Th>
                {!customer && <Table.Th className={classes.th2}>Rate</Table.Th>}
                {!customer && <Table.Th className={classes.th2}>Fuel</Table.Th>}
                <Table.Th className={classes.th2}>{customer ? 'Price (Excl GST)' : 'Price'}</Table.Th>
                {customer && <Table.Th className={classes.th2}>Price (Incl GST)</Table.Th>}
                <Table.Th className={classes.th1}>Reason</Table.Th>
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {rows.map((r) => {
                const amber = r.wouldImport && r.warningLevel === 'amber';
                return (
                <Table.Tr
                  key={r.rowIndex}
                  data-testid="truck-preview-row"
                  data-rejected={r.wouldImport ? undefined : 'true'}
                  data-warning={amber ? 'amber' : undefined}
                  className={`${classes.tr1} ${!r.wouldImport || amber ? classes.tr2 : ''}`}
                >
                  <Table.Td className={classes.td1}>{r.jobNumber ?? 'Assigned at import'}</Table.Td>
                  <Table.Td className={classes.td1}>{r.speedName ?? ''}</Table.Td>
                  <Table.Td className={classes.td1}>{r.fromSuburb ?? ''}</Table.Td>
                  <Table.Td className={classes.td1}>{r.toSuburb ?? ''}</Table.Td>
                  <Table.Td className={classes.td2}>{r.quantity ?? ''}</Table.Td>
                  {!customer && <Table.Td className={classes.td2}>{money(r.rate)}</Table.Td>}
                  {!customer && <Table.Td className={classes.td2}>{money(r.fuel)}</Table.Td>}
                  <Table.Td className={classes.td3} data-testid="truck-preview-price">
                    {money(r.amount)}
                    {r.ratedManually && (
                      <Box fw={400} className={classes.box3} data-testid="truck-preview-manual">
                        Rated manually
                      </Box>
                    )}
                    {customer && (r.priceLines?.length ?? 0) > 0 && (
                      <Box fw={400} className={classes.box3} data-testid="truck-preview-lines">
                        {r.priceLines!.map((l, i) => (
                          <div key={i}>{l.label}: {money(l.amount)}</div>
                        ))}
                      </Box>
                    )}
                  </Table.Td>
                  {customer && (
                    <Table.Td className={classes.td2} data-testid="truck-preview-price-incl">
                      {money(r.amountInclGst ?? null)}
                    </Table.Td>
                  )}
                  <Table.Td
                    className={`${classes.td4} ${r.wouldImport && !amber ? classes.td5 : classes.td6}`}
                    data-testid="truck-preview-reason"
                  >
                    {r.reason ?? r.warning ?? ''}
                  </Table.Td>
                </Table.Tr>
                );
              })}
            </Table.Tbody>
          </Table>
        </Box>
      </Box>
    </Modal>
  );
}
