import { describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { renderWithProviders } from '@/test/renderWithProviders';
import { routeViewerService } from '../../services/routeViewerService';
import { RvOverviewBox } from './RvOverviewBox';

// #1042 follow-up: the box keeps the previous rows on screen while a new
// date / client / speed loads (no empty flash). Those rows belong to the OLD
// key, so the box must say it is still loading; otherwise yesterday's totals
// read as today's.

const row = (regionId: number, region: string, total: number) => ({
  regionId, region, total, sortScan: 0, runScan: 0, pickedUp: 0, toDo: total,
  percent: 0, class: 'red', active: true,
});

describe('RvOverviewBox', () => {
  it('marks the table busy while it still shows the previous date rows', async () => {
    let resolveNext: (rows: unknown[]) => void = () => {};
    const spy = vi.spyOn(routeViewerService, 'getRegionOverview')
      .mockResolvedValueOnce([row(7, 'Wellington', 3)] as never)
      .mockImplementationOnce(() => new Promise((r) => { resolveNext = r as never; }) as never);

    const view = renderWithProviders(<RvOverviewBox runDate="2026-08-19" />);
    const table = () => screen.getByRole('table');
    expect(await screen.findByText('Wellington')).toBeInTheDocument();
    expect(table()).not.toHaveAttribute('aria-busy', 'true');

    view.rerender(<RvOverviewBox runDate="2026-08-20" />);
    await waitFor(() => expect(spy).toHaveBeenCalledTimes(2));
    // Old rows stay, flagged as stale.
    expect(screen.getByText('Wellington')).toBeInTheDocument();
    expect(table()).toHaveAttribute('aria-busy', 'true');

    resolveNext([row(6, 'Palmerston North', 1)]);
    expect(await screen.findByText('Palmerston North')).toBeInTheDocument();
    expect(screen.queryByText('Wellington')).not.toBeInTheDocument();
    expect(table()).not.toHaveAttribute('aria-busy', 'true');
    spy.mockRestore();
  });

  // M4 (card kevin-route-runs-region-filter-2026-12-19): with branch names
  // in the response the box groups depots under branch header rows. The box
  // is the picker, so a pick must not remove the other rows.
  it('groups by branch and reports a branch header pick and a depot pick', async () => {
    const spy = vi.spyOn(routeViewerService, 'getRegionOverview').mockResolvedValue([
      { ...row(7, 'Wellington', 3), branchId: 2, branchName: 'South' },
      { ...row(8, 'Auckland', 4), branchId: 1, branchName: 'North' },
      { ...row(999, 'Unknown', 1), branchId: null, branchName: 'No branch' },
    ] as never);
    const onPick = vi.fn();
    renderWithProviders(
      <RvOverviewBox runDate="2026-08-19" onPick={onPick} branchPickEnabled branchIds={[1]} regionIds={[]} />,
    );
    const north = await screen.findByRole('button', { name: 'North' });
    expect(screen.getByRole('button', { name: 'South' })).toBeInTheDocument();
    // "No branch" is a header but not a Branch filter option: not clickable.
    expect(screen.getByText('No branch')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'No branch' })).toBeNull();
    expect(north).toHaveAttribute('aria-pressed', 'true');

    fireEvent.click(screen.getByRole('button', { name: 'South' }));
    expect(onPick).toHaveBeenLastCalledWith({ kind: 'branch', branchId: 2 });
    fireEvent.click(screen.getByRole('button', { name: 'Unknown' }));
    expect(onPick).toHaveBeenLastCalledWith({ kind: 'region', regionId: 999, branchId: null, grouped: true });
    expect(screen.getByRole('button', { name: 'Wellington' })).toBeInTheDocument();
    spy.mockRestore();
  });
});
