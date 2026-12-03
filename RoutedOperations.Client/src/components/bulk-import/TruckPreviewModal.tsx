import { Modal } from '../common/Modal';
import { Button } from '../common/Button';
import { truckPreviewTotals, type WizardState } from './wizardState';
import { Group, Box, SimpleGrid, Text } from '@mantine/core';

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
          <table className={classes.table1}>
            <thead className={classes.thead1}>
              <tr>
                <th className={classes.th1}>Job Number</th>
                <th className={classes.th1}>Speed</th>
                <th className={classes.th1}>From</th>
                <th className={classes.th1}>To</th>
                <th className={classes.th2}>Pallets</th>
                {!customer && <th className={classes.th2}>Rate</th>}
                {!customer && <th className={classes.th2}>Fuel</th>}
                <th className={classes.th2}>{customer ? 'Price (Excl GST)' : 'Price'}</th>
                {customer && <th className={classes.th2}>Price (Incl GST)</th>}
                <th className={classes.th1}>Reason</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const amber = r.wouldImport && r.warningLevel === 'amber';
                return (
                <tr
                  key={r.rowIndex}
                  data-testid="truck-preview-row"
                  data-rejected={r.wouldImport ? undefined : 'true'}
                  data-warning={amber ? 'amber' : undefined}
                  className={`${classes.tr1} ${!r.wouldImport || amber ? classes.tr2 : ''}`}
                >
                  <td className={classes.td1}>{r.jobNumber ?? 'Assigned at import'}</td>
                  <td className={classes.td1}>{r.speedName ?? ''}</td>
                  <td className={classes.td1}>{r.fromSuburb ?? ''}</td>
                  <td className={classes.td1}>{r.toSuburb ?? ''}</td>
                  <td className={classes.td2}>{r.quantity ?? ''}</td>
                  {!customer && <td className={classes.td2}>{money(r.rate)}</td>}
                  {!customer && <td className={classes.td2}>{money(r.fuel)}</td>}
                  <td className={classes.td3} data-testid="truck-preview-price">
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
                  </td>
                  {customer && (
                    <td className={classes.td2} data-testid="truck-preview-price-incl">
                      {money(r.amountInclGst ?? null)}
                    </td>
                  )}
                  <td
                    className={`${classes.td4} ${r.wouldImport && !amber ? classes.td5 : classes.td6}`}
                    data-testid="truck-preview-reason"
                  >
                    {r.reason ?? r.warning ?? ''}
                  </td>
                </tr>
                );
              })}
            </tbody>
          </table>
        </Box>
      </Box>
    </Modal>
  );
}
