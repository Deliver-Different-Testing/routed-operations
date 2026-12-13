// M1 (schedules linehaul / zone groups spec 2026-12-09): a visited tab stays
// mounted and was hidden with a 'hidden' CSS class that has had no rule since
// Tailwind went, so every visited tab stayed on screen and they stacked. The
// tab bodies are stubbed: this is about which panel is visible, not what each
// tab renders (covered where each tab lives).

import { describe, it, expect, vi } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders } from '../test/renderWithProviders';
vi.mock('./schedules/SchedulesTab', () => ({ SchedulesTab: () => <div data-testid="schedules-body" /> }));
vi.mock('./schedules/ZonesTab', () => ({ ZonesTab: () => <div data-testid="zones-body" /> }));
vi.mock('./schedules/ZoneGroupsTab', () => ({ ZoneGroupsTab: () => <div data-testid="groups-body" /> }));
import Schedules from './Schedules';

describe('Schedules - tab panels', () => {
  it('shows only the active tab after switching, keeping visited tabs mounted', async () => {
    const user = userEvent.setup();
    renderWithProviders(<Schedules />);

    expect(screen.getByTestId('schedules-body')).toBeVisible();

    await user.click(screen.getByRole('tab', { name: /^Zones$/ }));
    expect(screen.getByTestId('zones-body')).toBeVisible();
    // Still mounted (keep-alive), no longer on screen.
    expect(screen.getByTestId('schedules-body')).not.toBeVisible();

    await user.click(screen.getByRole('tab', { name: /^Schedules$/ }));
    expect(screen.getByTestId('schedules-body')).toBeVisible();
    expect(screen.getByTestId('zones-body')).not.toBeVisible();
  });
});
