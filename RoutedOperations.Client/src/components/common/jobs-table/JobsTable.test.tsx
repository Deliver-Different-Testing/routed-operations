import { describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, within } from '@testing-library/react';
import { renderWithProviders } from '@/test/renderWithProviders';
import { JobsTable, type JobsTableProps } from './JobsTable';
import { defaultVisibleColumnIds, type JobsTableColumn } from './jobsTableColumns';

interface Row { id: number; job: string; city: string; zip: string }

const ROWS: Row[] = [
  { id: 1, job: 'J-1', city: 'Ponsonby', zip: '1011' },
  { id: 2, job: 'J-2', city: 'Ponsonby', zip: '1011' },
  { id: 3, job: 'J-3', city: 'Grey Lynn', zip: '1021' },
];

const COLUMNS: JobsTableColumn<Row>[] = [
  { id: 'jobNumber', label: 'Job #', width: 110, defaultVisible: true, sortKey: 'job', render: (r) => r.job },
  { id: 'city', label: 'City', width: 130, defaultVisible: true, render: (r) => r.city },
  { id: 'zip', label: 'ZIP', width: 70, defaultVisible: false, sortKey: 'zip', render: (r) => r.zip },
];

function renderTable(over: Partial<JobsTableProps<Row>> = {}) {
  return renderWithProviders(
    <JobsTable<Row>
      columns={COLUMNS}
      visibleColumnIds={['jobNumber', 'city']}
      rows={ROWS}
      rowKey={(r) => r.id}
      {...over}
    />,
  );
}

const headerTexts = () => screen.getAllByRole('columnheader').map((th) => th.textContent);

describe('JobsTable', () => {
  // Saved layouts (Jacob's column editor) only carry ids, so the id list alone
  // must decide which columns show and in what order.
  it('renders only the visible ids, in the order given, not registry order', () => {
    renderTable({ visibleColumnIds: ['zip', 'jobNumber'] });
    expect(headerTexts()).toEqual(['ZIP', 'Job #']);
    const firstRow = screen.getByText('J-1').closest('tr')!;
    expect(within(firstRow).getAllByRole('cell').map((td) => td.textContent)).toEqual(['1011', 'J-1']);
    expect(screen.queryByText('Ponsonby')).toBeNull();
  });

  it('ignores unknown and duplicate ids so a stale saved layout cannot break the table', () => {
    renderTable({ visibleColumnIds: ['city', 'retired-column', 'city', 'jobNumber'] });
    expect(headerTexts()).toEqual(['City', 'Job #']);
  });

  it('defaultVisibleColumnIds keeps registry order and drops defaultVisible=false', () => {
    expect(defaultVisibleColumnIds(COLUMNS)).toEqual(['jobNumber', 'city']);
  });

  it('leaves widths to the browser unless columnWidths is passed', () => {
    renderTable();
    expect(screen.getByRole('columnheader', { name: 'City' }).style.width).toBe('');
  });

  it('applies saved widths by id and falls back to the registry default for the rest', () => {
    renderTable({ columnWidths: { city: 222 } });
    expect(screen.getByRole('columnheader', { name: 'City' }).style.width).toBe('222px');
    expect(screen.getByRole('columnheader', { name: 'Job #' }).style.width).toBe('110px');
  });

  it('reports the sortKey on header click and marks the active sort with aria-sort', () => {
    const onSortClick = vi.fn();
    renderTable({ visibleColumnIds: ['jobNumber', 'city', 'zip'], sort: { key: 'zip', dir: 'desc' }, onSortClick });
    fireEvent.click(screen.getByText('Job #'));
    expect(onSortClick).toHaveBeenCalledWith('job');
    expect(screen.getByRole('columnheader', { name: /ZIP/ })).toHaveAttribute('aria-sort', 'descending');
    // A column with no sortKey is not sortable: clicking it reports nothing.
    onSortClick.mockClear();
    fireEvent.click(screen.getByText('City'));
    expect(onSortClick).not.toHaveBeenCalled();
  });

  it('does not reorder rows itself; the host owns sorting', () => {
    renderTable({ sort: { key: 'job', dir: 'desc' } });
    const jobs = screen.getAllByRole('row').slice(1).map((tr) => within(tr).getAllByRole('cell')[0].textContent);
    expect(jobs).toEqual(['J-1', 'J-2', 'J-3']);
  });

  it('spreads host row props so drag, click and selected styling stay with the host', () => {
    const onClick = vi.fn();
    renderTable({
      getRowProps: (r) => ({ draggable: true, onClick: () => onClick(r.id), 'data-selected': r.id === 2 ? 'true' : undefined }),
    });
    const row2 = screen.getByText('J-2').closest('tr')!;
    expect(row2).toHaveAttribute('draggable', 'true');
    expect(row2.dataset.selected).toBe('true');
    expect(screen.getByText('J-1').closest('tr')!.dataset.selected).toBeUndefined();
    fireEvent.click(row2);
    expect(onClick).toHaveBeenCalledWith(2);
  });

  describe('selection', () => {
    function selection(over = {}) {
      return {
        isSelected: (r: Row) => r.id === 1,
        onToggle: vi.fn(),
        allSelected: false,
        onToggleAll: vi.fn(),
        rowLabel: (r: Row) => `Select job ${r.job}`,
        ...over,
      };
    }

    it('adds a leading checkbox column wired to the host callbacks', () => {
      const sel = selection();
      renderTable({ selection: sel });
      expect(screen.getByLabelText('Select job J-1')).toBeChecked();
      expect(screen.getByLabelText('Select job J-2')).not.toBeChecked();
      fireEvent.click(screen.getByLabelText('Select job J-3'));
      expect(sel.onToggle).toHaveBeenCalledWith(ROWS[2]);
      fireEvent.click(screen.getByLabelText('Select all'));
      expect(sel.onToggleAll).toHaveBeenCalledTimes(1);
    });

    it('a checkbox click does not also fire the row click (row click = open job)', () => {
      const onRowClick = vi.fn();
      renderTable({ selection: selection(), getRowProps: () => ({ onClick: onRowClick }) });
      fireEvent.click(screen.getByLabelText('Select job J-2'));
      expect(onRowClick).not.toHaveBeenCalled();
    });

    it('has no checkbox column when the host does not ask for selection', () => {
      renderTable();
      expect(screen.queryByLabelText('Select all')).toBeNull();
    });
  });

  it('inserts one header row per contiguous group, spanning every column, with that group\'s rows', () => {
    const renderHeader = vi.fn((key: string, rows: Row[]) => `${key} (${rows.length})`);
    renderTable({
      selection: { isSelected: () => false, onToggle: vi.fn(), allSelected: false, onToggleAll: vi.fn(), rowLabel: (r) => r.job },
      grouping: { groupKey: (r) => r.zip, renderHeader },
    });
    const bodyRows = screen.getAllByRole('row').slice(1);
    expect(bodyRows.map((tr) => tr.textContent)).toEqual([
      '1011 (2)', 'J-1Ponsonby', 'J-2Ponsonby', '1021 (1)', 'J-3Grey Lynn',
    ]);
    const header = screen.getByText('1011 (2)').closest('td')!;
    // 2 visible columns + the checkbox column.
    expect(header).toHaveAttribute('colspan', '3');
    expect(header.closest('tr')).toHaveAttribute('data-section');
    expect(renderHeader).toHaveBeenCalledWith('1011', [ROWS[0], ROWS[1]]);
  });

  it('shows the empty state only when there are no rows and nothing is loading', () => {
    const { rerender } = renderTable({ rows: [], emptyState: 'No jobs match the current filters.' });
    expect(screen.getByText('No jobs match the current filters.').closest('td')).toHaveAttribute('colspan', '2');
    rerender(
      <JobsTable<Row> columns={COLUMNS} visibleColumnIds={['jobNumber', 'city']} rows={[]} rowKey={(r) => r.id}
        emptyState="No jobs match the current filters." loading />,
    );
    expect(screen.queryByText('No jobs match the current filters.')).toBeNull();
    expect(screen.getByRole('status')).toHaveTextContent('Loading...');
  });
});
