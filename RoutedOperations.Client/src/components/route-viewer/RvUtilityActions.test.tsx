import { describe, expect, it, vi, beforeEach } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders } from '@/test/renderWithProviders';
import { RvUtilityActions } from './RvUtilityActions';

function renderActions(overrides: Partial<Parameters<typeof RvUtilityActions>[0]> = {}) {
  const defaults = {
    onPrint: vi.fn(),
    onTopUp: vi.fn(),
    runDate: '2026-08-14',
    layoutSlot: <button type="button">Layout: Default</button>,
  };
  const props = { ...defaults, ...overrides };
  renderWithProviders(<RvUtilityActions {...props} />);
  return props;
}

describe('RvUtilityActions', () => {
  beforeEach(() => {
    window.localStorage.clear();
    // window persists across tests in a file, so pin the role explicitly
    // or the NP cases below leak into everything after them.
    (window as any).__APP_USER__ = {
      ...(window as any).__APP_USER__,
      isNetworkPartner: false,
    };
  });

  it('renders Print, Top Up and the layout slot', () => {
    renderActions();
    expect(screen.getByRole('button', { name: /Print/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Top Up' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Layout/ })).toBeInTheDocument();
  });

  it('opens print menu on Print click + fires onPrint on option', async () => {
    const props = renderActions();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: /Print/ }));
    const option = await screen.findByRole('button', { name: 'Run Allocation' });
    await user.click(option);
    expect(props.onPrint).toHaveBeenCalledWith('runAllocation');
  });

  it('opens Labels sort picker modal on Print > Labels click', async () => {
    const props = renderActions();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: /Print/ }));
    await user.click(await screen.findByRole('button', { name: 'Labels' }));
    // Modal opened, radio picker visible
    expect(screen.getByLabelText('Run Name')).toBeInTheDocument();
    expect(screen.getByLabelText('Product')).toBeInTheDocument();
    expect(screen.getByLabelText('Client')).toBeInTheDocument();
    // onPrint not yet fired - waits for Print button in modal
    expect(props.onPrint).not.toHaveBeenCalled();
  });

  it('fires onPrint("labels", { sortMode }) when Print inside Labels modal is clicked', async () => {
    const props = renderActions();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: /Print/ }));
    await user.click(await screen.findByRole('button', { name: 'Labels' }));
    await user.click(screen.getByLabelText('Product'));
    await user.click(screen.getByRole('button', { name: 'Print' }));
    expect(props.onPrint).toHaveBeenCalledWith('labels', { sortMode: 2 });
  });

  it('opens Woop date picker modal on Print > Woop Report click', async () => {
    const props = renderActions();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: /Print/ }));
    await user.click(await screen.findByRole('button', { name: 'Woop Report' }));
    // Modal opened, both date inputs seeded to runDate default
    const from = screen.getByLabelText(/From date/) as HTMLInputElement;
    const to = screen.getByLabelText(/To date/) as HTMLInputElement;
    expect(from.value).toBe('2026-08-14');
    expect(to.value).toBe('2026-08-14');
    expect(props.onPrint).not.toHaveBeenCalled();
  });

  it('fires onPrint("woop", { fromDate, toDate }) when Download inside Woop modal is clicked', async () => {
    const props = renderActions();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: /Print/ }));
    await user.click(await screen.findByRole('button', { name: 'Woop Report' }));
    await user.click(screen.getByRole('button', { name: 'Download' }));
    expect(props.onPrint).toHaveBeenCalledWith('woop', { fromDate: '2026-08-14', toDate: '2026-08-14' });
  });

  it('fires onTopUp on Top Up click', async () => {
    const props = renderActions();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Top Up' }));
    expect(props.onTopUp).toHaveBeenCalled();
  });

  // ── Network partner ──────────────────────────────────────────────
  // Every Print entry is refused server-side for a partner: the four CSVs
  // and the Woop XLSX short-circuit in RouteViewerReportService, and
  // Labels runs the bulk flow which throws NpLabelScopeException. Top Up
  // is a second entry point to the TopUpDialog that RvJobContextMenu
  // already hides from partners. See NP-PAY-PART4-TODO.md T9 / M18.

  it('hides Print and Top Up for a network partner, keeps Layout', () => {
    (window as any).__APP_USER__ = {
      ...(window as any).__APP_USER__, isNetworkPartner: true,
    };
    renderActions();
    expect(screen.queryByRole('button', { name: /Print/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Top Up' })).toBeNull();
    // The layout menu is a personal panel arrangement, no tenant data.
    expect(screen.getByRole('button', { name: /Layout/ })).toBeInTheDocument();
  });

  it('closes print menu on backdrop click', async () => {
    renderActions();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: /Print/ }));
    expect(await screen.findByText('Run Allocation')).toBeInTheDocument();
    // Click backdrop (the full-screen click-away layer)
    await user.click(screen.getAllByTestId('menu-backdrop')[0]);
    expect(screen.queryByText('Run Allocation')).toBeNull();
  });
});
