import { Modal } from '../common/Modal';
import { Button } from '../common/Button';
import { Group, Box, Table } from '@mantine/core';
import classes from './OptimizePreviewModal.module.css';

export interface OptimizeStop {
  bulkJobId: number;
  jobNumber: string | null;
  originalOrder: number | null;
  newOrder: number;
}

interface Props {
  open: boolean;
  runName: string;
  stops: OptimizeStop[];
  onClose: () => void;
  onConfirm: () => Promise<void>;
}

export function OptimizePreviewModal({ open, runName, stops, onClose, onConfirm }: Props) {
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={`Optimise "${runName}" - preview`}
      footer={
        <Group gap={8} align="stretch" justify="flex-end" wrap="nowrap">
          <Button variant="neutral" size="sm" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            size="sm"
            data-primary="true"
            onClick={async () => { await onConfirm(); }}
          >
            Apply new order
          </Button>
        </Group>
      }
    >
      <Box fz="xs" mb={8} className={classes.c1}>
        RouteSavvy returned this stop order for {stops.length} deliveries.
        Confirm to persist onto <code>tblBulkJobRun.PickRunOrder</code>.
      </Box>
      <Table className={classes.c2}>
        <Table.Thead className={classes.c3}>
          <Table.Tr className={classes.c4}>
            <Table.Th className={classes.c5}>Was</Table.Th>
            <Table.Th className={classes.c5}>Now</Table.Th>
            <Table.Th className={classes.c6}>Job #</Table.Th>
          </Table.Tr>
        </Table.Thead>
        <Table.Tbody>
          {stops.map((s) => (
            <Table.Tr key={s.bulkJobId} className={classes.c7}>
              <Table.Td className={classes.c8}>{s.originalOrder ?? '-'}</Table.Td>
              <Table.Td className={classes.c9}>{s.newOrder}</Table.Td>
              <Table.Td className={classes.c6}>{s.jobNumber ?? s.bulkJobId}</Table.Td>
            </Table.Tr>
          ))}
        </Table.Tbody>
      </Table>
    </Modal>
  );
}
