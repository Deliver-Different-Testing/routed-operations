import { useQuery } from '@tanstack/react-query';
import { Table } from '@mantine/core';
import { routeViewerService } from '../../services/routeViewerService';
import { RvBox } from './RvBox';
import classes from './RvOverviewBox.module.css';
import { NoData } from '../../components/common/no-data';
import { Icon } from '../../components/common/icon/Icon';
import { Inbox } from 'lucide-react';

// Region roll-up box (master Section 7.14). One row per region with
// REGION / TOTAL / SORT SCAN / RUN SCAN / PICKED UP / TODO columns. Row
// click narrows the parent's region filter to just that region so the
// operator can drill into a specific area. Auto-polled with the run
// list at 25s cadence (parent invalidates this query key).
//
// Fields sourced from the `RVW_stpRunOverview` SP (see
// RouteViewerRunService.GetRunRegionOverviewAsync). Matches legacy
// `RegionOverview` viewmodel: `class` drives the row's percent-bar
// colour ("green" / "orange" / "red"), Percent drives its width.

interface OverviewRow {
  regionId: number;
  region: string | null;
  total: number;
  sortScan: number;
  runScan: number;
  pickedUp: number;
  toDo: number;
  percent: number;
  class: string | null;
  active: boolean;
}

interface Props {
  runDate: string;
  onRegionPick?: (regionId: number) => void;
  /** Filter panel state. Forwarded to the SP so overview totals scope
   *  to the current Client / Region / Speed selection instead of
   *  showing tenant-wide numbers that disagree with the Run List below. */
  clientIds?: number[];
  regionIds?: number[];
  speedIds?: number[];
}

export function RvOverviewBox({ runDate, onRegionPick, clientIds, regionIds, speedIds }: Props) {
  const query = useQuery({
    // Filter values live in the key so a filter toggle refetches
    // instead of serving cached tenant-wide totals.
    queryKey: [
      'rv-overview', runDate,
      (clientIds ?? []).join(','),
      (regionIds ?? []).join(','),
      (speedIds ?? []).join(','),
    ],
    queryFn: () => routeViewerService.getRegionOverview(runDate, { clientIds, regionIds, speedIds }),
    enabled: !!runDate,
    staleTime: 5_000,
  });

  const rows = (query.data ?? []) as OverviewRow[];

  return (
    <RvBox title="Overview">
      <Table className={classes.c1}>
        <Table.Thead className={classes.c2}>
          <Table.Tr className={classes.c3}>
            <Table.Th className={classes.c4}>Region</Table.Th>
            <Table.Th className={classes.c4}>Total</Table.Th>
            <Table.Th className={classes.c4}>Sort Scan</Table.Th>
            <Table.Th className={classes.c4}>Run Scan</Table.Th>
            <Table.Th className={classes.c4}>Picked Up</Table.Th>
            <Table.Th className={classes.c5}>Todo</Table.Th>
          </Table.Tr>
        </Table.Thead>
        <Table.Tbody>
          {rows.map((r) => {
            // Legacy tints the row background with the .class colour
            // (green / orange / red) at Percent% width, giving each
            // region a mini progress bar. Match that by absolute-
            // positioning a coloured strip behind the cells.
            const barColour = r.class === 'green' ? classes.k1
              : r.class === 'orange' ? classes.k2
              : r.class === 'red' ? classes.k3
              : classes.k4;
            return (
              <Table.Tr
                key={r.regionId}
                className={`${classes.c7} ${
                  onRegionPick ? classes.c6 : ''
                }`}
                onClick={onRegionPick ? () => onRegionPick(r.regionId) : undefined}
              >
                <Table.Td className={classes.c8}>
                  <div
                    className={`${classes.c9} ${barColour} ${classes.c10}`}
                    style={{ width: `${Math.max(0, Math.min(100, Number(r.percent) || 0))}%` }}
                  />
                  {r.region ?? '-'}
                </Table.Td>
                <Table.Td className={classes.c4}>{r.total}</Table.Td>
                <Table.Td className={classes.c4}>{r.sortScan}</Table.Td>
                <Table.Td className={classes.c4}>{r.runScan}</Table.Td>
                <Table.Td className={classes.c4}>{r.pickedUp}</Table.Td>
                <Table.Td className={classes.c11}>{r.toDo}</Table.Td>
              </Table.Tr>
            );
          })}
          {rows.length === 0 && !query.isLoading && (
            <Table.Tr>
              <Table.Td className={classes.c12} colSpan={6}>
                <NoData compact icon={<Icon lucide={Inbox} />} title="No jobs for this date" message="No regions have jobs on this date. Try another date." />
              </Table.Td>
            </Table.Tr>
          )}
        </Table.Tbody>
      </Table>
    </RvBox>
  );
}
