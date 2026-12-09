import { describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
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
});
