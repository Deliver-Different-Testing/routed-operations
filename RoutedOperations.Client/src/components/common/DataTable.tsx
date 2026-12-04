import { useMemo, useState, type ReactNode } from 'react';
import { Button, Group, Paper, Table, Text } from '@mantine/core';
import { TableSkeletonRows } from './LoadingState';

// Shared data table primitive. Every list surface in the Schedules
// module (Schedules, Zones, Postcode Groups, US Zone Groups, US Zone
// Names, Depots) renders through this so heights, sort, and pagination
// behave consistently.
//
// Design:
//   * Shell matches ScheduledRoutes.tsx (bg-white rounded-xl border
//     overflow-x-auto). Header row bg-[color:var(--dd-surface)]. No max-h on the
//     table - the natural page (default 25 rows) sizes it.
//   * Sortable headers - click to toggle asc / desc. First click on a
//     sortable header sorts ascending; second click flips to
//     descending; subsequent clicks alternate.
//   * Pagination footer - "Prev  Page N of M  Next" plus total row
//     count. Hidden when only one page.
//   * Row click delegates to onRowClick if provided. Cell-level click
//     handlers can stopPropagation to opt out (e.g. auto-book toggle).
//   * Empty + loading states rendered inside the table body so the
//     shell chrome stays consistent.

export type DataTableAlign = 'left' | 'right' | 'center';

export interface DataTableColumn<T> {
  /** Stable identity used for the sort state. */
  key: string;
  /** Header cell content. */
  label: ReactNode;
  /** Row cell content. */
  render: (row: T) => ReactNode;
  /** Enable header-click sorting on this column. */
  sortable?: boolean;
  /**
   * Sort key extractor. Only used when `sortable` is true. Return
   * a comparable value (string / number / Date). null / undefined
   * sort to the end. If omitted on a sortable column, no-op sort.
   */
  sortValue?: (row: T) => string | number | Date | null | undefined;
  align?: DataTableAlign;
  /** Extra classes on the cell (both header + body). */
  className?: string;
  /** Extra classes on the header cell only. Useful for width utilities. */
  headerClassName?: string;
}

export interface DataTableProps<T> {
  rows: T[];
  columns: DataTableColumn<T>[];
  rowKey: (row: T) => string | number;
  onRowClick?: (row: T) => void;
  /** Fallback content when rows is empty (and not loading). */
  emptyMessage?: ReactNode;
  loading?: boolean;
  /** Rows per page. Default 25. */
  pageSize?: number;
  /** Minimum table width, e.g. 'min-w-[900px]'. Prevents narrow layouts from squishing columns. */
  minWidth?: string;
  /** Initial sort. Column must be sortable + carry a sortValue. */
  defaultSort?: { key: string; dir: 'asc' | 'desc' };
  /**
   * When true, the sort/pagination state resets on rows-identity change.
   * Useful when reload swaps the entire dataset. Default true.
   */
  resetStateOnRowsChange?: boolean;
  /** Scroll the body inside this height (px or CSS length) with the header pinned. Omit to size to content. */
  maxHeight?: number | string;
}

const ALIGN_CLASS: Record<DataTableAlign, 'left' | 'right' | 'center'> = {
  left: 'left',
  right: 'right',
  center: 'center',
};

export function DataTable<T>({
  rows,
  columns,
  rowKey,
  onRowClick,
  emptyMessage = 'No rows.',
  loading = false,
  pageSize = 25,
  minWidth,
  defaultSort,
  resetStateOnRowsChange = true,
  maxHeight,
}: DataTableProps<T>) {
  const [sort, setSort] = useState<{ key: string; dir: 'asc' | 'desc' } | null>(defaultSort ?? null);
  const [page, setPage] = useState(0);

  // Reset page (and optionally sort) whenever the incoming rows array
  // reference changes - the caller is typically loading a fresh page
  // of data and expects to see page 0. Kept sort sticky because the
  // operator's sort preference outlives one reload.
  const rowsIdentity = rows; // referentially checked below via useMemo dep
  useMemo(() => {
    if (resetStateOnRowsChange) setPage(0);
    return null;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rowsIdentity]);

  const sortedRows = useMemo(() => {
    if (!sort) return rows;
    const col = columns.find((c) => c.key === sort.key);
    if (!col?.sortable || !col.sortValue) return rows;
    const getKey = col.sortValue;
    const copy = rows.slice();
    copy.sort((a, b) => {
      const va = getKey(a);
      const vb = getKey(b);
      // null / undefined always sort to the end regardless of dir.
      if (va == null && vb == null) return 0;
      if (va == null) return 1;
      if (vb == null) return -1;
      let cmp: number;
      if (typeof va === 'number' && typeof vb === 'number') cmp = va - vb;
      else if (va instanceof Date && vb instanceof Date) cmp = va.getTime() - vb.getTime();
      else cmp = String(va).localeCompare(String(vb), undefined, { numeric: true, sensitivity: 'base' });
      return sort.dir === 'asc' ? cmp : -cmp;
    });
    return copy;
  }, [rows, sort, columns]);

  const totalPages = Math.max(1, Math.ceil(sortedRows.length / pageSize));
  const currentPage = Math.min(page, totalPages - 1);
  const start = currentPage * pageSize;
  const paged = sortedRows.slice(start, start + pageSize);

  const toggleSort = (col: DataTableColumn<T>) => {
    if (!col.sortable || !col.sortValue) return;
    setSort((prev) => {
      if (!prev || prev.key !== col.key) return { key: col.key, dir: 'asc' };
      return { key: col.key, dir: prev.dir === 'asc' ? 'desc' : 'asc' };
    });
  };

  return (
    <div>
      <Paper withBorder radius="card" style={{ overflowX: 'auto', ...(maxHeight != null ? { maxHeight, overflowY: 'auto' } : null) }}>
        <Table className={minWidth} fz="xs" horizontalSpacing={8} verticalSpacing={6} highlightOnHover={!!onRowClick}>
          <Table.Thead style={{ background: 'var(--dd-surface)', borderBottom: '1px solid var(--dd-outline-variant)', ...(maxHeight != null ? { position: 'sticky', top: 0, zIndex: 1 } : null) }}>
            <Table.Tr>
              {columns.map((col) => {
                const isActive = sort?.key === col.key;
                const isSortable = !!col.sortable && !!col.sortValue;
                const textAlign = col.align ? ALIGN_CLASS[col.align] : 'left';
                return (
                  <Table.Th
                    key={col.key}
                    scope="col"
                    fz="xs"
                    fw={600}
                    c="dimmed"
                    ta={textAlign}
                    className={`${col.className ?? ''} ${col.headerClassName ?? ''}`}
                    style={isSortable ? { cursor: 'pointer', userSelect: 'none' } : undefined}
                    onClick={isSortable ? () => toggleSort(col) : undefined}
                    tabIndex={isSortable ? 0 : undefined}
                    onKeyDown={isSortable ? (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggleSort(col); } } : undefined}
                    aria-sort={isActive ? (sort!.dir === 'asc' ? 'ascending' : 'descending') : undefined}
                  >
                    <Group component="span" gap={4} wrap="nowrap" display="inline-flex">
                      {col.label}
                      {isSortable && (
                        <Text component="span" fz="xs" c={isActive ? 'brand' : 'dimmed'} aria-hidden>
                          {isActive ? (sort!.dir === 'asc' ? '▲' : '▼') : '⇅'}
                        </Text>
                      )}
                    </Group>
                  </Table.Th>
                );
              })}
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {paged.map((row) => (
              <Table.Tr
                key={rowKey(row)}
                onClick={onRowClick ? () => onRowClick(row) : undefined}
                style={onRowClick ? { cursor: 'pointer' } : undefined}
              >
                {columns.map((col) => (
                  <Table.Td key={col.key} ta={col.align ? ALIGN_CLASS[col.align] : undefined} className={col.className}>
                    {col.render(row)}
                  </Table.Td>
                ))}
              </Table.Tr>
            ))}
            {!loading && paged.length === 0 && (
              <Table.Tr>
                <Table.Td colSpan={columns.length} p="lg" ta="center" fs="italic" c="dimmed">
                  {emptyMessage}
                </Table.Td>
              </Table.Tr>
            )}
            {loading && paged.length === 0 && <TableSkeletonRows colSpan={columns.length} rows={5} />}
          </Table.Tbody>
        </Table>
      </Paper>

      {totalPages > 1 && (
        <Group justify="space-between" mt={8} gap="xs" fz="xs" c="dimmed">
          <div>
            <span>Showing </span>
            <Text component="span" fw={600} c="var(--mantine-color-text)" inherit>{start + 1}</Text>
            <span> - </span>
            <Text component="span" fw={600} c="var(--mantine-color-text)" inherit>{Math.min(start + pageSize, sortedRows.length)}</Text>
            <span> of </span>
            <Text component="span" fw={600} c="var(--mantine-color-text)" inherit>{sortedRows.length}</Text>
          </div>
          <Group gap={4} wrap="nowrap">
            <Button
              type="button"
              variant="default"
              size="compact-xs"
              onClick={() => setPage((p) => Math.max(0, p - 1))}
              disabled={currentPage === 0}
              aria-label="Previous page"
            >
              ←
            </Button>
            <span style={{ padding: '0 8px', fontVariantNumeric: 'tabular-nums' }}>
              Page <Text component="span" fw={600} c="var(--mantine-color-text)" inherit>{currentPage + 1}</Text> of {totalPages}
            </span>
            <Button
              type="button"
              variant="default"
              size="compact-xs"
              onClick={() => setPage((p) => Math.min(totalPages - 1, p + 1))}
              disabled={currentPage >= totalPages - 1}
              aria-label="Next page"
            >
              →
            </Button>
          </Group>
        </Group>
      )}
    </div>
  );
}
