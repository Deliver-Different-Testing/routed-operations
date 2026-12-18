import { TextInput, Group } from '@mantine/core';
import { useMemo, useState } from 'react';
import type { BulkJob } from '../../types';
import { Panel } from '../common/Panel';
import { Button } from '../common/Button';
import type { JobSizeFilter, ListSort } from './CockpitState';
import { RowContextMenu, type ContextMenuItem } from './RowContextMenu';
import { nextSortDirection } from '../../lib/sortLists';
import { exportJobsToCsv } from '../../lib/csvExport';
import { useAuth } from '../../context/AuthContext';
import { postcodeLabel } from '../../lib/tenantLabels';
import classes from './JobsList.module.css';
import { cx } from '../../lib/cx';
import { JobsTable } from '../common/jobs-table/JobsTable';
import { defaultVisibleColumnIds } from '../common/jobs-table/jobsTableColumns';
import { routeBuilderJobColumns } from './routeBuilderJobColumns';
import type { StopKind } from '../../lib/stopKind';
import type { JobDockStatus } from '../../lib/jobDockState';

interface Props {
  jobs: BulkJob[];
  /** Part 4: drives the P/D column. */
  stopKinds?: ReadonlyMap<number, StopKind>;
  /** Part 5: drives the status dot column. */
  dockStates?: ReadonlyMap<number, JobDockStatus>;
  selectedJobId: number | null;
  selectedJobIds: number[];
  sort: ListSort | null;
  sizeFilter: JobSizeFilter;
  search: string;
  onSetSort: (sort: ListSort | null) => void;
  onSetSizeFilter: (filter: JobSizeFilter) => void;
  onSetSearch: (search: string) => void;
  onSelectJob: (jobId: number) => void;
  onToggleMultiselect: (jobId: number) => void;
  onToggleAllMultiselect: () => void;
  onContextMenuItems: (job: BulkJob) => ContextMenuItem[];
}

export function JobsList({
  jobs,
  stopKinds,
  dockStates,
  selectedJobId,
  selectedJobIds,
  sort,
  sizeFilter,
  search,
  onSetSort,
  onSetSizeFilter,
  onSetSearch,
  onSelectJob,
  onToggleMultiselect,
  onToggleAllMultiselect,
  onContextMenuItems,
}: Props) {
  const { isUsTenant } = useAuth();
  const zipLabel = postcodeLabel(isUsTenant, true);
  const [ctx, setCtx] = useState<{ x: number; y: number; job: BulkJob } | null>(null);
  // Phase 5 perf: rebuild the Set only when selectedJobIds actually changes.
  // Previous plain `new Set(...)` allocated 500+ entries on every render even
  // when nothing about selection had moved.
  const selectedSet = useMemo(() => new Set(selectedJobIds), [selectedJobIds]);
  // State-based allSelected derivation (per risk-audit mitigation for
  // future virtualization work): compare lengths rather than iterating
  // rows so this stays O(1) instead of O(n).
  const allSelected = jobs.length > 0 && jobs.length === selectedSet.size;

  const handleDragStart = (e: React.DragEvent<HTMLTableRowElement>, jobId: number) => {
    const ids = selectedSet.has(jobId) ? selectedJobIds : [jobId];
    e.dataTransfer.setData('application/x-bulk-job-ids', JSON.stringify(ids));
    e.dataTransfer.effectAllowed = 'move';
  };

  // Shared JobsTable registry (Part 6 R1). Every column shows, in registry
  // order, until per-user column layouts land.
  const columns = useMemo(
    () => routeBuilderJobColumns(zipLabel, stopKinds, dockStates, isUsTenant),
    [zipLabel, stopKinds, dockStates, isUsTenant],
  );
  const visibleColumnIds = useMemo(() => defaultVisibleColumnIds(columns), [columns]);

  return (
    <Panel
      title={`Jobs (${jobs.length}) - ${selectedJobIds.length} selected`}
      actions={
        <Group gap={4} wrap="nowrap">
          <TextInput
            type="text"
            size="xs"
            styles={{ input: { height: 24, minHeight: 24 } }}
            value={search}
            onChange={(e) => onSetSearch(e.currentTarget.value)}
            placeholder="Filter..."
            w={96}
          />
          <Button
            variant="neutral"
            size="sm"
            active={sizeFilter === 'moreThan100Cubic'}
            onClick={() => onSetSizeFilter(sizeFilter === 'all' ? 'moreThan100Cubic' : 'all')}
            title="Show only jobs with cubic > 100 m3"
          >
            &gt;100 m3
          </Button>
          <Button
            variant="neutral"
            size="sm"
            onClick={() => exportJobsToCsv(jobs, isUsTenant)}
            disabled={jobs.length === 0}
            title={jobs.length === 0 ? 'No jobs to export' : `Download ${jobs.length} job(s) as CSV`}
          >
            CSV
          </Button>
        </Group>
      }
    >
      <JobsTable
        columns={columns}
        visibleColumnIds={visibleColumnIds}
        rows={jobs}
        rowKey={(j) => j.bulkJobId}
        sort={sort ? { key: sort.field, dir: sort.direction } : null}
        onSortClick={(field) => onSetSort(nextSortDirection(sort, field))}
        selection={{
          isSelected: (j) => selectedSet.has(j.bulkJobId),
          onToggle: (j) => onToggleMultiselect(j.bulkJobId),
          allSelected,
          onToggleAll: onToggleAllMultiselect,
          rowLabel: (j) => `Select job ${j.jobNumber ?? j.bulkJobId}`,
        }}
        emptyState="No jobs match the current filters."
        getRowProps={(j) => {
          const missingGps = !j.deliveryLatitude;
          const selected = selectedJobId === j.bulkJobId;
          return {
            draggable: true,
            onDragStart: (e) => handleDragStart(e, j.bulkJobId),
            'data-selected': selected ? 'true' : undefined,
            onClick: () => onSelectJob(j.bulkJobId),
            onContextMenu: (e) => {
              // stopPropagation prevents ancestor / body-level listeners
              // (react-resizable-panels adds one during resize) from
              // swallowing the event before React's synthetic dispatch.
              e.preventDefault();
              e.stopPropagation();
              setCtx({ x: e.clientX, y: e.clientY, job: j });
            },
            className: cx(classes.row, selected && classes.selected, missingGps && classes.missingGps),
            title: missingGps
              ? 'Job is missing GPS coordinates - right-click and Fix GPS'
              : 'Drag onto a run - right-click for more',
          };
        }}
      />
      <RowContextMenu
        clientX={ctx?.x ?? null}
        clientY={ctx?.y ?? null}
        title={ctx ? `Job ${ctx.job.jobNumber}` : undefined}
        items={ctx ? onContextMenuItems(ctx.job) : []}
        onClose={() => setCtx(null)}
      />
    </Panel>
  );
}
