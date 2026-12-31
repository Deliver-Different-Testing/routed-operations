// Column sort for the Schedules lists (rule 9). Pure; no React.

export type SortDir = 'asc' | 'desc';
export type SortValue = string | number | boolean | null | undefined;

/** Click on a header: a new column starts ascending, the same column flips. */
export function nextSort(current: { sort: string; dir: SortDir }, key: string): { sort: string; dir: SortDir } {
  if (current.sort !== key) return { sort: key, dir: 'asc' };
  return { sort: key, dir: current.dir === 'asc' ? 'desc' : 'asc' };
}

/** Sorted copy; blanks go last either way, text compares naturally ("Run 2" before "Run 10"). */
export function sortRows<T>(rows: readonly T[], value: ((row: T) => SortValue) | undefined, dir: SortDir): T[] {
  if (!value) return rows.slice();
  const blank = (v: SortValue) => v == null || v === '';
  return rows
    .map((row, i) => ({ row, i, v: value(row) }))
    .sort((a, b) => {
      if (blank(a.v) || blank(b.v)) return blank(a.v) === blank(b.v) ? a.i - b.i : blank(a.v) ? 1 : -1;
      const x = typeof a.v === 'boolean' ? Number(a.v) : a.v;
      const y = typeof b.v === 'boolean' ? Number(b.v) : b.v;
      const cmp = typeof x === 'number' && typeof y === 'number'
        ? x - y
        : String(x).localeCompare(String(y), undefined, { numeric: true, sensitivity: 'base' });
      return (dir === 'asc' ? cmp : -cmp) || a.i - b.i;
    })
    .map((e) => e.row);
}
