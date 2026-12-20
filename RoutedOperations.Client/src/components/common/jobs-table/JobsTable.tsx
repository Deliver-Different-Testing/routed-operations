import { Checkbox, Table, Text, UnstyledButton } from '@mantine/core';
import { Fragment, useMemo, type ComponentPropsWithoutRef, type Key, type ReactNode } from 'react';
import { TableSkeletonRows } from '../LoadingState';
import { cx } from '../../../lib/cx';
import type { JobsTableColumn, JobsTableSort } from './jobsTableColumns';
import classes from './JobsTable.module.css';

/** Attributes a host may put on a body row (drag, click, context menu, selected styling). */
export type JobsTableRowProps = Omit<ComponentPropsWithoutRef<'tr'>, 'children'> & {
  'data-selected'?: 'true';
};

/** Optional leading checkbox column. Route Builder uses it; Route Viewer selects by ctrl-click instead. */
export interface JobsTableSelection<Row> {
  isSelected: (row: Row) => boolean;
  onToggle: (row: Row) => void;
  allSelected: boolean;
  onToggleAll: () => void;
  /** Accessible name of a row checkbox, e.g. "Select job JOB-1". */
  rowLabel: (row: Row) => string;
}

/** Optional group header rows. Rows must already be ordered so each group is contiguous. */
export interface JobsTableGrouping<Row> {
  groupKey: (row: Row) => string;
  renderHeader: (groupKey: string, rows: Row[]) => ReactNode;
}

export interface JobsTableProps<Row> {
  /** Column registry (the catalogue). */
  columns: readonly JobsTableColumn<Row>[];
  /** Ids to show, in display order. Unknown ids are ignored. */
  visibleColumnIds: readonly string[];
  /** Px widths by column id. Omit to let the browser size columns (today's behaviour). */
  columnWidths?: Readonly<Record<string, number>>;
  rows: readonly Row[];
  rowKey: (row: Row) => Key;
  /** Host-owned row attributes: className, draggable, onDragStart, onClick, onContextMenu, title, data-selected. */
  getRowProps?: (row: Row) => JobsTableRowProps;
  sort?: JobsTableSort | null;
  /** Called with the clicked column's sortKey. The host decides the next sort state. */
  onSortClick?: (sortKey: string) => void;
  selection?: JobsTableSelection<Row>;
  grouping?: JobsTableGrouping<Row>;
  /** Shown in a full-width row when `rows` is empty and not loading. */
  emptyState?: ReactNode;
  /** Appends skeleton rows after the data rows. */
  loading?: boolean;
}

/**
 * Shared jobs grid for Route Viewer and Route Builder (Part 6 R1). Renders
 * the registry columns named in `visibleColumnIds`; everything page-specific
 * (drag-to-run, multi-select, context menus, group headers) comes in through
 * `getRowProps`, `selection` and `grouping` so the table never knows about it.
 */
export function JobsTable<Row>({
  columns,
  visibleColumnIds,
  columnWidths,
  rows,
  rowKey,
  getRowProps,
  sort,
  onSortClick,
  selection,
  grouping,
  emptyState,
  loading,
}: JobsTableProps<Row>) {
  const visible = useMemo(() => {
    const byId = new Map(columns.map((c) => [c.id, c]));
    const out: JobsTableColumn<Row>[] = [];
    const seen = new Set<string>();
    for (const id of visibleColumnIds) {
      const col = byId.get(id);
      if (!col || seen.has(id)) continue;
      out.push(col);
      seen.add(id);
    }
    return out;
  }, [columns, visibleColumnIds]);

  const colSpan = visible.length + (selection ? 1 : 0);

  const groupRows = useMemo(() => {
    if (!grouping) return null;
    const map = new Map<string, Row[]>();
    for (const r of rows) {
      const k = grouping.groupKey(r);
      const list = map.get(k);
      if (list) list.push(r); else map.set(k, [r]);
    }
    return map;
  }, [grouping, rows]);

  const widthStyle = (col: JobsTableColumn<Row>) =>
    columnWidths ? { width: columnWidths[col.id] ?? col.width } : undefined;

  let lastGroup: string | null = null;

  return (
    <Table className={classes.table}>
      <Table.Thead className={classes.head}>
        <Table.Tr className={classes.headRow}>
          {selection && (
            <Table.Th className={classes.selectCell}>
              <Checkbox
                size="xs"
                aria-label="Select all"
                checked={selection.allSelected}
                onChange={selection.onToggleAll}
              />
            </Table.Th>
          )}
          {visible.map((col) => {
            const sortKey = col.sortKey;
            const active = sortKey != null && sort?.key === sortKey;
            return (
              <Table.Th
                key={col.id}
                data-column-id={col.id}
                className={cx(classes.th, sortKey != null && classes.thSortable)}
                style={widthStyle(col)}
                onClick={sortKey != null && onSortClick ? () => onSortClick(sortKey) : undefined}
                aria-sort={active ? (sort!.dir === 'asc' ? 'ascending' : 'descending') : undefined}
              >
                {sortKey != null ? (
                  <UnstyledButton className={classes.sort}>
                    {col.label}
                    {active && <Text component="span" ml={4}>{sort!.dir === 'asc' ? '▲' : '▼'}</Text>}
                  </UnstyledButton>
                ) : col.label}
              </Table.Th>
            );
          })}
        </Table.Tr>
      </Table.Thead>
      <Table.Tbody>
        {rows.map((row) => {
          const key = rowKey(row);
          let header: ReactNode = null;
          if (grouping && groupRows) {
            const g = grouping.groupKey(row);
            if (g !== lastGroup) {
              lastGroup = g;
              header = (
                <Table.Tr data-section data-group-key={g}>
                  <Table.Td colSpan={colSpan} className={classes.groupHeader}>
                    {grouping.renderHeader(g, groupRows.get(g) ?? [])}
                  </Table.Td>
                </Table.Tr>
              );
            }
          }
          return (
            <Fragment key={key}>
              {header}
              <Table.Tr {...getRowProps?.(row)}>
                {selection && (
                  <Table.Td className={classes.cell} onClick={(e) => e.stopPropagation()}>
                    <Checkbox
                      size="xs"
                      aria-label={selection.rowLabel(row)}
                      checked={selection.isSelected(row)}
                      onChange={() => selection.onToggle(row)}
                    />
                  </Table.Td>
                )}
                {visible.map((col) => (
                  <Table.Td
                    key={col.id}
                    className={cx(classes.cell, col.cellClassName)}
                    title={col.cellTitle?.(row)}
                  >
                    {col.render(row)}
                  </Table.Td>
                ))}
              </Table.Tr>
            </Fragment>
          );
        })}
        {rows.length === 0 && !loading && emptyState != null && (
          <Table.Tr data-section>
            <Table.Td colSpan={colSpan} className={classes.empty}>
              {emptyState}
            </Table.Td>
          </Table.Tr>
        )}
        {loading && <TableSkeletonRows colSpan={colSpan} />}
      </Table.Tbody>
    </Table>
  );
}

/** Cell class names columns can use, so registries outside this folder match the shared look. */
export const jobsTableCellClasses = {
  mono: classes.mono,
  ellipsis: classes.ellipsis,
  ellipsisWide: classes.ellipsisWide,
};
