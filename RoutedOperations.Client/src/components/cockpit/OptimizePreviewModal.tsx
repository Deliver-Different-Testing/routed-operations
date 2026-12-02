import { Modal } from '../common/Modal';
import { Button } from '../common/Button';
import { Group, Box } from '@mantine/core';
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
      <table className={classes.c2}>
        <thead className={classes.c3}>
          <tr className={classes.c4}>
            <th className={classes.c5}>Was</th>
            <th className={classes.c5}>Now</th>
            <th className={classes.c6}>Job #</th>
          </tr>
        </thead>
        <tbody>
          {stops.map((s) => (
            <tr key={s.bulkJobId} className={classes.c7}>
              <td className={classes.c8}>{s.originalOrder ?? '-'}</td>
              <td className={classes.c9}>{s.newOrder}</td>
              <td className={classes.c6}>{s.jobNumber ?? s.bulkJobId}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </Modal>
  );
}
