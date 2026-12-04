import { useMemo, useState } from 'react';
import { Table } from '@mantine/core';
import { useQuery } from '@tanstack/react-query';
import { routeViewerService } from '../../services/routeViewerService';
import { Button } from '../common/Button';
import { RvBox } from './RvBox';
import classes from './RvCouriersBox.module.css';

// Route Viewer Couriers box (master Section 7.15). Two-step picker
// mirroring the legacy potentialCourierFleets -> potentialCouriers
// drill-down: the default view lists Fleets (grouped from the
// courier feed) and clicking a fleet drills into that fleet's
// couriers. A small back affordance returns to the Fleets list.
//
// Data source: RVW_stpActiveCouriers via /api/runviewer/couriers
// (the same endpoint used previously; the legacy AngularJS UI also
// derived fleets client-side by grouping on the `fleet` field).
// Auto-poll cadence matches the Run List (25 s).

export interface CourierListRow {
  courierId: number;
  code: string;
  name: string;
  fleet?: string;
  activeJobs?: number;
  isAvailable?: boolean;
  vehicleType?: string;
}

interface FleetGroup {
  name: string;
  couriers: CourierListRow[];
}

interface Props {
  runDate: string;
  /** Fires when a courier row is clicked. Passes the full row so the
   *  parent can (a) narrow the Run List by courierId and (b) render
   *  the courier-location map overlay in the JobDetail pane. */
  onPick?: (courier: CourierListRow) => void;
  /** When true, hide couriers whose isAvailable flag is false. Sourced
   *  from the "Available Couriers Only" checkbox on RvFilterBar
   *  (legacy pickDate.tpl `onlyAvailableCouriers`). Filter is
   *  client-side against the loaded courier feed. */
  availableOnly?: boolean;
}

const UNASSIGNED_FLEET_LABEL = 'Unassigned';

export function RvCouriersBox({ runDate, onPick, availableOnly }: Props) {
  const q = useQuery({
    queryKey: ['rv-couriers-box', runDate],
    queryFn: () => routeViewerService.getActiveCouriers(runDate),
    enabled: !!runDate,
    staleTime: 25_000,
  });

  const allRows = (q.data ?? []) as CourierListRow[];
  const rows = availableOnly ? allRows.filter((c) => c.isAvailable === true) : allRows;

  // Group couriers by fleet name (legacy: Object.keys(groups).map).
  // Couriers with no fleet get bucketed under a stable Unassigned
  // label so operators can still find them in the drill-down.
  const fleets = useMemo<FleetGroup[]>(() => {
    const bucket: Record<string, CourierListRow[]> = {};
    for (const c of rows) {
      const key = c.fleet && c.fleet.trim().length > 0 ? c.fleet : UNASSIGNED_FLEET_LABEL;
      (bucket[key] ??= []).push(c);
    }
    return Object.keys(bucket)
      .sort((a, b) => a.localeCompare(b))
      .map((name) => ({ name, couriers: bucket[name] }));
  }, [rows]);

  const [selectedFleet, setSelectedFleet] = useState<string | null>(null);

  // If the poll refreshes and the previously-selected fleet has no
  // couriers left, drop back to the Fleets list rather than showing
  // a dead subtitle. (Rare, but happens when a fleet's only courier
  // clocks off mid-shift.)
  const activeFleet = selectedFleet && fleets.some((f) => f.name === selectedFleet)
    ? selectedFleet
    : null;

  const fleetCouriers = activeFleet
    ? (fleets.find((f) => f.name === activeFleet)?.couriers ?? [])
    : [];

  const title = activeFleet ? `Couriers for ${activeFleet}` : 'Fleets';

  const backAction = activeFleet ? (
    <Button
      variant="neutral"
      size="sm"
      onClick={() => setSelectedFleet(null)}
      title="Back to Fleets"
    >
      {'← Back to Fleets'}
    </Button>
  ) : undefined;

  return (
    <RvBox title={title} actions={backAction}>
      {!activeFleet && (
        <Table className={classes.c2}>
          <Table.Thead className={classes.c3}>
            <Table.Tr className={classes.c4}>
              <Table.Th className={classes.c5}>Fleet Name</Table.Th>
              <Table.Th className={classes.c6}>Couriers</Table.Th>
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {fleets.map((f) => (
              <Table.Tr
                key={f.name}
                onClick={() => setSelectedFleet(f.name)}
                className={classes.c7}
                title="Click to view couriers in this fleet"
              >
                <Table.Td className={classes.c8}>{f.name}</Table.Td>
                <Table.Td className={classes.c6}>{f.couriers.length}</Table.Td>
              </Table.Tr>
            ))}
            {fleets.length === 0 && !q.isLoading && (
              <Table.Tr>
                <Table.Td className={classes.c9} colSpan={2}>
                  No active couriers for this date.
                </Table.Td>
              </Table.Tr>
            )}
          </Table.Tbody>
        </Table>
      )}

      {activeFleet && (
        <Table className={classes.c2}>
          <Table.Thead className={classes.c3}>
            <Table.Tr className={classes.c4}>
              <Table.Th className={classes.c10}></Table.Th>
              <Table.Th className={classes.c5}>Code</Table.Th>
              <Table.Th className={classes.c5}>Name</Table.Th>
              <Table.Th className={classes.c5}>Vehicle</Table.Th>
              <Table.Th className={classes.c5}>Jobs</Table.Th>
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {fleetCouriers.map((c) => {
              // Highlight low-load couriers per legacy (<=3 active jobs)
              // so operators can pick a spare-capacity driver quickly.
              const lightLoad = (c.activeJobs ?? 0) <= 3;
              return (
                <Table.Tr
                  key={c.courierId}
                  draggable
                  onDragStart={(e) => {
                    // Native HTML5 drag payload. RvRunList's drop
                    // handler reads the courierCode + courierId to
                    // hit /runviewer/jobs/preassign-run. Keep the
                    // payload primitive so no serialisation quirks
                    // with objects.
                    e.dataTransfer.setData('application/rv-courier-code', c.code);
                    e.dataTransfer.setData('application/rv-courier-id', String(c.courierId));
                    e.dataTransfer.effectAllowed = 'move';
                  }}
                  onClick={onPick ? () => onPick(c) : undefined}
                  data-clickable={onPick ? 'true' : undefined}
                  data-light-load={lightLoad ? 'true' : undefined}
                  className={`${classes.c13} ${
                    onPick ? classes.c11 : ''
                  } ${lightLoad ? classes.c12 : ''}`}
                  title="Drag onto a run in the Run List to pre-assign"
                >
                  <Table.Td className={classes.c5}>
                    <span
                      className={`${classes.c16} ${
                        c.isAvailable ? classes.c14 : classes.c15
                      }`}
                      title={c.isAvailable ? 'Available' : 'Offline'}
                    />
                  </Table.Td>
                  <Table.Td className={classes.c17}>{c.code}</Table.Td>
                  <Table.Td className={classes.c18}>{c.name}</Table.Td>
                  <Table.Td className={classes.c19}>
                    {c.vehicleType ?? '-'}
                  </Table.Td>
                  <Table.Td className={classes.c6}>{c.activeJobs ?? 0}</Table.Td>
                </Table.Tr>
              );
            })}
            {fleetCouriers.length === 0 && !q.isLoading && (
              <Table.Tr>
                <Table.Td className={classes.c9} colSpan={5}>
                  No couriers in this fleet.
                </Table.Td>
              </Table.Tr>
            )}
          </Table.Tbody>
        </Table>
      )}
    </RvBox>
  );
}
