import { Checkbox, TextInput, Group, Text, Table } from '@mantine/core';
import { useMemo, useState } from 'react';
import type { BulkJob } from '../../types';
import { Panel } from '../common/Panel';
import { Button } from '../common/Button';
import type { JobSizeFilter, ListSort } from './CockpitState';
import { RowContextMenu, type ContextMenuItem } from './RowContextMenu';
import { sortIndicator, nextSortDirection } from '../../lib/sortLists';
import { exportJobsToCsv } from '../../lib/csvExport';
import { useAuth } from '../../context/AuthContext';
import { postcodeLabel } from '../../lib/tenantLabels';
import classes from './JobsList.module.css';
import listTable from '../common/listTable.module.css';

interface Props {
  jobs: BulkJob[];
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

  const columns: { field: string; label: string }[] = [
    { field: 'clientCode', label: 'Client' },
    { field: 'jobNumber', label: 'Job #' },
    { field: 'bookDate', label: 'D Date' },
    { field: 'bookTime', label: 'R Time' },
    { field: 'toAddress', label: 'To' },
    { field: 'toSuburb', label: 'Suburb' },
    { field: 'toPostCode', label: zipLabel },
    { field: 'courierName', label: 'Courier' },
    { field: 'speedName', label: 'Speed' },
    { field: 'runName', label: 'Run' },
  ];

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
      <Table className={`${listTable.table} ${classes.c1}`}>
        <Table.Thead className={classes.c2}>
          <Table.Tr className={classes.c3}>
            <Table.Th className={classes.c4}>
              <Checkbox
                size="xs"
                aria-label="Select all"
                checked={allSelected}
                onChange={onToggleAllMultiselect}
              />
            </Table.Th>
            {columns.map((c) => (
              <Table.Th
                key={c.field}
                onClick={() => onSetSort(nextSortDirection(sort, c.field))}
                className={classes.c5}
                title="Click to sort. Click again to reverse."
              >
                {c.label}{sortIndicator(sort, c.field)}
              </Table.Th>
            ))}
          </Table.Tr>
        </Table.Thead>
        <Table.Tbody>
          {jobs.map((j) => {
            const missingGps = !j.deliveryLatitude;
            return (
            <Table.Tr
              key={j.bulkJobId}
              draggable
              onDragStart={(e) => handleDragStart(e, j.bulkJobId)}
              data-selected={selectedJobId === j.bulkJobId ? "true" : undefined}
              onClick={() => onSelectJob(j.bulkJobId)}
              onContextMenu={(e) => {
                // stopPropagation prevents ancestor / body-level listeners
                // (react-resizable-panels adds one during resize) from
                // swallowing the event before React's synthetic dispatch.
                e.preventDefault();
                e.stopPropagation();
                setCtx({ x: e.clientX, y: e.clientY, job: j });
              }}
              className={`${classes.c8} ${
                selectedJobId === j.bulkJobId ? classes.c6 : ''
              } ${missingGps ? classes.c7 : ''}`}
              title={missingGps
                ? 'Job is missing GPS coordinates - right-click and Fix GPS'
                : 'Drag onto a run - right-click for more'}
            >
              <Table.Td className={classes.c9} onClick={(e) => e.stopPropagation()}>
                <Checkbox
                  size="xs"
                  aria-label={`Select job ${j.jobNumber ?? j.bulkJobId}`}
                  checked={selectedSet.has(j.bulkJobId)}
                  onChange={() => onToggleMultiselect(j.bulkJobId)}
                />
              </Table.Td>
              <Table.Td className={classes.c9}>{j.clientCode}</Table.Td>
              <Table.Td className={classes.c10}>
                {j.jobNumber}
                {missingGps && <Text title="Missing GPS coordinates" component="span" ml={4}>!</Text>}
              </Table.Td>
              <Table.Td className={classes.c9}>{j.bookDate ? formatDate(j.bookDate) : ''}</Table.Td>
              <Table.Td className={classes.c9}>{j.bookTime ? formatTime(j.bookTime) : ''}</Table.Td>
              <Table.Td className={classes.c11} title={j.toAddress ?? ''}>{j.toAddress ?? ''}</Table.Td>
              <Table.Td className={classes.c9}>{j.toSuburb}</Table.Td>
              <Table.Td className={classes.c9}>{j.toPostCode}</Table.Td>
              <Table.Td className={classes.c12} title={j.courierName ?? ''}>{j.courierName ?? ''}</Table.Td>
              <Table.Td className={classes.c9}>{j.speedName ?? j.speed}</Table.Td>
              <Table.Td className={classes.c9}>{j.runName ?? ''}</Table.Td>
            </Table.Tr>
          );
          })}
          {jobs.length === 0 && (
            <Table.Tr data-section>
              <Table.Td colSpan={columns.length + 1} className={classes.c13}>
                No jobs match the current filters.
              </Table.Td>
            </Table.Tr>
          )}
        </Table.Tbody>
      </Table>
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
