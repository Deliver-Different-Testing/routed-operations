// M1 (schedules linehaul / zone groups spec 2026-12-09): a visited tab stays
// mounted and was hidden with a 'hidden' CSS class that has had no rule since
// Tailwind went, so every visited tab stayed on screen and they stacked. The
// tab bodies are stubbed: this is about which panel is visible, not what each
// tab renders (covered where each tab lives).

import { describe, it, expect, vi } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders } from '../test/renderWithProviders';
vi.mock('./ScheduledRoutes', () => ({ default: () => <div data-testid="routes-body" /> }));
vi.mock('./recurring-routes/LinehaulTab', () => ({ LinehaulTab: () => <div data-testid="linehaul-body" /> }));
vi.mock('./recurring-routes/RouteRosterTab', () => ({ RouteRosterTab: () => <div data-testid="roster-body" /> }));
vi.mock('./recurring-routes/LinehaulRosterTab', () => ({ LinehaulRosterTab: () => <div data-testid="lh-roster-body" /> }));
import RecurringRoutes from './RecurringRoutes';

describe('RecurringRoutes - tab panels', () => {
  it('shows only the active tab after switching, keeping visited tabs mounted', async () => {
    const user = userEvent.setup();
    renderWithProviders(<RecurringRoutes />, { initialRoute: '/recurring-routes' });

    expect(screen.getByTestId('routes-body')).toBeVisible();

    await user.click(screen.getByRole('tab', { name: /^Linehaul$/ }));
    expect(screen.getByTestId('linehaul-body')).toBeVisible();
    // Still mounted (keep-alive), no longer on screen.
    expect(screen.getByTestId('routes-body')).not.toBeVisible();

    await user.click(screen.getByRole('tab', { name: /^Routes$/ }));
    expect(screen.getByTestId('routes-body')).toBeVisible();
    expect(screen.getByTestId('linehaul-body')).not.toBeVisible();
  });
});
