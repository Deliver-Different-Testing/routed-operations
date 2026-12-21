import { runCompletion, runStatus, velocityOrder } from '../../lib/routeProgress';
import { RvProgress, RvStatus } from './RvProgress';
import { Check } from 'lucide-react';
import { Icon } from '../common/icon/Icon';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { BulkRun } from '../../services/routeViewerService';
import { runRowKey } from '../../lib/runViewerSelection';
import { runFilterHintText } from '../../lib/runFilterHint';
import { Button } from '../common/Button';
import { RvAssignCell, type PickedCourier } from './RvAssignCell';

// Run List box for the Route Viewer Home module (master Section 7.5).
// Columns: Run / Jobs / Status / From / To / Velocity / Agent-NP / Courier.
// View-mode toggle (Combined / Inbound / Outbound) is presentational only
// - the parent re-runs the runs query with the `group` param on toggle so
// the SP switches its aggregation branch.
//
// Multi-run selection is Ctrl/Shift-click extension of a single-run
// default (matches master Section 7.5 selection semantics). The click
// handler forwards the modifier keys up so the parent can decide whether
// this is "replace selection" or "extend / toggle in place".

// Owned by RoutedOperations.Client/src/lib/runViewerViewMode.ts as of 2026-09-18;
// re-exported here so existing `import { type ViewMode } from '.../RvRunList'`
// paths keep working (RunViewer.tsx + RvRunList.test.tsx today). Imported
// locally too because this file uses ViewMode in its own type annotations.
import type { ViewMode } from '../../lib/runViewerViewMode';
import { Text, Stack, Group, Box, Table, UnstyledButton } from '@mantine/core';
import classes from './RvRunList.module.css';
import listTable from '../common/listTable.module.css';
export type { ViewMode };

// #311 / #326: a run split across couriers is several rows with one run id,
// so selection, tint, menu, drop and visible-order all use the row key
// (lib/runViewerSelection runRowKey), and the menu / drop handlers get the
// row itself so the caller knows which courier half was hit.
interface Props {
  runs: BulkRun[];
  /** Selected row keys (runRowKey). */
  selectedIds: string[];
  onSelect: (key: string, mods: { ctrl: boolean; shift: boolean }) => void;
  onContextMenu?: (e: React.MouseEvent, run: BulkRun) => void;
  viewMode: ViewMode;
  onViewModeChange: (mode: ViewMode) => void;
  isLoading?: boolean;
  /** Tier-2 item 15: per-run tint colour keyed by run id, populated
   *  only when 2+ runs are selected. Row background uses the tint
   *  instead of the default brand-cyan so operators can match rows
   *  to same-coloured map pins. */
  runColorMap?: Record<string, string>;
  /** Audit item 13: drop handler for the drag-drop courier-onto-run
   *  flow. Called when the operator drags a row out of the Couriers
   *  box and drops it on a run row here. */
  onDropCourier?: (run: BulkRun, courierCode: string) => void;
  /** Audit item 20: drop handler for the drag-drop jobs-onto-run flow.
   *  Called when the operator drags one or more selected rows out of
   *  the middle-pane Run Jobs table and drops them on a run row here.
   *  `fromRunId` is the source run so the caller can no-op when the
   *  drop lands on the same run the jobs already belong to. */
  onDropRunJobs?: (toRun: BulkRun, fromRunId: number, jobIds: number[]) => void;
  /** Fires with the id list in the currently-rendered (sort-applied)
   *  order every time that order changes. Parent uses this to drive
   *  Up/Down arrow-key navigation over the same rows the operator
   *  sees, so arrows stay in sync with column-sort clicks. */
  onVisibleRunsChange?: (keys: string[]) => void;
  /** Courier picked in the Courier cell's inline search (RvAssignCell).
   *  Omitted = plain text. */
  onAssignCourier?: (run: BulkRun, courier: PickedCourier) => Promise<void>;
  /** R4 (card kevin-route-runs-region-filter-2026-12-19): runs on the date
   *  the region and branch filters hide (lib/runFilterHint). 0 or omitted = no hint. */
  outsideFilterCount?: number;
  /** "Clear filters" in the hint: clears the region filter and saves it. */
  onClearFilters?: () => void;
}

type SortKey = 'Name' | 'area' | 'Jobs' | 'Status' | 'Velocity' | 'AgentName' | 'CourierName';

// This legacy field is a workflow bucket, not a lateness alarm.
function VelocityDot({ velocity }: { velocity: string | null }) {
  const order = velocityOrder(velocity);
  if (order === 3) return <Icon lucide={Check} size={14} className={classes.finished} aria-label="Done" />;
  if (order < 0) return <span>-</span>;
  const label = ['No completions', 'Partly in motion', 'Started'][order];
  return <span role="img" title={label} aria-label={label} className={classes.velocity} data-level={order} />;
}

function firstSuburb(s: string | null | undefined): string | null {
  if (!s) return null;
  const trimmed = s.trim();
  if (!trimmed) return null;
  // SP emits semicolon-joined list; take the first entry for the cell,
  // full list stays in the tooltip.
  const first = trimmed.split(/[;,]/)[0].trim();
  return first || trimmed;
}

export function RvRunList({
  runs,
  selectedIds,
  onSelect,
  onContextMenu,
  viewMode,
  onViewModeChange,
  isLoading,
  runColorMap,
  onDropCourier,
  onDropRunJobs,
  onVisibleRunsChange,
  onAssignCourier,
  outsideFilterCount = 0,
  onClearFilters,
}: Props) {
  const [dropTargetId, setDropTargetId] = useState<string | null>(null);
  const [sortKey, setSortKey] = useState<SortKey>('Name');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');

  const sorted = useMemo(() => {
    const copy = runs.slice();
    copy.sort((a, b) => {
      let av: string | number = '';
      let bv: string | number = '';
      switch (sortKey) {
        case 'Name':
          av = a.name ?? ''; bv = b.name ?? ''; break;
        case 'area':
          av = a.area ?? ''; bv = b.area ?? ''; break;
        case 'Jobs':
          av = runCompletion(a, viewMode).total ?? -1;
          bv = runCompletion(b, viewMode).total ?? -1; break;
        case 'Status':
          av = runStatus(a, viewMode).order;
          bv = runStatus(b, viewMode).order; break;
        case 'Velocity':
          av = velocityOrder(a.velocity); bv = velocityOrder(b.velocity); break;
        case 'AgentName':
          av = a.agentName ?? ''; bv = b.agentName ?? ''; break;
        case 'CourierName':
          av = a.courierName ?? ''; bv = b.courierName ?? ''; break;
      }
      if (av < bv) return sortDir === 'asc' ? -1 : 1;
      if (av > bv) return sortDir === 'asc' ? 1 : -1;
      return 0;
    });
    return copy;
  }, [runs, sortKey, sortDir, viewMode]);

  const toggleSort = (key: SortKey) => {
    if (sortKey === key) setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    else { setSortKey(key); setSortDir('asc'); }
  };

  // Report the currently-visible id order whenever the sort output
  // changes. Ref-compared join string so we skip callback churn when
  // the sort is stable but the parent re-renders for other reasons.
  const lastVisibleKey = useRef<string>('');
  useEffect(() => {
    if (!onVisibleRunsChange) return;
    const ids = sorted.map(runRowKey);
    const key = ids.join(',');
    if (key === lastVisibleKey.current) return;
    lastVisibleKey.current = key;
    onVisibleRunsChange(ids);
  }, [sorted, onVisibleRunsChange]);

  const sortable = (key: SortKey, label: string) => (
    <Table.Th
      className={`${classes.c16} ${classes.c24}`}
      aria-sort={sortKey === key ? (sortDir === 'asc' ? 'ascending' : 'descending') : undefined}
      onClick={() => toggleSort(key)}
    >
      <UnstyledButton className={classes.sort}>
        {label}{sortKey === key && (sortDir === 'asc' ? ' ▲' : ' ▼')}
      </UnstyledButton>
    </Table.Th>
  );

  // R4: null = no hint (nothing hidden, or no way to clear).
  const outsideHint = outsideFilterCount > 0 && onClearFilters ? runFilterHintText(outsideFilterCount) : null;

  return (
    <Stack gap={0} h="100%" className={classes.panel}>
      <Group gap={4} wrap="wrap" px={6} py={4} className={classes.c6}>
        {(['Inbound', 'Outbound', 'Combined'] as ViewMode[]).map((m) => (
          <Button
            key={m}
            aria-pressed={viewMode === m}
            variant="neutral"
            size="sm"
            active={viewMode === m}
            onClick={() => onViewModeChange(m)}
          >
            {m}
          </Button>
        ))}
        <Text component="span" ml="auto" fz="xs" className={classes.c5}>
          {isLoading ? 'Loading...' : `${sorted.length} run${sorted.length === 1 ? '' : 's'}`}
        </Text>
      </Group>
      {/* The status region stays mounted (empty, no height) so a screen
          reader announces the hint when its text appears. */}
      <Box role="status">
        {outsideHint && (
          <Text fz="xs" px={6} py={4} className={classes.filterHint}>
            {outsideHint.before}{' '}
            <UnstyledButton className={classes.filterHintClear} onClick={onClearFilters}>Clear filters</UnstyledButton>
            {' '}{outsideHint.after}
          </Text>
        )}
      </Box>

      <Box flex={1} className={classes.c7}>
        <Table className={`${listTable.table} ${classes.c8}`}>
          <Table.Thead className={classes.c9}>
            <Table.Tr className={classes.c10}>
              {sortable('Name', 'Run')}
              {sortable('Jobs', 'Jobs')}
              {sortable('Status', 'Status')}
              <Table.Th className={classes.c16}>From</Table.Th>
              {sortable('area', 'To')}
              {sortable('Velocity', 'Vel')}
              {sortable('AgentName', 'Agent/NP')}
              {sortable('CourierName', 'Courier')}
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {sorted.map((run) => {
              const rowKey = runRowKey(run);
              const selected = selectedIds.includes(rowKey);
              const progress = runCompletion(run, viewMode);
              // Legacy runList.tpl:40-41 column bindings:
              //   From = fromCities || pickupCity || suburbs || ''
              //   To   = toLocationName || area || ''
              // (SP `PickupCity` doesn't exist server-side; legacy
              //  falls straight to suburbs when fromCities is empty.)
              const fromValue = run.fromCities || firstSuburb(run.suburbs) || '';
              const toValue = run.toLocationName || run.area || '';
              const tint = selected ? runColorMap?.[rowKey] : undefined;
              const dropHover = dropTargetId === rowKey;
              return (
                <Table.Tr
                  key={rowKey}
                  onClick={(e) => onSelect(rowKey, { ctrl: e.ctrlKey || e.metaKey, shift: e.shiftKey })}
                  onContextMenu={onContextMenu ? (e) => onContextMenu(e, run) : undefined}
                  onDragOver={(onDropCourier || onDropRunJobs) ? (e) => {
                    // Only accept a drag when the payload is one we
                    // recognise (courier row from RvCouriersBox, or a
                    // batch of job rows from the middle-pane Run Jobs
                    // table). Prevents unrelated drags (files, browser
                    // images etc.) from firing our onDrop.
                    const types = e.dataTransfer.types;
                    const wantsCourier = onDropCourier && types.includes('application/rv-courier-code');
                    const wantsJobs = onDropRunJobs && types.includes('application/rv-run-jobs');
                    if (wantsCourier || wantsJobs) {
                      e.preventDefault();
                      e.dataTransfer.dropEffect = 'move';
                      if (dropTargetId !== rowKey) setDropTargetId(rowKey);
                    }
                  } : undefined}
                  onDragLeave={(onDropCourier || onDropRunJobs) ? () => {
                    if (dropTargetId === rowKey) setDropTargetId(null);
                  } : undefined}
                  onDrop={(onDropCourier || onDropRunJobs) ? (e) => {
                    e.preventDefault();
                    setDropTargetId(null);
                    // Jobs payload takes precedence if both are present
                    // (shouldn't happen in normal flow but guarding
                    // keeps behaviour predictable).
                    if (onDropRunJobs) {
                      const raw = e.dataTransfer.getData('application/rv-run-jobs');
                      if (raw) {
                        try {
                          const parsed = JSON.parse(raw) as { fromRunId: number; jobIds: number[] };
                          if (parsed && Array.isArray(parsed.jobIds) && parsed.jobIds.length > 0) {
                            onDropRunJobs(run, parsed.fromRunId, parsed.jobIds);
                            return;
                          }
                        } catch { /* malformed payload - fall through */ }
                      }
                    }
                    if (onDropCourier) {
                      const code = e.dataTransfer.getData('application/rv-courier-code');
                      if (code) onDropCourier(run, code);
                    }
                  } : undefined}
                  style={tint ? { backgroundColor: tint + '33' /* 20% alpha */, borderLeft: `4px solid ${tint}` } : undefined}
                  data-selected-bg={!dropHover && !tint && selected ? 'true' : undefined}
                  className={`${classes.c15} ${
                    dropHover ? classes.c11 : ''
                  } ${
                    !dropHover && (tint ? '' : selected ? classes.c12 : classes.c13)
                  } ${run.isMissing && !tint ? classes.c14 : ''}`}
                  title={run.suburbs ?? undefined}
                >
                  <Table.Td className={classes.runName} title={run.name ?? undefined}>
                    {run.name ?? '-'}
                    {run.preAssigned === 1 && (
                      <Text component="span" ml={4} display="inline-block" c="white" px={4} bdrs="sm" className={classes.c17}>P</Text>
                    )}
                  </Table.Td>
                  <Table.Td className={classes.c19}>
                    <RvProgress label={run.name ?? 'Run'} progress={progress} />
                  </Table.Td>
                  <Table.Td className={classes.c20}>
                    <RvStatus run={run} mode={viewMode} />
                  </Table.Td>
                  <Table.Td className={classes.c18} title={fromValue || undefined}>
                    {fromValue || <Text component="span" className={classes.c5}>-</Text>}
                  </Table.Td>
                  <Table.Td className={classes.c18} title={toValue || undefined}>
                    {toValue || <Text component="span" className={classes.c5}>-</Text>}
                  </Table.Td>
                  <Table.Td className={classes.c20}>
                    <VelocityDot velocity={run.velocity} />
                  </Table.Td>
                  <Table.Td className={classes.c20}>
                    {run.agentName || <Text component="span" className={classes.c5}>-</Text>}
                    {run.isNpAgent && (
                      <Text component="span" ml={4} display="inline-block" c="white" px={4} bdrs="sm" className={classes.c22}>NP</Text>
                    )}
                  </Table.Td>
                  <Table.Td className={classes.c20}>
                    <RvAssignCell
                      onPick={onAssignCourier ? (c) => onAssignCourier(run, c) : undefined}
                      empty={<Text component="span" className={classes.c5}>-</Text>}
                    >
                      {run.courierName?.trim() ? (
                        <>
                          {run.courierName}
                          {run.courierCode && <Text component="span" className={classes.c5}>:{run.courierCode}</Text>}
                          {run.courierPercentageFormatted && (
                            <Text component="span" ml={4} className={classes.c5}>({run.courierPercentageFormatted})</Text>
                          )}
                        </>
                      ) : null}
                    </RvAssignCell>
                  </Table.Td>
                </Table.Tr>
              );
            })}
            {sorted.length === 0 && !isLoading && (
              <Table.Tr data-section>
                <Table.Td className={classes.c23} colSpan={8}>
                  No runs for this date + filter combination.
                </Table.Td>
              </Table.Tr>
            )}
          </Table.Tbody>
        </Table>
      </Box>
    </Stack>
  );
}
