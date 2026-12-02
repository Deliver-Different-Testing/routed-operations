import { Modal } from '../common/Modal';
import { Button } from '../common/Button';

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
        <div className="flex justify-end gap-2">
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
        </div>
      }
    >
      <div className="text-xs text-[color:var(--mantine-color-dimmed)] mb-2">
        RouteSavvy returned this stop order for {stops.length} deliveries.
        Confirm to persist onto <code>tblBulkJobRun.PickRunOrder</code>.
      </div>
      <table className="w-full text-xs">
        <thead className="bg-[color:var(--mantine-color-default-hover)]">
          <tr className="text-left text-[color:var(--mantine-color-dimmed)]">
            <th className="px-2 py-1 w-16">Was</th>
            <th className="px-2 py-1 w-16">Now</th>
            <th className="px-2 py-1">Job #</th>
          </tr>
        </thead>
        <tbody>
          {stops.map((s) => (
            <tr key={s.bulkJobId} className="border-t border-[color:var(--dd-outline-variant)]">
              <td className="px-2 py-1 text-[color:var(--mantine-color-dimmed)]">{s.originalOrder ?? '-'}</td>
              <td className="px-2 py-1 font-medium text-[color:var(--mantine-color-grape-text)]">{s.newOrder}</td>
              <td className="px-2 py-1">{s.jobNumber ?? s.bulkJobId}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </Modal>
  );
}
