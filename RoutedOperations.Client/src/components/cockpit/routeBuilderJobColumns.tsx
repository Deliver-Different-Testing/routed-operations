import { Text } from '@mantine/core';
import type { BulkJob } from '../../types';
import type { JobsTableColumn } from '../common/jobs-table/jobsTableColumns';
import { jobsTableCellClasses as cells } from '../common/jobs-table/JobsTable';
import { STOP_KIND_LABEL, STOP_KIND_SHORT, stopKindOf, type StopKind } from '../../lib/stopKind';
import { jobDockStateDetail, type JobDockStatus } from '../../lib/jobDockState';
import { JobDockDot } from '../common/jobs-table/JobDockDot';
import { EstWindowCell } from '../common/jobs-table/EstWindowCell';
import { estClock } from '../../lib/estWindow';

/**
 * Route Builder jobs list columns (Part 6 R1). Ids and labels match the Route
 * Viewer registry (pages/route-viewer/routeViewerJobColumns.tsx) where the
 * meaning is the same; Route Builder adds zip and run.
 *
 * sortKey is the field CockpitState's sortJobs understands (lib/sortLists.ts
 * jobFieldGetter) and is what saved filter presets store, so keep these
 * values even where the id differs (address -> toAddress, city -> toSuburb).
 *
 * stopKinds (Part 4) is the cockpit's classifyStopKinds map; without it the
 * P/D column falls back to the stored StopKind, then Delivery.
 *
 * dockStates (Part 5 R5) is the cockpit's jobDockState map. The status dot
 * column id is 'dockState', not 'status': Route Viewer's 'status' column is
 * the tucJob status (RvStatus), a different thing, and the same id must mean
 * the same thing on both pages. Without dockStates the column is omitted.
 *
 * eta / estWindow (Part 3) read the saved run estimate (tblBulkJob.Est*,
 * naive tenant-local strings); isUsTenant picks the 12h clock. The window is
 * flagged when it reaches outside the booked schedule window.
 */
export function routeBuilderJobColumns(
  zipLabel: string,
  stopKinds?: ReadonlyMap<number, StopKind>,
  dockStates?: ReadonlyMap<number, JobDockStatus>,
  isUsTenant = false,
): JobsTableColumn<BulkJob>[] {
  const dockColumn: JobsTableColumn<BulkJob>[] = dockStates
    ? [{
        id: 'dockState', label: 'Dock', width: 44, defaultVisible: true,
        cellTitle: (j) => {
          const s = dockStates.get(j.bulkJobId);
          return s ? jobDockStateDetail(j, s) : '';
        },
        render: (j) => {
          const s = dockStates.get(j.bulkJobId);
          return s ? <JobDockDot status={s} title={jobDockStateDetail(j, s)} /> : null;
        },
      }]
    : [];
  return [
    ...dockColumn,
    { id: 'client', label: 'Client', width: 80, defaultVisible: true, sortKey: 'clientCode',
      render: (j) => j.clientCode },
    { id: 'jobNumber', label: 'Job #', width: 110, defaultVisible: true, sortKey: 'jobNumber',
      cellClassName: cells.mono,
      render: (j) => (
        <>
          {j.jobNumber}
          {!j.deliveryLatitude && <Text title="Missing GPS coordinates" component="span" ml={4}>!</Text>}
        </>
      ) },
    { id: 'bookDate', label: 'D Date', width: 70, defaultVisible: true, sortKey: 'bookDate',
      render: (j) => (j.bookDate ? formatDate(j.bookDate) : '') },
    { id: 'bookTime', label: 'R Time', width: 70, defaultVisible: true, sortKey: 'bookTime',
      render: (j) => (j.bookTime ? formatTime(j.bookTime) : '') },
    { id: 'eta', label: 'ETA', width: 60, defaultVisible: true,
      render: (j) => estClock(j.estArrival, isUsTenant) },
    { id: 'estWindow', label: 'Est. window', width: 90, defaultVisible: true,
      render: (j) => (
        <EstWindowCell
          estWindowStart={j.estWindowStart} estWindowEnd={j.estWindowEnd}
          bookedStart={j.scheduleWindowStart} bookedEnd={j.scheduleWindowEnd}
          isUsTenant={isUsTenant}
        />
      ) },
    { id: 'address', label: 'Address', width: 190, defaultVisible: true, sortKey: 'toAddress',
      cellClassName: cells.ellipsisWide,
      cellTitle: (j) => j.toAddress ?? '',
      render: (j) => j.toAddress ?? '' },
    { id: 'city', label: 'City', width: 130, defaultVisible: true, sortKey: 'toSuburb',
      cellClassName: cells.ellipsis,
      render: (j) => j.toSuburb },
    { id: 'zip', label: zipLabel, width: 70, defaultVisible: true, sortKey: 'toPostCode',
      render: (j) => j.toPostCode },
    // Part 4 R3. Not sortable: the kind is derived client-side, sortJobs
    // only knows stored fields.
    { id: 'stopKind', label: 'P/D', width: 50, defaultVisible: true,
      cellTitle: (j) => STOP_KIND_LABEL[stopKindOf(j, stopKinds)],
      render: (j) => STOP_KIND_SHORT[stopKindOf(j, stopKinds)] },
    { id: 'courier', label: 'Courier', width: 130, defaultVisible: true, sortKey: 'courierName',
      cellClassName: cells.ellipsis,
      cellTitle: (j) => j.courierName ?? '',
      render: (j) => j.courierName ?? '' },
    { id: 'speed', label: 'Speed', width: 90, defaultVisible: true, sortKey: 'speedName',
      render: (j) => j.speedName ?? j.speed },
    { id: 'run', label: 'Run', width: 110, defaultVisible: true, sortKey: 'runName',
      render: (j) => j.runName ?? '' },
  ];
}

function formatTime(iso: string): string {
  try {
    const d = new Date(iso);
    return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
  } catch {
    return '';
  }
}

function formatDate(iso: string): string {
  try {
    const d = new Date(iso);
    return String(d.getDate()).padStart(2, '0') + '/' + String(d.getMonth() + 1).padStart(2, '0');
  } catch {
    return '';
  }
}
