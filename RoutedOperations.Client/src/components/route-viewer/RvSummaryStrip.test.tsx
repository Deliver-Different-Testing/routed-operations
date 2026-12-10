import { describe, expect, it, vi } from 'vitest';
import { screen } from '@testing-library/react';
import { renderWithProviders } from '@/test/renderWithProviders';
import { routeViewerService, type BulkRun } from '../../services/routeViewerService';
import { RvSummaryStrip } from './RvSummaryStrip';

// M8: a rostered partner run carries no courier (AssignAgent clears it), so
// "Runs with nobody assigned" must use the home page rule
// (lib/todaySummary isUnassignedWork), not "no courier code". Otherwise every
// partner day, and every finished run, reads as work nobody has.

const run = (over: Partial<BulkRun>): BulkRun => ({
  courierId: null, courierCode: null, agentName: null, isNpAgent: false, incompleteJobs: 1,
  ...over,
} as BulkRun);

const nobodyTile = () => screen.getByText('Runs with nobody assigned').previousElementSibling;

describe('RvSummaryStrip', () => {
  it('counts only open runs with no driver and no partner as nobody assigned', async () => {
    vi.spyOn(routeViewerService, 'getRegionOverview').mockResolvedValue([] as never);
    renderWithProviders(
      <RvSummaryStrip
        runDate="2026-12-09"
        runs={[
          run({ id: 1 }),                                          // nobody: counts
          run({ id: 2, isNpAgent: true }),                          // network partner by flag
          run({ id: 3, agentName: 'CRC Default Agent' }),           // agent by name
          run({ id: 4, courierId: 5, courierCode: 'C5' }),          // driver
          run({ id: 5, incompleteJobs: 0 }),                        // nothing left to do
        ]}
      />,
    );
    expect(nobodyTile()).toHaveTextContent('1');
  });

  // The home page tile (summariseToday) counts distinct runs over the
  // non-exception rows. The strip must give the same number, or the two
  // screens disagree about the same day (delta RO N2).
  it('counts a run split over two rows once and leaves out exception rows, like the home page', async () => {
    vi.spyOn(routeViewerService, 'getRegionOverview').mockResolvedValue([] as never);
    renderWithProviders(
      <RvSummaryStrip
        runDate="2026-12-09"
        runs={[
          run({ id: 7 }),                   // run 7, first row
          run({ id: 7 }),                   // run 7, second row: same run
          run({ id: 8, isMissing: true }),  // exception (missing), not work
          run({ id: 9, status: 'V' }),      // exception (void), not work
        ]}
      />,
    );
    expect(nobodyTile()).toHaveTextContent('1');
  });
});
