import { Modal } from '../common/Modal';
import { Button } from '../common/Button';
import { Group, Box, Table } from '@mantine/core';
import classes from './BuildAlertModal.module.css';

export interface BuildBucketPreview {
  key: string;
  hhmm: string | null;
  jobCount: number;
  // Human-readable window label for delivery-window mode. Optional so
  // Max Boxes mode buckets can render without a window.
  windowLabel?: string | null;
}

export interface BuildSkipReport {
  missingWindow: number;
  missingCubic: number;
  missingPostcode: number;
}

interface Props {
  open: boolean;
  buckets: BuildBucketPreview[];
  skips: BuildSkipReport;
  totalValid: number;
  onCancel: () => void;
  onConfirm: () => void;
}

/**
 * Pre-build preview modal (P1.11, legacy homeControl.js:3657-3685
 * buildMultiWindowInfoHtml). Renders the buckets that are about to be
 * built so operators can eyeball the schedule window mix, expected job
 * counts, and any skipped rows before firing the build.
 *
 * Replaces the earlier toast-only path in CockpitPage.doBuildRuns. The
 * confirm button fires the caller-supplied onConfirm; cancel closes with
 * no side effects.
 */
export function BuildAlertModal({
  open,
  buckets,
  skips,
  totalValid,
  onCancel,
  onConfirm,
}: Props) {
  const hasSkips =
    skips.missingWindow > 0 || skips.missingCubic > 0 || skips.missingPostcode > 0;
  return (
    <Modal
      open={open}
      onClose={onCancel}
      title={`Confirm build - ${buckets.length} run bucket(s), ${totalValid} valid job(s)`}
      footer={
        <Group gap={8} align="stretch" justify="flex-end" wrap="nowrap">
          <Button variant="neutral" size="sm" onClick={onCancel}>Cancel</Button>
          <Button
            variant="secondary"
            size="sm"
            onClick={onConfirm}
            disabled={buckets.length === 0}
            data-primary="true"
          >
            {buckets.length === 0 ? 'Nothing to build' : `Build ${buckets.length} bucket(s)`}
          </Button>
        </Group>
      }
    >
      <Box fz="sm" className={classes.c1}>
        {hasSkips && (
          <Box p={8} bd="1px solid var(--mantine-color-orange-filled)" bg="var(--mantine-color-orange-light)" bdrs="sm" fz="xs" className={classes.c2}>
            <Box fw={500} c="orange">Skipped rows in this build:</Box>
            {skips.missingWindow > 0 && (
              <div>- {skips.missingWindow} missing schedule window</div>
            )}
            {skips.missingCubic > 0 && (
              <div>- {skips.missingCubic} missing cubic data (vehicle capacity mode)</div>
            )}
            {skips.missingPostcode > 0 && (
              <div>- {skips.missingPostcode} missing postcode (max boxes mode)</div>
            )}
          </Box>
        )}
        {buckets.length === 0 ? (
          <Box c="orange" fz="xs">
            No buckets formed. Adjust the selection or the build config and try again.
          </Box>
        ) : (
          <Table className={classes.c3}>
            <Table.Thead className={classes.c4}>
              <Table.Tr className={classes.c5}>
                <Table.Th className={classes.c6}>Bucket</Table.Th>
                {buckets.some((b) => b.windowLabel) && (
                  <Table.Th className={classes.c6}>Window</Table.Th>
                )}
                <Table.Th className={classes.c7}>Jobs</Table.Th>
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {buckets.map((b) => (
                <Table.Tr key={`${b.key}-${b.hhmm ?? ''}`} className={classes.c8}>
                  <Table.Td className={classes.c9}>
                    {b.hhmm ? `DW${b.hhmm}` : b.key}
                  </Table.Td>
                  {buckets.some((x) => x.windowLabel) && (
                    <Table.Td className={classes.c10}>{b.windowLabel ?? ''}</Table.Td>
                  )}
                  <Table.Td className={classes.c11}>{b.jobCount}</Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        )}
        <Box className={classes.c12}>
          Each bucket may split into multiple runs after the vehicle-capacity /
          max-boxes / window-fit checks. This preview shows the pre-split shape.
        </Box>
      </Box>
    </Modal>
  );
}
