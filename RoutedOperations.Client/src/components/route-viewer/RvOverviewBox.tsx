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

// Use RVW_stpRunOverview counts for each region, independently of the
// narrower set of runs an operator may have selected.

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
  // #1042: the box IS the region picker, so it never narrows itself by
  // region; otherwise picking a row hides every other row. The picked
  // region is highlighted instead. Region slot stays '' so this still
  // shares one request with RvSummaryStrip when no region is picked.
  const [showScans, setShowScans] = useState(false);
  const pickedRegionId = regionIds?.[0];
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
              <Table.Th>Region</Table.Th>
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
            {rows.map((r) => (
              <Table.Tr
                key={r.regionId}
                aria-selected={r.regionId === pickedRegionId}
                className={`${classes.c7} ${
                  onRegionPick ? classes.c6 : ''
                } ${r.regionId === pickedRegionId ? classes.picked : ''}`}
                onClick={onRegionPick ? () => onRegionPick(r.regionId) : undefined}
              >
                <Table.Td className={classes.region}>
                  {onRegionPick ? (
                    <UnstyledButton
                      className={classes.pick}
                      aria-pressed={r.regionId === pickedRegionId}
                      onClick={(event) => { event.stopPropagation(); onRegionPick(r.regionId); }}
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
            ))}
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
