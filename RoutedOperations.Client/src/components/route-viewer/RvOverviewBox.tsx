import { useState } from 'react';
import { Button } from '../common/Button';
import { completion } from '../../lib/routeProgress';
import { RvProgress } from './RvProgress';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Table, UnstyledButton } from '@mantine/core';
import { routeViewerService } from '../../services/routeViewerService';
import { RvBox } from './RvBox';
import classes from './RvOverviewBox.module.css';
import { NoData } from '../../components/common/no-data';
import { Icon } from '../../components/common/icon/Icon';
import { Inbox } from 'lucide-react';
import {
  groupOverviewByBranch, isPickedBranchGroup, isPickedOverviewRow,
  type OverviewBranchGroup, type OverviewPick, type OverviewRow,
} from '../../lib/overviewBranchGroups';

// Use RVW_stpRunOverview counts for each region, independently of the
// narrower set of runs an operator may have selected.

interface Props {
  runDate: string;
  /** Row click. Depot rows always; branch header rows only with branchPickEnabled. */
  onPick?: (pick: OverviewPick) => void;
  /** M4: the Branch control is shown, so a branch header row can set it. */
  branchPickEnabled?: boolean;
  /** Branch filter in effect, for the picked-row highlight only. Never sent:
   *  the Overview is the picker, so it keeps every branch (decision Q2). */
  branchIds?: number[];
  /** Filter panel state. Forwarded to the SP so overview totals scope
   *  to the current Client / Region / Speed selection instead of
   *  showing tenant-wide numbers that disagree with the Run List below. */
  clientIds?: number[];
  regionIds?: number[];
  speedIds?: number[];
}

export function RvOverviewBox({
  runDate, onPick, branchPickEnabled = false, branchIds = [], clientIds, regionIds, speedIds,
}: Props) {
  // #1042: the box IS the region picker, so it never narrows itself by
  // region; otherwise picking a row hides every other row. The picked
  // region is highlighted instead. Region slot stays '' so this still
  // shares one request with RvSummaryStrip when no region is picked.
  const [showScans, setShowScans] = useState(false);
  const query = useQuery({
    // Filter values live in the key so a filter toggle refetches
    // instead of serving cached tenant-wide totals.
    queryKey: [
      'rv-overview', runDate,
      (clientIds ?? []).join(','),
      '',
      (speedIds ?? []).join(','),
    ],
    queryFn: () => routeViewerService.getRegionOverview(runDate, { clientIds, speedIds }),
    enabled: !!runDate,
    staleTime: 5_000,
    placeholderData: keepPreviousData, // no empty flash while a client/speed change refetches
  });

  const rows = query.data ?? [];
  // M4: grouped by branch only when the server sends branch names (switch on
  // and 2+ branches); otherwise null and the flat rows render as before.
  const groups = groupOverviewByBranch(rows);
  const grouped = groups != null;
  const picked = regionIds ?? [];

  const depotRow = (r: OverviewRow, keyPrefix: string) => {
    const isPicked = isPickedOverviewRow(r, branchIds, picked, grouped);
    const pick = onPick
      ? () => onPick({ kind: 'region', regionId: r.regionId, branchId: r.branchId ?? null, grouped })
      : undefined;
    return (
      <Table.Tr
        key={`${keyPrefix}${r.regionId}`}
        aria-selected={isPicked}
        className={`${classes.c7} ${pick ? classes.c6 : ''} ${isPicked ? classes.picked : ''}`}
        onClick={pick}
      >
        <Table.Td className={`${classes.region} ${grouped ? classes.inGroup : ''}`}>
          {pick ? (
            <UnstyledButton
              className={classes.pick}
              aria-pressed={isPicked}
              onClick={(event) => { event.stopPropagation(); pick(); }}
            >
              {r.region ?? '-'}
            </UnstyledButton>
          ) : r.region ?? '-'}
        </Table.Td>
        <Table.Td>
          <RvProgress label={r.region ?? 'Region'} progress={completion(r.total, r.toDo)} acrossRow />
        </Table.Td>
        <Table.Td>{r.toDo}</Table.Td>
        {showScans && (
          <>
            <Table.Td data-label="Sort">{r.sortScan}</Table.Td>
            <Table.Td data-label="Run">{r.runScan}</Table.Td>
            <Table.Td data-label="Picked up">{r.pickedUp}</Table.Td>
          </>
        )}
      </Table.Tr>
    );
  };

  const branchRow = (g: OverviewBranchGroup) => {
    const isPicked = isPickedBranchGroup(g, branchIds, picked);
    // "No branch" is not a Branch filter option, so its header is not a pick.
    // TODO(RVR-D8): confirm the No branch header should stay unclickable.
    const branchId = g.branchId;
    const pick = onPick && branchPickEnabled && branchId != null
      ? () => onPick({ kind: 'branch', branchId })
      : undefined;
    return (
      <Table.Tr
        key={`b-${g.key}`}
        aria-selected={isPicked}
        data-branch-header={g.key}
        className={`${classes.c7} ${classes.branchHeader} ${pick ? classes.c6 : ''} ${isPicked ? classes.picked : ''}`}
        onClick={pick}
      >
        <Table.Td className={classes.region}>
          {pick ? (
            <UnstyledButton
              className={classes.pick}
              aria-pressed={isPicked}
              onClick={(event) => { event.stopPropagation(); pick(); }}
            >
              {g.branchName}
            </UnstyledButton>
          ) : g.branchName}
        </Table.Td>
        <Table.Td>
          <RvProgress label={g.branchName} progress={completion(g.total, g.toDo)} acrossRow />
        </Table.Td>
        <Table.Td>{g.toDo}</Table.Td>
        {showScans && (
          <>
            <Table.Td data-label="Sort">{g.sortScan}</Table.Td>
            <Table.Td data-label="Run">{g.runScan}</Table.Td>
            <Table.Td data-label="Picked up">{g.pickedUp}</Table.Td>
          </>
        )}
      </Table.Tr>
    );
  };

  return (
    <RvBox
      title="Overview"
      actions={
        <Button
          variant="neutral" size="sm" active={showScans} aria-pressed={showScans}
          onClick={() => setShowScans((shown) => !shown)}
        >
          Scans
        </Button>
      }
    >
      <div className={classes.panel}>
        {/* Previous rows shown while a new date / client / speed loads: flag them
            as stale so they do not read as the new selection's totals. */}
        <Table
          className={`${classes.c1} ${query.isPlaceholderData ? classes.stale : ''}`}
          aria-busy={query.isPlaceholderData || undefined}
        >
          <Table.Thead className={classes.c2}>
            <Table.Tr className={classes.c3}>
              <Table.Th>{grouped ? 'Branch / Region' : 'Region'}</Table.Th>
              <Table.Th>Done</Table.Th>
              <Table.Th>To do</Table.Th>
              {showScans && (
                <>
                  <Table.Th title="Sort scan">Sort</Table.Th>
                  <Table.Th title="Run scan">Run</Table.Th>
                  <Table.Th>Picked up</Table.Th>
                </>
              )}
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {groups
              ? groups.flatMap((g) => [branchRow(g), ...g.rows.map((r) => depotRow(r, `${g.key}-`))])
              : rows.map((r) => depotRow(r, ''))}
            {rows.length === 0 && !query.isLoading && (
              <Table.Tr>
                <Table.Td className={classes.c12} colSpan={showScans ? 6 : 3}>
                  <NoData compact icon={<Icon lucide={Inbox} />} title="No jobs for this date" message="No regions have jobs on this date. Try another date." />
                </Table.Td>
              </Table.Tr>
            )}
          </Table.Tbody>
        </Table>
      </div>
    </RvBox>
  );
}
