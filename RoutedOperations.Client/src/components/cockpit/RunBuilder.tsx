import { useMemo, useState } from 'react';
import { UnstyledButton, Box, SimpleGrid, Text, Stack, Table } from '@mantine/core';
import type { Run, RunJob } from '../../types';
import { Panel } from '../common/Panel';
import { Button } from '../common/Button';
import { RowContextMenu, type ContextMenuItem } from './RowContextMenu';
import { runBuilderTotals } from '../../lib/runFinancials';
import { useAuth } from '../../context/AuthContext';
import { postcodeLabel } from '../../lib/tenantLabels';
import { etaSummaryText, isOutsideBookedWindow } from '../../lib/estWindow';
import classes from './RunBuilder.module.css';
import listTable from '../common/listTable.module.css';

interface Props {
  run: Run | null;
  selectedJobId?: number | null;
  onSelectJob?: (jobId: number) => void;
  onRemoveJob: (jobId: number) => void;
  onOptimize: () => void;
  onToggleStart?: (job: RunJob, run: Run) => void;
  onToggleEnd?: (job: RunJob, run: Run) => void;
  onVoidJob?: (job: RunJob, run: Run) => void;
  onUnvoidJob?: (job: RunJob, run: Run) => void;
  // Persist a manually re-ordered set of jobs (P1.10, legacy homeControl.js:
  // 891-916 activateRunDrop). The array is in the order the operator wants;
  // callers assign builderIndex = index + 1 during persist.
  onReorderJobs?: (run: Run, orderedJobs: RunJob[]) => void;
  /** Booked schedule window per bulk job (Part 3 R5): the run stop rows do
   *  not carry it, the page's job list does. A stop with no entry never flags. */
  bookedWindows?: ReadonlyMap<number, { start: string | null; end: string | null }>;
}

/**
 * Run Builder pane. Direct port of the legacy runBuilder.tpl (columns) +
 * runBuilderTotals (calculator strip) + the runBuilderMenu context items.
 *
 * Columns (legacy runBuilder.tpl:50-65):
 *   icons  (isStart play / isEnd flag-checkered)
 *   Client
 *   Job #
 *   D Date
 *   R Time
 *   To (address, red if !toLat)
 *   Suburb
 *   ZipCode
 *   Courier
 *   Speed
 *   Order (BuilderIndex)
 *
 * Calculator strip (legacy runBuilder.tpl:18-41):
 *   Total Mins | Total KMs | Total Drops | Hour % | Revenue | Total Exp |
 *   Courier %  (green <=65, orange 66-75, red >75) | Hourly Rate ($25 hardcoded) |
 *   Total Payout
 *
 * Row context menu (legacy runBuilderMenu, homeControl.js:1120-1178):
 *   Toggle end point | Toggle start point | Remove | Void  (regular run)
 *   Un-void                                                  (Void Jobs run)
 */
export function RunBuilder({
  run,
  selectedJobId,
  onSelectJob,
  onRemoveJob,
  onOptimize,
  onToggleStart,
  onToggleEnd,
  onVoidJob,
  onUnvoidJob,
  onReorderJobs,
  bookedWindows,
}: Props) {
  const { isUsTenant } = useAuth();
  const zipLabel = postcodeLabel(isUsTenant, true);
  const [ctx, setCtx] = useState<{ x: number; y: number; job: RunJob } | null>(null);
  // Drag-to-reorder state (P1.10). We only track the id being dragged; the
  // ordering is applied on drop against the current run.jobs snapshot.
  const [dragJobId, setDragJobId] = useState<number | null>(null);
  const [dropTargetJobId, setDropTargetJobId] = useState<number | null>(null);

  const totals = useMemo(() => run ? runBuilderTotals(run) : null, [run]);

  const canReorder = !!onReorderJobs && !!run && !run.isVoidRun;

  const commitReorder = (targetJobId: number) => {
    if (!canReorder || !run || dragJobId == null || dragJobId === targetJobId) {
      setDragJobId(null);
      setDropTargetJobId(null);
      return;
    }
    const src = run.jobs.findIndex((j) => j.bulkJobId === dragJobId);
    const dst = run.jobs.findIndex((j) => j.bulkJobId === targetJobId);
    if (src < 0 || dst < 0) {
      setDragJobId(null);
      setDropTargetJobId(null);
      return;
    }
    const next = [...run.jobs];
    const [moved] = next.splice(src, 1);
    next.splice(dst, 0, moved);
    onReorderJobs!(run, next);
    setDragJobId(null);
    setDropTargetJobId(null);
  };

  if (!run) {
    return (
      <Panel title="Run builder">
        <Box p="md" fz="sm" className={classes.c1}>
          Select a run to see the jobs assigned to it.
        </Box>
      </Panel>
    );
  }

  const contextItems = (job: RunJob): ContextMenuItem[] => {
    const items: ContextMenuItem[] = [];
    if (run.isVoidRun) {
      if (onUnvoidJob) items.push({ label: 'Un-void job', onClick: () => onUnvoidJob(job, run) });
    } else {
      if (onToggleEnd) items.push({
        label: job.isEnd ? 'Clear end point' : 'Set as end point',
        onClick: () => onToggleEnd(job, run),
      });
      if (onToggleStart) items.push({
        label: job.isStart ? 'Clear start point' : 'Set as start point',
        onClick: () => onToggleStart(job, run),
      });
      items.push({ label: 'Remove from run', onClick: () => onRemoveJob(job.bulkJobId), danger: true, separatorAfter: true });
      if (onVoidJob) items.push({ label: 'Void job', onClick: () => onVoidJob(job, run), danger: true });
    }
    return items;
  };

  const courierPctClass =
    totals && totals.courierPct != null
      ? totals.courierPct > 75
        ? classes.pctError
        : totals.courierPct > 65
        ? classes.pctWarn
        : classes.pctOk
      : classes.pctMuted;

  return (
    <Panel
      title={run.isVoidRun ? `Run: ${run.name}` : `Run: ${run.name}`}
      actions={
        <Button
          variant="secondary"
          size="sm"
          onClick={onOptimize}
          disabled={run.jobs.length < 2 || run.isVoidRun}
          title={
            run.isVoidRun ? 'Cannot optimise a Void Jobs run'
              : run.jobs.length < 2 ? 'Need 2+ jobs to optimise'
              : 'Optimise sequence via HERE / RouteSavvy'
          }
        >
          Optimise
        </Button>
      }
    >
      {/* Calculator strip (legacy runBuilder.tpl:18-41) */}
      {totals && !run.isVoidRun && (
        <SimpleGrid cols={9} spacing={4} px={8} py={4} className={classes.c2}>
          <Stat label="Mins" value={String(run.mins ?? 0)} />
          <Stat label="Kms" value={(run.kms ?? 0).toFixed(1)} />
          <Stat label="Drops" value={String(run.jobs.length)} />
          <Stat label="Hour %" value={`${totals.hourPct.toFixed(0)}%`} />
          <Stat label="Revenue" value={`$${totals.revenue.toFixed(0)}`} />
          <Stat label="Exp" value={`$${totals.exp.toFixed(0)}`} />
          <Stat
            label="Cour %"
            value={totals.courierPct != null ? `${totals.courierPct.toFixed(0)}%` : '-'}
            valueClass={courierPctClass}
          />
          <Stat label="Rate" value="$25.00" />
          <Stat label="Payout" value={`$${totals.payout.toFixed(0)}`} />
        </SimpleGrid>
      )}

      <Table className={`${listTable.table} ${classes.c3}`}>
        <Table.Thead className={classes.c4}>
          <Table.Tr className={classes.c5}>
            {canReorder && <Table.Th className={classes.c6} title="Drag rows to re-order"></Table.Th>}
            <Table.Th className={classes.c6}></Table.Th>
            <Table.Th className={classes.c7}>#</Table.Th>
            <Table.Th className={classes.c8}>Client</Table.Th>
            <Table.Th className={classes.c8}>Job #</Table.Th>
            <Table.Th className={classes.c8}>Time</Table.Th>
            <Table.Th className={classes.c8} title="Estimated arrival and window (Part 3)">ETA</Table.Th>
            <Table.Th className={classes.c8}>To</Table.Th>
            <Table.Th className={classes.c8}>Suburb</Table.Th>
            <Table.Th className={classes.c8}>{zipLabel}</Table.Th>
            <Table.Th className={classes.c8}>Courier</Table.Th>
            <Table.Th className={classes.c8}>Speed</Table.Th>
            <Table.Th className={classes.c9}></Table.Th>
          </Table.Tr>
        </Table.Thead>
        <Table.Tbody>
          {run.jobs.map((j) => {
            const missingGps = !j.deliveryLatitude;
            const isDragging = dragJobId === j.bulkJobId;
            const isDropTarget = dropTargetJobId === j.bulkJobId && dragJobId != null && dragJobId !== j.bulkJobId;
            return (
              <Table.Tr
                key={j.bulkJobId}
                data-selected={selectedJobId === j.bulkJobId ? 'true' : undefined}
                className={`${classes.c14} ${
                  missingGps ? classes.c10 : ''
                } ${selectedJobId === j.bulkJobId ? classes.c11 : ''} ${
                  isDragging ? classes.c12 : ''
                } ${isDropTarget ? classes.c13 : ''}`}
                onClick={() => onSelectJob?.(j.bulkJobId)}
                onContextMenu={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  setCtx({ x: e.clientX, y: e.clientY, job: j });
                }}
                onDragOver={canReorder && dragJobId != null ? (e) => {
                  e.preventDefault();
                  e.dataTransfer.dropEffect = 'move';
                  if (dropTargetJobId !== j.bulkJobId) setDropTargetJobId(j.bulkJobId);
                } : undefined}
                onDragLeave={canReorder ? () => {
                  if (dropTargetJobId === j.bulkJobId) setDropTargetJobId(null);
                } : undefined}
                onDrop={canReorder ? (e) => {
                  e.preventDefault();
                  commitReorder(j.bulkJobId);
                } : undefined}
                title={canReorder
                  ? 'Click to select. Grab the handle on the left to drag re-order. Right-click for more.'
                  : 'Click to select. Right-click for more actions. Del to remove.'}
              >
                {canReorder && (
                  <Table.Td
                    className={classes.c15}
                    draggable
                    onDragStart={(e) => {
                      setDragJobId(j.bulkJobId);
                      // Payload keeps a marker so external drop targets (RunList)
                      // don't confuse this with a job-move drop. Not consumed by
                      // the receiver but keeps browsers from cancelling the drag.
                      e.dataTransfer.setData('application/x-run-reorder', String(j.bulkJobId));
                      e.dataTransfer.effectAllowed = 'move';
                    }}
                    onDragEnd={() => { setDragJobId(null); setDropTargetJobId(null); }}
                    title="Drag to re-order"
                  >
                    ::
                  </Table.Td>
                )}
                <Table.Td className={classes.c8}>
                  {j.isStart && <Text title="Start point" component="span" className={classes.c16}>▶</Text>}
                  {j.isEnd && <Text title="End point" component="span" className={classes.c17}>⚑</Text>}
                </Table.Td>
                <Table.Td className={classes.c8}>{j.builderIndex ?? '-'}</Table.Td>
                <Table.Td className={classes.c8}>{j.clientCode ?? ''}</Table.Td>
                <Table.Td className={classes.c18}>
                  {j.jobNumber}
                  {missingGps && <Text title="Missing GPS coordinates" component="span" ml={4}>!</Text>}
                </Table.Td>
                <Table.Td className={classes.c8}>{formatTime(j.bookTime)}</Table.Td>
                <Table.Td className={classes.c8} data-testid="run-stop-eta">
                  <StopEta job={j} booked={bookedWindows?.get(j.bulkJobId)} isUsTenant={isUsTenant} />
                </Table.Td>
                <Table.Td className={classes.c19}>{j.toAddress ?? ''}</Table.Td>
                <Table.Td className={classes.c8}>{j.toSuburb ?? ''}</Table.Td>
                <Table.Td className={classes.c8}>{j.toPostCode ?? ''}</Table.Td>
                <Table.Td className={classes.c20}>{j.courierName ?? ''}</Table.Td>
                <Table.Td className={classes.c20}>{j.speedName ?? ''}</Table.Td>
                <Table.Td className={classes.c8}>
                  <UnstyledButton
                    type="button"
                    onClick={() => onRemoveJob(j.bulkJobId)}
                    fz="xs" c="red" className={classes.c21}
                    title="Remove from run"
                  >
                    Remove
                  </UnstyledButton>
                </Table.Td>
              </Table.Tr>
            );
          })}
          {run.jobs.length === 0 && (
            <Table.Tr data-section>
              <Table.Td colSpan={canReorder ? 13 : 12} className={classes.c22}>
                Run is empty. Select jobs in the Jobs pane and use the "+ job(s)" button on this run.
              </Table.Td>
            </Table.Tr>
          )}
        </Table.Tbody>
      </Table>
      <RowContextMenu
        clientX={ctx?.x ?? null}
        clientY={ctx?.y ?? null}
        title={ctx ? `Job ${ctx.job.jobNumber}` : undefined}
        items={ctx ? contextItems(ctx.job) : []}
        onClose={() => setCtx(null)}
      />
    </Panel>
  );
}

function Stat({ label, value, valueClass }: { label: string; value: string; valueClass?: string }) {
  return (
    <Stack gap={0} align="center">
      <Text component="span" tt="uppercase" className={classes.c23}>{label}</Text>
      <span className={`${classes.c25} ${valueClass ?? classes.c24}`}>{value}</span>
    </Stack>
  );
}

function formatTime(iso: string | null): string {
  if (!iso) return '';
  // RunJobDto.BookTime arrives as "HH:MM:SS" (see RunService.cs projection).
  // BulkJobDto.bookTime arrives as an ISO datetime string. Handle both.
  if (/^\d{2}:\d{2}/.test(iso)) return iso.slice(0, 5);
  try {
    const d = new Date(iso);
    if (isNaN(d.getTime())) return '';
    return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
  } catch { return ''; }
}

/**
 * Part 3 R5 run stop estimate, "ETA 09:40 · 09:00-11:00". Amber + bold with a
 * title when the estimated window reaches outside the booked window, the same
 * flag as the Jobs list Est. window cell (EstWindowCell); a zero-width or
 * missing booked window never flags.
 */
function StopEta({ job, booked, isUsTenant }: {
  job: RunJob;
  booked?: { start: string | null; end: string | null };
  isUsTenant: boolean;
}) {
  const text = etaSummaryText(job, isUsTenant);
  if (!text || !isOutsideBookedWindow(job.estWindowStart, job.estWindowEnd, booked?.start, booked?.end)) {
    return <>{text}</>;
  }
  return (
    <Text
      component="span" inherit c="orange.8" fw={600}
      title="Estimated window is outside the booked window"
      data-testid="est-window-flag"
    >
      {text}
    </Text>
  );
}
