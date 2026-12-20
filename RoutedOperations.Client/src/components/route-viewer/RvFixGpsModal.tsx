import { useMemo } from 'react';
import { FixGpsModal, type FixGpsEditedAddress, type FixGpsJob } from '../cockpit/FixGpsModal';
import { routeViewerService, type BulkJob } from '../../services/routeViewerService';
import { useToast } from '../../context/ToastContext';

// Part 6 R3: Route Viewer's "Update GPS..." uses the Route Builder FixGpsModal
// in editable-address mode. This adapter maps the Route Viewer row onto the
// fields FixGpsModal reads and saves through POST /api/runviewer/jobs/gps
// with the same body the old RvGpsEditModal sent.

interface Props {
  job: BulkJob;
  leg: 'pickup' | 'delivery';
  onClose: () => void;
  onSaved: () => void;
}

const coord = (v: number | string | null | undefined): string | null =>
  v == null || v === '' ? null : String(v);

/** Route Viewer row -> FixGpsModal job. The run-jobs endpoint carries the
 *  delivery pin as toLat / toLng (RouteViewerRunService.MapRawBulkJobRowToDto),
 *  so those win over deliveryLatitude, as in the old modal. */
export function toFixGpsJob(job: BulkJob): FixGpsJob {
  return {
    bulkJobId: job.bulkJobId,
    jobNumber: job.jobNumber ?? String(job.bulkJobId),
    fromAddress: job.fromAddress,
    fromSuburb: job.fromSuburb,
    fromPostCode: job.fromPostCode,
    toAddress: job.toAddress,
    toSuburb: job.toSuburb,
    toPostCode: job.toPostCode,
    pickUpLatitude: coord(job.pickUpLatitude),
    pickUpLongitude: coord(job.pickUpLongitude),
    deliveryLatitude: coord(job.toLat ?? job.deliveryLatitude),
    deliveryLongitude: coord(job.toLng ?? job.deliveryLongitude),
  };
}

export function RvFixGpsModal({ job, leg, onClose, onSaved }: Props) {
  const toast = useToast();
  const fixJob = useMemo(() => toFixGpsJob(job), [job]);

  const save = async (
    _jobId: number,
    side: 'ToAddress' | 'FromAddress',
    lat: string,
    lng: string,
    _postCode: string,
    edited?: FixGpsEditedAddress,
  ) => {
    // editableAddress is always on here, so FixGpsModal always passes `edited`.
    // Never fall back to blanks: that would wipe the stored address.
    if (!edited) throw new Error('Address fields missing; nothing saved.');
    const fields = edited;
    const postCodeNum = parseInt(fields.postCode, 10);
    await routeViewerService.updateJobGps({
      bulkJobId: job.bulkJobId,
      leg: side === 'FromAddress' ? 'pickup' : 'delivery',
      address: fields.address,
      suburb: fields.suburb,
      postCode: Number.isFinite(postCodeNum) ? postCodeNum : null,
      latitude: Number(lat),
      longitude: Number(lng),
    });
    toast.show('GPS updated', 'success');
    onSaved();
  };

  return (
    <FixGpsModal
      open
      job={fixJob}
      defaultLeg={leg === 'pickup' ? 'FromAddress' : 'ToAddress'}
      editableAddress
      onClose={onClose}
      onSave={save}
    />
  );
}
