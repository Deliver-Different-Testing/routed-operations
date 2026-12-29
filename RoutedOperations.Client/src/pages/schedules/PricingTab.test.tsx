import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

/**
 * UC #1106 (add a speed to the zone rates grid) and UC #1080 (add and edit
 * dimension bands). Component level: pricingService is mocked, so each test
 * renders the tab, does one thing and checks what is sent or shown.
 */

const svc = {
  zoneRates: vi.fn(),
  speeds: vi.fn(),
  packageRates: vi.fn(),
  upsertZoneRate: vi.fn(),
  upsertPackageRate: vi.fn(),
};
vi.mock('../../services/pricingService', async (orig) => ({
  ...(await orig<typeof import('../../services/pricingService')>()),
  pricingService: {
    bootstrap: async () => ({
      response: {
        groups: [{ id: 103, name: 'JETSC zones', depotId: 20, depotName: 'Christchurch', clientId: null }],
        speeds: [], sheets: [], rateSets: [],
      },
    }),
    zoneRates: (...a: unknown[]) => svc.zoneRates(...a),
    speeds: (...a: unknown[]) => svc.speeds(...a),
    packageRates: (...a: unknown[]) => svc.packageRates(...a),
    upsertZoneRate: (...a: unknown[]) => svc.upsertZoneRate(...a),
    upsertPackageRate: (...a: unknown[]) => svc.upsertPackageRate(...a),
  },
}));
const toast = { show: vi.fn() };
vi.mock('../../context/ToastContext', () => ({ useToast: () => toast }));
vi.mock('../../context/ConfirmContext', () => ({ useConfirm: () => vi.fn() }));
// A client view is reached through this button instead of the real combobox.
vi.mock('../../components/common/ClientPicker', () => ({
  ClientPicker: ({ onChange }: { onChange: (id: number | null, label: string | null) => void }) => (
    <button type="button" onClick={() => onChange(16867, 'WOOP')}>pick WOOP</button>
  ),
}));

import { PricingTab } from './PricingTab';

const grid = (over: Record<string, unknown> = {}) => ({
  response: {
    postcodeGroupId: 103, postcodeGroupName: 'JETSC zones', depotId: 20, depotName: 'Christchurch',
    clientId: null, clientLabel: 'Default', zones: [1, 2],
    speeds: [{ speedId: 160, name: '4HourSchedule' }],
    cells: [{ zone: 1, speedId: 160, rateId: 1, amount: 20, courierPercentage: 60, inherited: false, defaultAmount: null }],
    overriddenCellCount: 0, resolvedByDepot: false,
    anySpeedPrices: [{ zone: 1, rateId: 50, amount: 13.38, clientOwn: false }],
    ...over,
  },
});

const speed = (speedId: number, name: string, over: Record<string, unknown> = {}) => ({
  speedId, name, offeredGlobally: false, offeredForClient: false, clientRowId: null, zoneRated: true, ...over,
});

const band = (over: Record<string, unknown> = {}) => ({
  id: 1, setId: 1, setName: 'Default', clientId: null, name: null,
  fromCubic: 0, toCubic: 0.5, fromWeight: null, toWeight: null, cubicRate: 1, ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  svc.zoneRates.mockResolvedValue(grid());
  svc.speeds.mockResolvedValue({
    response: [
      speed(160, '4HourSchedule', { offeredGlobally: true }),
      speed(170, 'Afternoon'),
      speed(164, 'Morning Delivery', { offeredGlobally: true }),
      speed(1, 'One hour', { zoneRated: false, offeredGlobally: true }),
    ],
  });
  svc.packageRates.mockResolvedValue({ response: { clientId: null, clientLabel: 'Default', usingOwnRows: false, rows: [band()] } });
  svc.upsertZoneRate.mockResolvedValue({ response: {} });
  svc.upsertPackageRate.mockResolvedValue({ response: band() });
});

const picker = () => screen.findByRole('combobox', { name: /add a speed/i });
const optionLabels = (el: HTMLElement) =>
  within(el).getAllByRole('option').map((o) => o.textContent).filter((t) => t !== 'Add a speed...');

describe('Zone rates: add a speed (UC #1106)', () => {
  it('lists zone rated speeds not already a column, offered first, and adds an empty column', async () => {
    render(<PricingTab />);
    await screen.findByTestId('rate-1-160');
    const select = await picker();
    // 160 is already a column, One hour is not zone rated; 164 is offered so it leads.
    expect(optionLabels(select)).toEqual(['Morning Delivery (offered)', 'Afternoon']);

    fireEvent.change(select, { target: { value: '164' } });
    expect(await screen.findByRole('columnheader', { name: 'Morning Delivery' })).toBeInTheDocument();
    expect(screen.getByTestId('rate-2-164')).toHaveValue('');
    // Adding the column saves nothing; the row is written when a price is typed.
    expect(svc.upsertZoneRate).not.toHaveBeenCalled();
  });

  it('a group with no prices can be started, using the group zones', async () => {
    svc.zoneRates.mockResolvedValue(grid({ speeds: [], cells: [], anySpeedPrices: [] }));
    render(<PricingTab />);
    await screen.findByText(/No prices on/);
    fireEvent.change(await picker(), { target: { value: '170' } });
    expect(await screen.findByTestId('rate-1-170')).toBeInTheDocument();
    expect(screen.getByTestId('rate-2-170')).toBeInTheDocument();
  });

  it('shows the any-speed price grey in an added column and never sends it on blur', async () => {
    render(<PricingTab />);
    fireEvent.change(await picker(), { target: { value: '164' } });
    const z1 = await screen.findByTestId('rate-1-164');
    expect(z1).toHaveValue('');
    expect(z1).toHaveAttribute('placeholder', '13.38');
    expect(screen.getByTestId('rate-2-164')).toHaveAttribute('placeholder', '-');
    expect(screen.getByTestId('any-speed-note')).toHaveTextContent(/including the size-specific prices\. Clients with their own price keep it/);

    fireEvent.focus(z1);
    fireEvent.blur(z1);
    expect(svc.upsertZoneRate).not.toHaveBeenCalled();
  });

  it('typing a price on the added column sends a first price for that speed', async () => {
    render(<PricingTab />);
    fireEvent.change(await picker(), { target: { value: '164' } });
    const z1 = await screen.findByTestId('rate-1-164');
    fireEvent.change(z1, { target: { value: '18' } });
    fireEvent.blur(z1);
    await waitFor(() => expect(svc.upsertZoneRate).toHaveBeenCalledWith({
      postcodeGroupId: 103, zone: 1, speedId: 164, clientId: null, amount: 18, courierPercentage: null,
    }));
  });

  it('in a client view the note speaks about that client only', async () => {
    render(<PricingTab />);
    await screen.findByTestId('rate-1-160');
    fireEvent.click(screen.getByRole('button', { name: 'pick WOOP' }));
    await waitFor(() => expect(svc.zoneRates).toHaveBeenLastCalledWith(103, 16867));
    fireEvent.change(await picker(), { target: { value: '164' } });
    const note = await screen.findByTestId('any-speed-note');
    expect(note).toHaveTextContent(/replaces it for this client in this zone group/);
    expect(note).not.toHaveTextContent(/Clients with their own price/);
  });

  it('ignores a speeds answer that arrives after the client changed', async () => {
    let answerDefault: (v: unknown) => void = () => {};
    svc.speeds.mockImplementation((clientId: number | null) => (clientId == null
      ? new Promise((resolve) => { answerDefault = resolve; })
      : Promise.resolve({ response: [speed(170, 'Afternoon', { offeredForClient: true })] })));
    render(<PricingTab />);
    await screen.findByTestId('rate-1-160');
    fireEvent.click(screen.getByRole('button', { name: 'pick WOOP' }));
    expect(optionLabels(await picker())).toEqual(['Afternoon (offered)']);
    await act(async () => { answerDefault({ response: [speed(164, 'Morning Delivery')] }); });
    expect(optionLabels(await picker())).toEqual(['Afternoon (offered)']);
  });

  it('drops added columns when the client changes', async () => {
    render(<PricingTab />);
    fireEvent.change(await picker(), { target: { value: '164' } });
    await screen.findByTestId('rate-1-164');
    fireEvent.click(screen.getByRole('button', { name: 'pick WOOP' }));
    await waitFor(() => expect(svc.zoneRates).toHaveBeenLastCalledWith(103, 16867));
    await screen.findByTestId('rate-1-160');
    expect(screen.queryByTestId('rate-1-164')).not.toBeInTheDocument();
  });
});

describe('Dimensions: add and edit bands (UC #1080)', () => {
  const openDimensions = async () => {
    render(<PricingTab />);
    fireEvent.click(await screen.findByTestId('pricing-view-dimensions'));
    await screen.findByTestId('dimensions-rule');
  };
  const fill = (testId: string, value: string) =>
    fireEvent.change(screen.getByTestId(testId), { target: { value } });

  it('adds a band and sends the values with no id', async () => {
    await openDimensions();
    fireEvent.click(screen.getByRole('button', { name: 'Add band' }));
    fill('band-name', 'Small');
    fill('band-from-cubic', '0.5');
    fill('band-to-cubic', '1');
    fill('band-from-weight', '0');
    fill('band-to-weight', '25');
    fill('band-rate', '1.25');
    fireEvent.click(screen.getByTestId('band-save'));
    await waitFor(() => expect(svc.upsertPackageRate).toHaveBeenCalledWith({
      id: null, clientId: null, setId: null, name: 'Small',
      fromCubic: 0.5, toCubic: 1, fromWeight: 0, toWeight: 25, cubicRate: 1.25,
    }));
  });

  it('edits a band it owns, keeping its id and set', async () => {
    await openDimensions();
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    expect(screen.getByTestId('band-to-cubic')).toHaveValue('0.5');
    fill('band-rate', '1.1');
    fireEvent.click(screen.getByTestId('band-save'));
    await waitFor(() => expect(svc.upsertPackageRate).toHaveBeenCalledWith(expect.objectContaining({
      id: 1, clientId: null, setId: 1, fromCubic: 0, toCubic: 0.5, cubicRate: 1.1,
    })));
  });

  it('offers no Edit on default bands in a client view, but Add creates the client band', async () => {
    svc.packageRates.mockResolvedValue({ response: { clientId: 16867, clientLabel: 'WOOP', usingOwnRows: false, rows: [band()] } });
    await openDimensions();
    fireEvent.click(screen.getByRole('button', { name: 'pick WOOP' }));
    await waitFor(() => expect(svc.packageRates).toHaveBeenLastCalledWith(16867));
    await screen.findByText('Default');
    expect(screen.queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Add band' }));
    fill('band-from-cubic', '0');
    fill('band-to-cubic', '0.5');
    fill('band-rate', '0.9');
    fireEvent.click(screen.getByTestId('band-save'));
    await waitFor(() => expect(svc.upsertPackageRate).toHaveBeenCalledWith(expect.objectContaining({
      id: null, clientId: 16867, setId: null, fromWeight: null, toWeight: null,
    })));
  });

  it('refuses half a weight range before anything is sent', async () => {
    await openDimensions();
    fireEvent.click(screen.getByRole('button', { name: 'Add band' }));
    fill('band-from-cubic', '0');
    fill('band-to-cubic', '1');
    fill('band-from-weight', '5');
    fill('band-rate', '1');
    fireEvent.click(screen.getByTestId('band-save'));
    expect(await screen.findByTestId('band-error')).toHaveTextContent(/both weight from and weight to/);
    expect(svc.upsertPackageRate).not.toHaveBeenCalled();
  });

  it.each(['0x10', '1e2'])('refuses %s as a cubic value', async (text) => {
    await openDimensions();
    fireEvent.click(screen.getByRole('button', { name: 'Add band' }));
    fill('band-from-cubic', '0');
    fill('band-to-cubic', text);
    fill('band-rate', '1');
    fireEvent.click(screen.getByTestId('band-save'));
    expect(await screen.findByTestId('band-error')).toHaveTextContent('Cubic to is not a number.');
    expect(svc.upsertPackageRate).not.toHaveBeenCalled();
  });

  it('a band cannot be deleted while the form is open', async () => {
    await openDimensions();
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    expect(screen.getByRole('button', { name: 'Delete' })).toBeDisabled();
  });

  it('shows the server refusal', async () => {
    svc.upsertPackageRate.mockRejectedValue(new Error('This band overlaps the band from 0 to 0.5 cubic.'));
    await openDimensions();
    fireEvent.click(screen.getByRole('button', { name: 'Add band' }));
    fill('band-from-cubic', '0.25');
    fill('band-to-cubic', '1');
    fill('band-rate', '1');
    fireEvent.click(screen.getByTestId('band-save'));
    expect(await screen.findByTestId('band-error')).toHaveTextContent(/overlaps the band from 0 to 0.5/);
  });

  it('states the real rule: own band first, default bands for what it does not cover', async () => {
    svc.packageRates.mockResolvedValue({ response: { clientId: 16867, clientLabel: 'WOOP', usingOwnRows: true, rows: [band({ clientId: 16867, setId: null })] } });
    await openDimensions();
    fireEvent.click(screen.getByRole('button', { name: 'pick WOOP' }));
    await waitFor(() => expect(screen.getByTestId('dimensions-rule')).toHaveTextContent(/any other item uses the default bands/));
    expect(screen.getByTestId('dimensions-rule')).not.toHaveTextContent(/no merge|do not apply/);
    expect(screen.getByRole('button', { name: 'Edit' })).toBeInTheDocument();
  });
});
