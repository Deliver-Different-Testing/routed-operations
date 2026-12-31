import { Table, UnstyledButton } from '@mantine/core';
import type { SortDir } from '../../lib/listSort';

/** A sortable column header (rule 9): a real button inside the th, with
 *  aria-sort on the th for the active column. */
export function SortTh({
  label,
  sortKey,
  sort,
  dir,
  onSort,
  className,
}: {
  label: React.ReactNode;
  sortKey: string;
  sort: string;
  dir: SortDir;
  onSort: (key: string) => void;
  className?: string;
}) {
  const active = sort === sortKey;
  return (
    <Table.Th scope="col" className={className} aria-sort={active ? (dir === 'asc' ? 'ascending' : 'descending') : 'none'}>
      <UnstyledButton
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          onSort(sortKey);
        }}
        fz="inherit"
        fw="inherit"
        c="inherit"
        style={{ display: 'inline-flex', alignItems: 'center', gap: 4, whiteSpace: 'nowrap' }}
      >
        {label}
        <span aria-hidden style={{ opacity: active ? 1 : 0.4 }}>
          {active ? (dir === 'asc' ? '▲' : '▼') : '⇅'}
        </span>
      </UnstyledButton>
    </Table.Th>
  );
}
