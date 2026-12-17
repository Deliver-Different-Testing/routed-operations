import { describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Leg } from '../ChainBuilder';
import { toScheduleLookups } from './scheduleLookups';
import { renderWithProviders } from '../../../test/renderWithProviders';
import { chainFromSchedule } from './chain/buildChain';
import { JobsOnly } from './JobsOnly';

const lookups = toScheduleLookups(
  {
    depots: [{ id: 1, name: 'Auckland Depot' }, { id: 2, name: 'Wellington Depot' }],
    speeds: [{ id: 5, name: 'Overnight' }],
    postcodeGroups: [],
    linehaulRuns: [{ id: 10, runName: 'AKL-WLG truck', mode: 1 }],
  },
  { scheduleName: 'Daily Wellington', clientName: 'Acme' },
);

const depot = (depotId: number): Leg => ({
  type: 'depot', depotId, clientAddress: false, directOrigin: false, originRegionId: null, storageState: null,
});
const linehaul: Leg = {
  type: 'linehaul', linehaulRunId: 10, fromDepotId: 1, toDepotId: 2, dayOffset: 0, transitMinutes: 0, speedId: null,
  amount: null, amountPercentage: null, insertToBulk: null, applyDiscount: null, applyAddOnPercentage: true,
  name: null, active: true, weekDay: null, dropOffLocationId: null, fromClientAddress: null,
};
const model = chainFromSchedule(
  [{ type: 'collection', speedId: null, postcodeGroupId: null, zones: [] }, depot(1), linehaul, depot(2),
    { type: 'delivery', regionId: 1, speedId: 5, postcodeGroupId: null, zones: [] }],
  lookups,
);

describe('JobsOnly accessibility', () => {
  it('opens a job\'s details on keyboard focus, not only on hover, and Escape closes them', async () => {
    const user = userEvent.setup();
    renderWithProviders(<JobsOnly model={model} selectedLegId={null} onSelectLeg={vi.fn()} />);
    const jobs = screen.getAllByRole('button').filter((b) => b.hasAttribute('aria-pressed') && /job|Press to open/.test(b.getAttribute('aria-label') ?? ''));
    expect(jobs.length).toBeGreaterThan(0);

    jobs[0].focus();
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('names every job with its status in words, so colour is never the only signal', () => {
    renderWithProviders(<JobsOnly model={model} selectedLegId={null} onSelectLeg={vi.fn()} />);
    const pressable = screen.getAllByRole('button').filter((b) => b.hasAttribute('aria-pressed'));
    for (const b of pressable.filter((x) => /Press to open/.test(x.getAttribute('aria-label') ?? ''))) {
      expect(b.getAttribute('aria-label')).toMatch(/\.\s\S+.*\.\sPress to open this job\.$/);
    }
  });

  it('presses a job with the keyboard', async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    renderWithProviders(<JobsOnly model={model} selectedLegId={null} onSelectLeg={onSelect} />);
    const job = screen.getAllByRole('button').find((b) => /Press to open this job/.test(b.getAttribute('aria-label') ?? ''))!;
    job.focus();
    await user.keyboard('{Enter}');
    expect(onSelect).toHaveBeenCalledTimes(1);
  });
});
