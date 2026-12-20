import { Text } from '@mantine/core';
import type { JobsTableColumn } from '../../components/common/jobs-table/jobsTableColumns';
import { jobsTableCellClasses as cells } from '../../components/common/jobs-table/JobsTable';
import { RvStatus } from '../../components/route-viewer/RvProgress';
import { tenantDateFromSpString, tenantTimeFromSpString } from '../../lib/tenantDate';
import type { BulkJob } from '../../services/routeViewerService';
import { JobDockDot } from '../../components/common/jobs-table/JobDockDot';
import { jobDockStatus, jobDockStateDetail } from '../../lib/jobDockState';
import { estClock } from '../../lib/estWindow';
import { EstWindowCell } from '../../components/common/jobs-table/EstWindowCell';
import classes from './RunViewer.module.css';

// Per-row Address / City side, matching legacy showsPickupSideForRow +
// runBuilder.tpl:
//   Inbound   -> always pickup side.
//   Outbound  -> always delivery side.
//   Combined  -> per-row: LHP shows pickup, everything else shows delivery.
// Rolls up to: "LHP row shows pickup" (works uniformly because Inbound is
// already LHP-only and Outbound already excludes LHP).
function showsPickupSide(j: BulkJob): boolean {
  return (j.jobNumber ?? '').trim().toUpperCase().endsWith('LHP');
}

function rowAddress(j: BulkJob): string {
  return showsPickupSide(j) ? (j.fromAddress ?? '-') : (j.toAddress ?? '-');
}

// Missing-GPS warning per legacy runBuilder.tpl:37,40: LHP rows check pickup
// lat (fromLat), other rows check delivery lat (toLat). Operators use this to
// spot jobs that will fail routing before drilling into the Detail panel.
function rowLatMissing(j: BulkJob): boolean {
  return showsPickupSide(j) ? j.pickUpLatitude == null : j.toLat == null;
}

/**
 * Route Viewer run jobs grid columns. Ids are shared with the Route Builder
 * registry where the meaning is the same, so one saved layout reads the same
 * on both pages. sortKey is the BulkJob field the run-jobs memo sorts on.
 *
 * runDate (Part 5 R5) drives the 'dockState' dot: "confirmed for today"
 * means confirmed for the run date. The facts come from RVW_stpBulkRunJobs.
 */
export function routeViewerJobColumns(isUsTenant: boolean, runDate?: string): JobsTableColumn<BulkJob>[] {
  return [
    { id: 'dockState', label: 'Dock', width: 44, defaultVisible: true,
      cellTitle: (j) => jobDockStateDetail(j, jobDockStatus(j, runDate)),
      render: (j) => {
        const s = jobDockStatus(j, runDate);
        return <JobDockDot status={s} title={jobDockStateDetail(j, s)} />;
      } },
    { id: 'status', label: 'Status', width: 80, defaultVisible: true, sortKey: 'jobStatus',
      render: (j) => <RvStatus jobCode={j.jobStatus} /> },
    { id: 'client', label: 'Client', width: 80, defaultVisible: true, sortKey: 'clientCode',
      render: (j) => j.clientCode ?? '-' },
    { id: 'jobNumber', label: 'Job #', width: 110, defaultVisible: true, sortKey: 'jobNumber',
      cellClassName: cells.mono,
      render: (j) => (
        <>
          {j.jobNumber ?? '-'}
          {j.isRouteMaster && (
            <Text
              component="span" ml={4} display="inline-block" px={4} bdrs="sm" className={classes.c14}
              title="Route pay job: not a delivery, never sent to the driver's phone"
            >
              Route pay
            </Text>
          )}
        </>
      ) },
    // Legacy tenantDate / tenantDateTime filter behaviour:
    //   NZ -> dd/MM/yyyy + HH:mm (24h)
    //   US -> MM/dd/yyyy + h:mm AM/PM (12h)
    // SP already emits dd/MM/yyyy + HH:mm:ss so the helpers just re-shape it.
    { id: 'bookDate', label: 'D Date', width: 90, defaultVisible: true, sortKey: 'bookDate',
      render: (j) => tenantDateFromSpString(j.bookDate, isUsTenant) || '-' },
    { id: 'bookTime', label: 'R Time', width: 70, defaultVisible: true, sortKey: 'bookTime',
      render: (j) => tenantTimeFromSpString(j.bookTime, isUsTenant) || '-' },
    // Part 3. Route Viewer rows carry no booked schedule window, so the
    // out-of-window flag only shows on Route Builder.
    { id: 'eta', label: 'ETA', width: 60, defaultVisible: true,
      render: (j) => estClock(j.estArrival, isUsTenant) || '-' },
    { id: 'estWindow', label: 'Est. window', width: 90, defaultVisible: true,
      render: (j) => (
        <EstWindowCell estWindowStart={j.estWindowStart} estWindowEnd={j.estWindowEnd} isUsTenant={isUsTenant} />
      ) },
    { id: 'address', label: 'Address', width: 190, defaultVisible: true, sortKey: 'toAddress',
      cellClassName: cells.ellipsisWide,
      cellTitle: (j) => (rowLatMissing(j) ? `${rowAddress(j)} (GPS missing)` : rowAddress(j)),
      render: (j) => (
        <>
          {rowAddress(j)}
          {rowLatMissing(j) && (
            <Text
              component="span" ml={4} display="inline-flex" w={16} h={16} fw={700} className={classes.c16}
              title="GPS missing - job will fail routing"
              aria-label="GPS missing"
            >
              !
            </Text>
          )}
        </>
      ) },
    { id: 'city', label: 'City', width: 130, defaultVisible: true, sortKey: 'toCity',
      cellClassName: cells.ellipsis,
      render: (j) => (showsPickupSide(j)
        ? (j.fromCity ?? j.fromSuburb ?? '-')
        : (j.toCity ?? j.toSuburb ?? '-')) },
    { id: 'agent', label: 'Agent/NP', width: 110, defaultVisible: true, sortKey: 'agentName',
      render: (j) => (
        <>
          {j.agentName || '-'}
          {j.isNpAgent && (
            <Text component="span" ml={4} display="inline-block" c="white" px={4} bdrs="sm" className={classes.c18}>NP</Text>
          )}
        </>
      ) },
    { id: 'courier', label: 'Courier', width: 130, defaultVisible: true, sortKey: 'courierName',
      render: (j) => (j.courierName?.trim()
        ? (j.courierCode ? `${j.courierName}:${j.courierCode}` : j.courierName)
        : '-') },
    { id: 'speed', label: 'Speed', width: 90, defaultVisible: true, sortKey: 'speedName',
      render: (j) => j.speedName ?? j.speed ?? '-' },
  ];
}
