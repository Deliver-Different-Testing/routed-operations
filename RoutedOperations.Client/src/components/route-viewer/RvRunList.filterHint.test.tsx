import { describe, expect, it, vi } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders } from '@/test/renderWithProviders';
import { RvRunList } from './RvRunList';
import type { BulkRun } from '../../services/routeViewerService';

// R4 (card kevin-route-runs-region-filter-2026-12-19): when a Region filter
// hides runs on the date, the Run List says how many and offers a one-click
// way back. Without it a route run with no matching depot vanishes silently.

const run = { id: 1, name: 'RUN-A', courierCode: null, isMissing: false, isActive: 1 } as unknown as BulkRun;

function renderList(outsideFilterCount: number, onClearFilters = vi.fn()) {
  renderWithProviders(
    <RvRunList
      runs={[run]}
      selectedIds={[]}
      onSelect={vi.fn()}
      viewMode="Combined"
      onViewModeChange={vi.fn()}
      outsideFilterCount={outsideFilterCount}
      onClearFilters={onClearFilters}
    />,
  );
  return onClearFilters;
}

describe('RvRunList outside-filter hint', () => {
  it('shows the plural hint with a Clear filters button', () => {
    renderList(3);
    const hint = screen.getByRole('status');
    expect(hint).toHaveTextContent('3 runs on this date are outside your filter. Clear filters to see them.');
    expect(screen.getByRole('button', { name: 'Clear filters' })).toBeInTheDocument();
  });

  it('uses the singular for one run', () => {
    renderList(1);
    expect(screen.getByRole('status')).toHaveTextContent('1 run on this date is outside your filter. Clear filters to see it.');
  });

  it('shows nothing when no run is hidden, but keeps the status region mounted', () => {
    renderList(0);
    // Mounted and empty, so a screen reader announces the hint when it appears.
    const status = screen.getByRole('status');
    expect(status).toBeEmptyDOMElement();
    expect(screen.queryByRole('button', { name: 'Clear filters' })).not.toBeInTheDocument();
  });

  it('calls onClearFilters when Clear filters is clicked', async () => {
    const onClear = renderList(2);
    await userEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(onClear).toHaveBeenCalledTimes(1);
  });
});
