import { runCompletion, runStatus } from '../../lib/routeProgress';
import type { ViewMode } from '../../lib/runViewerViewMode';
import { RvStatus } from './RvProgress';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Table } from '@mantine/core';
import type { BulkRun } from '../../services/routeViewerService';
import { runRowKey } from '../../lib/runViewerSelection';
import { RvBox } from './RvBox';
import { RvAssignCell, type PickedCourier } from './RvAssignCell';
import classes from './RvRunListLite.module.css';
import listTable from '../common/listTable.module.css';

// Slimmed 6-column run-list variant used by Pre Assigned / Returns /
// Exceptions boxes (master Sections 7.6 / 7.7 / 7.8). Same row shape
// (Run / Area / To / Jobs / Status / Courier) as the primary Run List.
//
// Legacy preRunList / returnList / exceptions .tpl each expose header
// click-to-sort per column - a real UX regression if we drop it. Sort
// is per-instance (state lives in this component) so each slim box
// remembers its own column + direction independently.
//
// The filter that produces each variant is applied client-side against
// the same BulkRun[] the parent already has - the SP does not have a
// dedicated preAssign / returns / exceptions branch. Reasonable given
// tenants of the current size; if the row count on any run-date gets
// >5,000 we push the filter into the SP.

type Variant = 'preAssigned' | 'returns' | 'exceptions';

interface Props {
  variant: Variant;
  viewMode?: ViewMode;
  runs: BulkRun[];
  /** Selected row keys (runRowKey). #311 / #326: a run pre-assigned to
   *  two drivers is two rows with one run id. */
  selectedIds: string[];
  onSelect: (key: string, mods: { ctrl: boolean; shift: boolean }) => void;
  onContextMenu?: (e: React.MouseEvent, run: BulkRun) => void;
  /** Audit item 19: per-run tint keyed by run id, populated only when
   *  the operator has 2+ runs selected. Matches the primary Run List
   *  tint behaviour (RvRunList) so rows across Pre Assigned / Returns /
   *  Exceptions line up with the same-coloured map pins. */
  runColorMap?: Record<string, string>;
  /** Reports the filtered id list every time it changes so the parent
   *  can drive Up/Down arrow-key navigation over the same rows the
   *  operator sees. */
  onVisibleRunsChange?: (keys: string[]) => void;
  /** Courier picked in the Courier cell's inline search (RvAssignCell).
   *  Omitted = plain text. */
  onAssignCourier?: (run: BulkRun, courier: PickedCourier) => Promise<void>;
}

const TITLES: Record<Variant, string> = {
  preAssigned: 'Pre Assigned List',
  returns: 'Returns / Redeliveries List',
  exceptions: 'Exceptions List',
};

function filterRuns(runs: BulkRun[], variant: Variant): BulkRun[] {
  switch (variant) {
    case 'preAssigned':
      // preAssigned flag on the row (SP emits 0/1 int, not bool).
      return runs.filter((r) => r.preAssigned === 1);
    case 'returns':
      return runs.filter((r) => r.hasReturns);
    case 'exceptions':
      // "Missing" marker or 0-active runs land here. Kept broad because
      // the legacy exception definition is fuzzy (Section 7.8 has no
      // strict predicate); operator can right-click to reset.
      return runs.filter((r) => r.isMissing || r.status?.trim().toUpperCase() === 'V');
  }
}

type SortKey = 'name' | 'area' | 'to' | 'jobs' | 'status' | 'courier';

/** Extract the sort value for a run under the given column. Keeps the
 *  same fallback shape the cells render (first suburb for `to`,
 *  job total for `jobs`) so the sorted order lines up with
 *  what the operator sees on screen. */
function sortValue(r: BulkRun, key: SortKey, viewMode: ViewMode): string | number {
  switch (key) {
    case 'name':    return (r.name ?? '').toLowerCase();
    case 'area':    return (r.area ?? '').toLowerCase();
    case 'to':      return ((r.suburbs ?? '').split(/[;,]/)[0].trim() || '').toLowerCase();
    case 'jobs':    return runCompletion(r, viewMode).total ?? -1;
    case 'status':  return runStatus(r, viewMode).order;
    case 'courier': return (r.courierName ?? '').toLowerCase();
  }
}

export function RvRunListLite({ variant, viewMode = 'Combined', runs, selectedIds, onSelect, onContextMenu, runColorMap, onVisibleRunsChange, onAssignCourier }: Props) {
  // Per-instance sort state. Each slim box remembers its own column +
  // direction so an operator sorting Preassigned by Courier does not
  // scramble Returns' default alphabetical order.
  const [sortKey, setSortKey] = useState<SortKey>('name');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');
  const toggleSort = (k: SortKey) => {
    if (sortKey === k) setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    else { setSortKey(k); setSortDir('asc'); }
  };

  const filtered = filterRuns(runs, variant);
  const sorted = useMemo(() => {
    const copy = filtered.slice();
    copy.sort((a, b) => {
      const av = sortValue(a, sortKey, viewMode);
      const bv = sortValue(b, sortKey, viewMode);
      if (av < bv) return sortDir === 'asc' ? -1 : 1;
      if (av > bv) return sortDir === 'asc' ? 1 : -1;
      return 0;
    });
    return copy;
  }, [filtered, sortKey, sortDir, viewMode]);

  const lastVisibleKey = useRef<string>('');
  useEffect(() => {
    if (!onVisibleRunsChange) return;
    const ids = sorted.map(runRowKey);
    const key = ids.join(',');
    if (key === lastVisibleKey.current) return;
    lastVisibleKey.current = key;
    onVisibleRunsChange(ids);
    // sorted is recomputed each render; the key check above debounces
    // callback churn to when the id list actually changes.
  });

  const arrow = (k: SortKey) => (sortKey === k ? (sortDir === 'asc' ? ' ▲' : ' ▼') : '');
  const thClass = classes.k1;

  return (
    <RvBox title={TITLES[variant]}>
      <Table className={`${listTable.table} ${classes.c1}`}>
        <Table.Thead className={classes.c2}>
          <Table.Tr className={classes.c3}>
            <Table.Th className={thClass} onClick={() => toggleSort('name')}>Run{arrow('name')}</Table.Th>
            <Table.Th className={thClass} onClick={() => toggleSort('area')}>Area{arrow('area')}</Table.Th>
            <Table.Th className={thClass} onClick={() => toggleSort('to')}>To{arrow('to')}</Table.Th>
            <Table.Th className={thClass} onClick={() => toggleSort('jobs')}>Jobs{arrow('jobs')}</Table.Th>
            <Table.Th className={thClass} onClick={() => toggleSort('status')}>Status{arrow('status')}</Table.Th>
            <Table.Th className={thClass} onClick={() => toggleSort('courier')}>Courier{arrow('courier')}</Table.Th>
          </Table.Tr>
        </Table.Thead>
        <Table.Tbody>
          {sorted.map((r) => {
            const rowKey = runRowKey(r);
            const progress = runCompletion(r, viewMode);
            const selected = selectedIds.includes(rowKey);
            // Only tint when the row is one of the currently-selected
            // runs; unselected rows keep the default hover behaviour so
            // the operator can still tell which extra rows exist.
            const tint = selected ? runColorMap?.[rowKey] : undefined;
            return (
              <Table.Tr
                key={rowKey}
                onClick={(e) => onSelect(rowKey, { ctrl: e.ctrlKey || e.metaKey, shift: e.shiftKey })}
                onContextMenu={onContextMenu ? (e) => onContextMenu(e, r) : undefined}
                style={tint ? { backgroundColor: tint + '33' /* 20% alpha */, borderLeft: `4px solid ${tint}` } : undefined}
                data-selected-bg={!tint && selected ? 'true' : undefined}
                className={`${classes.c6} ${
                  tint ? '' : selected ? classes.c4 : classes.c5
                }`}
              >
                <Table.Td className={classes.c7}>{r.name ?? '-'}</Table.Td>
                <Table.Td className={classes.c8}>{r.area ?? '-'}</Table.Td>
                <Table.Td className={classes.c9} title={r.suburbs ?? undefined}>
                  {r.suburbs?.split(/[;,]/)[0].trim() || '-'}
                </Table.Td>
                <Table.Td className={classes.c8}>{progress.done != null ? `${progress.done}/${progress.total}` : '-'}</Table.Td>
                <Table.Td className={classes.c8}><RvStatus run={r} mode={viewMode} /></Table.Td>
                <Table.Td className={classes.c8}>
                  <RvAssignCell onPick={onAssignCourier ? (c) => onAssignCourier(r, c) : undefined}>
                    {r.courierName?.trim() || null}
                  </RvAssignCell>
                </Table.Td>
              </Table.Tr>
            );
          })}
          {sorted.length === 0 && (
            <Table.Tr data-section>
              <Table.Td className={classes.c10} colSpan={6}>
                None.
              </Table.Td>
            </Table.Tr>
          )}
        </Table.Tbody>
      </Table>
    </RvBox>
  );
}
