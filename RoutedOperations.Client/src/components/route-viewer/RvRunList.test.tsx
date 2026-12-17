import { describe, expect, it, vi } from 'vitest';
import { screen, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '@/test/server';
import { renderWithProviders } from '@/test/renderWithProviders';
import { RvRunList, type ViewMode } from './RvRunList';
import type { BulkRun } from '../../services/routeViewerService';
import { runRowKey } from '../../lib/runViewerSelection';

// Minimal DataTransfer stub - jsdom doesn't ship one. We store
// mime->value pairs in a plain map, expose `types` via a getter,
// and mimic the setData / getData API RvRunList's handlers use.
function makeDT(initial: Record<string, string> = {}) {
  const bag = new Map<string, string>(Object.entries(initial));
  return {
    getData: (type: string) => bag.get(type) ?? '',
    setData: (type: string, value: string) => { bag.set(type, value); },
    get types() { return Array.from(bag.keys()); },
    dropEffect: 'none',
    effectAllowed: 'none',
  } as unknown as DataTransfer;
}

const mkRun = (over: Partial<BulkRun> = {}): BulkRun => ({
  id: 1,
  name: 'RUN-A',
  area: 'AKL',
  suburbs: 'Ponsonby',
  fromCities: null,
  toLocationName: null,
  velocity: null,
  hashKey: null,
  status: 'READY',
  jobs: 10,
  incompleteJobs: 3,
  totalPickup: 5,
  incompletePickup: 2,
  hasReturns: false,
  returnsTotal: 0,
  isMissing: false,
  preAssigned: 0,
  isActive: 1,
  courierId: null,
  courierName: 'Kev',
  courierCode: 'KEV',
  courierPercentageFormatted: null,
  courierOnlineStatus: null,
  courierOfflineMins: null,
  agentName: null,
  isNpAgent: false,
  ...over,
});

function renderList(over: Partial<Parameters<typeof RvRunList>[0]> = {}) {
  const defaults = {
    runs: [mkRun()],
    selectedIds: [],
    onSelect: vi.fn(),
    viewMode: 'Combined' as ViewMode,
    onViewModeChange: vi.fn(),
  };
  const props = { ...defaults, ...over };
  renderWithProviders(<RvRunList {...props} />);
  return props;
}

describe('RvRunList', () => {
  it('renders one row per run', () => {
    renderList({ runs: [mkRun({ id: 1, name: 'RUN-A' }), mkRun({ id: 2, name: 'RUN-B' })] });
    expect(screen.getByText('RUN-A')).toBeInTheDocument();
    expect(screen.getByText('RUN-B')).toBeInTheDocument();
  });

  it('renders empty state message', () => {
    renderList({ runs: [] });
    expect(screen.getByText(/No runs for this date/)).toBeInTheDocument();
  });

  it('renders loading label when isLoading=true', () => {
    renderList({ runs: [], isLoading: true });
    expect(screen.getByText(/Loading/)).toBeInTheDocument();
  });

  it('shows P badge for preAssigned run', () => {
    renderList({ runs: [mkRun({ preAssigned: 1 })] });
    expect(screen.getByText('P')).toBeInTheDocument();
  });

  it('shows NP badge for isNpAgent', () => {
    renderList({ runs: [mkRun({ isNpAgent: true, agentName: 'NP1' })] });
    expect(screen.getByText('NP')).toBeInTheDocument();
  });

  it('forwards click with modifier keys', async () => {
    const props = renderList({
      runs: [mkRun({ id: 5, name: 'RUN-5' })],
    });
    const user = userEvent.setup();
    await user.click(screen.getByText('RUN-5'));
    expect(props.onSelect).toHaveBeenCalledWith('5||0', expect.any(Object));
  });

  // A1 + Kevin's dispatch-web look: an empty Courier cell must offer an
  // obvious Assign chip (George 2026-12-16: clicking "-" did nothing and an
  // operator thought assigning was broken). FIX4: the chip opens an inline
  // courier search, like despatchweb CourierCell, and never selects the row.
  it('empty Courier cell: the Assign chip opens the courier search, not onSelect', async () => {
    const run = mkRun({ id: 7, courierName: null, courierCode: null });
    const props = renderList({ runs: [run], onAssignCourier: vi.fn() });
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Assign courier' }));
    expect(screen.getByRole('textbox', { name: 'Search courier' })).toHaveFocus();
    expect(props.onSelect).not.toHaveBeenCalled();
  });

  it('a picked courier goes to onAssignCourier with the row it was picked on', async () => {
    server.use(http.get('/api/runviewer/couriers/search', () =>
      HttpResponse.json({ response: [{ courierId: 31, code: 'DD1', name: 'Dana Driver' }] })));
    const run = mkRun({ id: 7, courierName: null, courierCode: null });
    const props = renderList({ runs: [run], onAssignCourier: vi.fn().mockResolvedValue(undefined) });
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Assign courier' }));
    await user.type(screen.getByRole('textbox', { name: 'Search courier' }), 'dana');
    await user.click(await screen.findByRole('option', { name: 'Dana Driver (DD1)' }));
    expect(props.onAssignCourier).toHaveBeenCalledWith(run, expect.objectContaining({ courierId: 31, code: 'DD1' }));
    expect(props.onSelect).not.toHaveBeenCalled();
  });

  it('assigned Courier cell keeps the name as a re-assign link', async () => {
    const run = mkRun({ id: 8, courierName: 'Kev', courierCode: 'KEV' });
    const props = renderList({ runs: [run], onAssignCourier: vi.fn() });
    const link = screen.getByTitle('Assign courier');
    expect(link.tagName).toBe('BUTTON');
    expect(link).toHaveTextContent('Kev');
    // a11y: screen readers hear the action plus who holds the run now.
    expect(link).toHaveAccessibleName('Assign courier: Kev:KEV');
    const user = userEvent.setup();
    await user.click(link);
    expect(screen.getByRole('textbox', { name: 'Search courier' })).toBeInTheDocument();
    expect(props.onSelect).not.toHaveBeenCalled();
  });

  // FIX4 (Steve + George 2026-12-17): Agents and Network Partners are
  // assigned only from the right-click Assign Route dialog.
  it('Agent cell stays plain text even when courier assign is on', () => {
    renderList({ runs: [mkRun({ agentName: 'Northshore' })], onAssignCourier: vi.fn() });
    expect(screen.getByText('Northshore').closest('button')).toBeNull();
    expect(screen.queryByTitle('Assign agent')).toBeNull();
  });

  it('cells are plain text when no assign handlers are passed', () => {
    renderList({ runs: [mkRun({ courierName: null, courierCode: null })] });
    expect(screen.queryByText('Assign')).toBeNull();
    expect(screen.queryByTitle('Assign courier')).toBeNull();
  });

  it('switches view mode when Inbound clicked', async () => {
    const props = renderList();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Inbound' }));
    expect(props.onViewModeChange).toHaveBeenCalledWith('Inbound');
  });

  it('renders Inbound cell values from totalPickup + incompletePickup', () => {
    renderList({
      viewMode: 'Inbound' as ViewMode,
      runs: [mkRun({ totalPickup: 8, incompletePickup: 4 })],
    });
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuetext', '4 of 8 done, 4 to do');
  });

  it('does not show completion for inconsistent outbound counts', () => {
    renderList({
      viewMode: 'Outbound' as ViewMode,
      runs: [mkRun({ jobs: 1, totalPickup: 5, incompleteJobs: 0, incompletePickup: 3 })],
    });
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
    expect(screen.getByTitle('Counts unavailable')).toBeInTheDocument();
  });

  it('sorts on Name column click + toggles direction', async () => {
    renderList({
      runs: [
        mkRun({ id: 1, name: 'Zeta' }),
        mkRun({ id: 2, name: 'Alpha' }),
      ],
    });
    const user = userEvent.setup();
    const header = screen.getByText(/^Run/);
    // Already sorted asc by name by default
    const rows = screen.getAllByRole('row');
    // First body row = Alpha
    expect(rows[1]).toHaveTextContent('Alpha');
    // Toggle to desc
    await user.click(header);
    const rowsDesc = screen.getAllByRole('row');
    expect(rowsDesc[1]).toHaveTextContent('Zeta');
  });

  it('shows a neutral Ready label', () => {
    const { container } = renderWithProviders(
      <RvRunList
        runs={[mkRun({ status: 'READY', incompleteJobs: 10 })]}
        selectedIds={[]}
        onSelect={vi.fn()}
        viewMode="Combined"
        onViewModeChange={vi.fn()}
      />,
    );
    const status = container.querySelector('[data-testid="run-status"]');
    expect(status).toHaveTextContent('Ready');
    expect(status).toHaveAttribute('data-tone', 'neutral');
  });

  it('sorts a part-done READY row after untouched work, including a split courier row', async () => {
    renderList({ runs: [
      mkRun({ id: 1, courierId: 7, name: 'Alpha', status: 'READY', incompleteJobs: 5 }),
      mkRun({ id: 1, courierId: 8, name: 'Zulu', status: 'BUILDING', incompleteJobs: 10 }),
      mkRun({ id: 2, name: 'Beta', status: 'COMPLETED', incompleteJobs: 0 }),
    ] });
    await userEvent.setup().click(screen.getByRole('button', { name: 'Status' }));
    expect(screen.getAllByTestId('run-status').map(s => s.textContent)).toEqual(['Ready', 'Part done', 'Completed']);
    expect(screen.getByText('Part done')).toHaveAttribute('data-tone', 'moving');
    expect(screen.getByRole('progressbar', { name: 'Alpha jobs done' })).toHaveAttribute('aria-valuenow', '5');
  });

  it('renders VelocityDot for each velocity color', () => {
    const runs = [
      mkRun({ id: 1, name: 'r', velocity: 'red' }),
      mkRun({ id: 2, name: 's', velocity: 'orange' }),
      mkRun({ id: 3, name: 't', velocity: 'green' }),
      mkRun({ id: 4, name: 'u', velocity: 'done' }),
      mkRun({ id: 5, name: 'v', velocity: null }),
    ];
    renderList({ runs });
    expect(screen.getByTitle('Partly in motion')).toBeInTheDocument();
    expect(screen.getByTitle('Started')).toBeInTheDocument();
  });

  it('shows selected row background', () => {
    const { container } = renderWithProviders(
      <RvRunList
        runs={[mkRun({ id: 9 })]}
        selectedIds={['9||0']}
        onSelect={vi.fn()}
        viewMode="Combined"
        onViewModeChange={vi.fn()}
      />,
    );
    expect(container.querySelector('[data-selected-bg="true"]')).toBeInTheDocument();
  });

  it('calls onDropRunJobs with parsed jobIds + fromRunId when a rv-run-jobs payload is dropped', () => {
    const onDropRunJobs = vi.fn();
    renderList({
      runs: [mkRun({ id: 42, name: 'TARGET' })],
      onDropRunJobs,
    });
    const row = screen.getByText('TARGET').closest('tr')!;
    const dt = makeDT({
      'application/rv-run-jobs': JSON.stringify({ fromRunId: 11, jobIds: [1001, 1002] }),
    });
    fireEvent.dragOver(row, { dataTransfer: dt });
    fireEvent.drop(row, { dataTransfer: dt });
    expect(onDropRunJobs).toHaveBeenCalledWith(expect.objectContaining({ id: 42 }), 11, [1001, 1002]);
  });

  it('does NOT call onDropRunJobs when the payload JSON is malformed', () => {
    const onDropRunJobs = vi.fn();
    const onDropCourier = vi.fn();
    renderList({
      runs: [mkRun({ id: 42, name: 'TARGET' })],
      onDropRunJobs,
      onDropCourier,
    });
    const row = screen.getByText('TARGET').closest('tr')!;
    const dt = makeDT({ 'application/rv-run-jobs': '{not json' });
    fireEvent.drop(row, { dataTransfer: dt });
    expect(onDropRunJobs).not.toHaveBeenCalled();
    expect(onDropCourier).not.toHaveBeenCalled();
  });

  it('still routes courier payload to onDropCourier when both drop handlers are wired', () => {
    const onDropRunJobs = vi.fn();
    const onDropCourier = vi.fn();
    renderList({
      runs: [mkRun({ id: 42, name: 'TARGET' })],
      onDropRunJobs,
      onDropCourier,
    });
    const row = screen.getByText('TARGET').closest('tr')!;
    const dt = makeDT({ 'application/rv-courier-code': 'KEV' });
    fireEvent.drop(row, { dataTransfer: dt });
    expect(onDropCourier).toHaveBeenCalledWith(expect.objectContaining({ id: 42 }), 'KEV');
    expect(onDropRunJobs).not.toHaveBeenCalled();
  });

  it('ignores an rv-run-jobs payload with empty jobIds', () => {
    const onDropRunJobs = vi.fn();
    renderList({
      runs: [mkRun({ id: 42, name: 'TARGET' })],
      onDropRunJobs,
    });
    const row = screen.getByText('TARGET').closest('tr')!;
    const dt = makeDT({
      'application/rv-run-jobs': JSON.stringify({ fromRunId: 11, jobIds: [] }),
    });
    fireEvent.drop(row, { dataTransfer: dt });
    expect(onDropRunJobs).not.toHaveBeenCalled();
  });

  // #311 / #326: run 41 with jobs on driver C7 and jobs on nobody comes back
  // as two rows with id 41. Each half must select, highlight and take drops
  // on its own; before, both halves answered to the bare id 41.
  describe('split run (one run id, two courier rows)', () => {
    const held = mkRun({ id: 41, name: 'RUN41', courierId: 7, courierCode: 'C7', courierName: 'Driver Seven' });
    const unheld = mkRun({ id: 41, name: 'RUN41', courierId: null, courierCode: null, courierName: null });

    it('selects the half that was clicked, not the run id', async () => {
      const props = renderList({ runs: [held, unheld] });
      const rows = screen.getAllByText('RUN41').map((el) => el.closest('tr')!);
      await userEvent.setup().click(rows[1]);
      expect(props.onSelect).toHaveBeenCalledWith(runRowKey(unheld), expect.any(Object));
    });

    it('highlights only the selected half', () => {
      const { container } = renderWithProviders(
        <RvRunList
          runs={[held, unheld]}
          selectedIds={[runRowKey(unheld)]}
          onSelect={vi.fn()}
          viewMode="Combined"
          onViewModeChange={vi.fn()}
        />,
      );
      expect(container.querySelectorAll('tr[data-selected-bg="true"]')).toHaveLength(1);
    });

    it('hands a courier drop the row it landed on, so the from-courier is that half', () => {
      const onDropCourier = vi.fn();
      renderList({ runs: [held, unheld], onDropCourier });
      const rows = screen.getAllByText('RUN41').map((el) => el.closest('tr')!);
      fireEvent.drop(rows[1], { dataTransfer: makeDT({ 'application/rv-courier-code': 'NEW' }) });
      expect(onDropCourier).toHaveBeenCalledWith(expect.objectContaining({ id: 41, courierId: null }), 'NEW');
    });
  });
});
