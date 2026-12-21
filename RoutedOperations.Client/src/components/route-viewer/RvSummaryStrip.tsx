import { completion } from '../../lib/routeProgress';
import { overviewRowsByRegion } from '../../lib/overviewBranchGroups';
import { useQuery } from '@tanstack/react-query';
import { Box, Text } from '@mantine/core';
import { routeViewerService, type BulkRun } from '../../services/routeViewerService';
import { summariseToday } from '../../lib/todaySummary';
import classes from './RvSummaryStrip.module.css';

// "What needs my attention" strip above the cockpit. Reads the same
// overview query as RvOverviewBox (identical key, so one request) and the
// already-loaded run list; adds no new endpoint. Colour only marks things
// that need action: nothing is coloured while the count is zero.

interface Props {
  runDate: string;
  runs: BulkRun[];
  clientIds?: number[];
  regionIds?: number[];
  speedIds?: number[];
}

interface Tile {
  label: string;
  value: number | null;
  tone: 'plain' | 'good' | 'warn';
}

export function RvSummaryStrip({ runDate, runs, clientIds, regionIds, speedIds }: Props) {
  const overview = useQuery({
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

  const rows = overview.data ?? [];
  const loaded = overview.data != null;
  const sum = (pick: (r: (typeof rows)[number]) => number) => rows.reduce((n, r) => n + (Number(pick(r)) || 0), 0);

  const tiles: Tile[] = [
    { label: 'Jobs', value: loaded ? sum((r) => r.total) : null, tone: 'plain' },
    { label: 'Picked up', value: loaded ? sum((r) => r.pickedUp) : null, tone: 'good' },
    { label: 'To do', value: loaded ? sum((r) => r.toDo) : null, tone: 'plain' },
    { label: 'Runs with nobody assigned', value: summariseToday(runs, []).unassignedRuns, tone: 'warn' },
    { label: 'Regions complete', value: loaded
      ? overviewRowsByRegion(rows).filter((r) => completion(r.total, r.toDo).state === 'complete').length
      : null, tone: 'good' },
  ];

  return (
    <Box component="section" aria-label="Today at a glance" className={classes.strip}>
      {tiles.map((t) => {
        const tone = t.value ? t.tone : 'plain';
        return (
          <Box key={t.label} className={classes.tile} data-tone={tone}>
            <Text component="span" className={classes.value}>{t.value ?? '-'}</Text>
            <Text component="span" className={classes.label}>{t.label}</Text>
          </Box>
        );
      })}
    </Box>
  );
}
