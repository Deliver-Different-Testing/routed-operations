import { describe, expect, it, vi } from 'vitest';
import { act, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '@/test/server';
import { renderWithProviders } from '@/test/renderWithProviders';
import { RvAssignCell, narrowByTypedCode } from './RvAssignCell';

// FIX4 (Steve + George 2026-12-17): a click on the Courier cell assigns a
// courier inline, like despatchweb CourierCell, with no dialog. These pin
// the states the operator sees; the wiring to the assign request is in the
// Playwright spec route-viewer-cell-assign.

const COURIERS = [
  { courierId: 31, code: 'DD1', name: 'Dana Driver' },
  { courierId: 12, code: '12', name: 'Twelve' },
  { courierId: 120, code: '120', name: 'One Twenty' },
  { courierId: 5, code: '512', name: 'Has 12 inside' },
];

function mockSearch() {
  server.use(http.get('/api/runviewer/couriers/search', () => HttpResponse.json({ response: COURIERS })));
}

function renderCell(props: Parameters<typeof RvAssignCell>[0], onRowClick = vi.fn()) {
  renderWithProviders(
    // The row click (select / toggle) must not fire for clicks in the cell.
    <div onClick={onRowClick}>
      <RvAssignCell {...props} />
      <button type="button">elsewhere</button>
    </div>,
  );
  return onRowClick;
}

describe('RvAssignCell', () => {
  it('empty and clickable: an Assign chip; the click opens the search, not the row click', async () => {
    const onRowClick = renderCell({ onPick: vi.fn() });
    const chip = screen.getByRole('button', { name: 'Assign courier' });
    expect(chip).toHaveTextContent('Assign');
    await userEvent.setup().click(chip);
    const input = screen.getByRole('textbox', { name: 'Search courier' });
    expect(input).toHaveAttribute('placeholder', 'Search couriers...');
    expect(input).toHaveFocus();
    expect(onRowClick).not.toHaveBeenCalled();
  });

  it('assigned: the name is a re-assign link announced with who holds it now', async () => {
    renderCell({ onPick: vi.fn(), children: 'Kev' });
    const link = screen.getByRole('button', { name: 'Assign courier: Kev' });
    await userEvent.setup().click(link);
    expect(screen.getByRole('textbox', { name: 'Search courier' })).toBeInTheDocument();
  });

  it('no onPick: plain text, or the empty placeholder', () => {
    renderCell({ children: 'Kev' });
    expect(screen.getByText('Kev')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Assign courier/ })).toBeNull();
  });

  it('picking a courier calls onPick with it and closes the search', async () => {
    mockSearch();
    const onPick = vi.fn().mockResolvedValue(undefined);
    const onRowClick = renderCell({ onPick });
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Assign courier' }));
    await user.type(screen.getByRole('textbox', { name: 'Search courier' }), 'dana');
    await user.click(await screen.findByRole('option', { name: 'Dana Driver (DD1)' }));
    expect(onPick).toHaveBeenCalledWith({ courierId: 31, code: 'DD1', name: 'Dana Driver', label: 'Dana Driver (DD1)' });
    await waitFor(() => expect(screen.queryByRole('textbox', { name: 'Search courier' })).toBeNull());
    expect(onRowClick).not.toHaveBeenCalled();
  });

  it('Enter picks the top match', async () => {
    mockSearch();
    const onPick = vi.fn().mockResolvedValue(undefined);
    renderCell({ onPick });
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Assign courier' }));
    await user.type(screen.getByRole('textbox', { name: 'Search courier' }), 'dana');
    await screen.findByRole('option', { name: 'Dana Driver (DD1)' });
    await user.keyboard('{Enter}');
    expect(onPick).toHaveBeenCalledWith(expect.objectContaining({ courierId: 31 }));
  });

  it('a second pick while the first is in flight is ignored', async () => {
    mockSearch();
    let release: () => void = () => {};
    const onPick = vi.fn(() => new Promise<void>((r) => { release = r; }));
    renderCell({ onPick });
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Assign courier' }));
    const input = screen.getByRole('textbox', { name: 'Search courier' });
    await user.type(input, 'dana');
    const option = await screen.findByRole('option', { name: 'Dana Driver (DD1)' });
    // Two clicks in one act: React does not re-render between them, so the
    // disabled input and the hidden dropdown cannot stop the second one.
    // Only the in-flight guard (busyRef) can.
    act(() => {
      option.click();
      option.click();
    });
    expect(input).toBeDisabled();
    expect(onPick).toHaveBeenCalledTimes(1);
    release();
    await waitFor(() => expect(screen.queryByRole('textbox', { name: 'Search courier' })).toBeNull());
  });

  it('Escape cancels without picking and puts focus back on the chip', async () => {
    const onPick = vi.fn();
    const onEscapeOutside = vi.fn();
    renderWithProviders(
      <div onKeyDown={(e) => { if (e.key === 'Escape') onEscapeOutside(); }}>
        <RvAssignCell onPick={onPick} />
      </div>,
    );
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Assign courier' }));
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('textbox', { name: 'Search courier' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Assign courier' })).toHaveFocus();
    // The row and the page also listen for Escape; the cell keeps it.
    expect(onEscapeOutside).not.toHaveBeenCalled();
    expect(onPick).not.toHaveBeenCalled();
  });

  it('a blur outside the cell cancels', async () => {
    renderCell({ onPick: vi.fn() });
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Assign courier' }));
    await user.click(screen.getByRole('button', { name: 'elsewhere' }));
    expect(screen.queryByRole('textbox', { name: 'Search courier' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Assign courier' })).toBeInTheDocument();
  });
});

// Copied from despatchweb CourierCell: a number is a courier code, so "12"
// must not offer courier 512 ahead of 12 and 120.
describe('narrowByTypedCode', () => {
  it('numeric input keeps codes that start with the digits', () => {
    expect(narrowByTypedCode(COURIERS, '12').map((c) => c.code)).toEqual(['12', '120']);
    expect(narrowByTypedCode(COURIERS, '#12').map((c) => c.code)).toEqual(['12', '120']);
  });

  it('text input, or no code match, keeps every result', () => {
    expect(narrowByTypedCode(COURIERS, 'dan')).toHaveLength(4);
    expect(narrowByTypedCode(COURIERS, '99')).toHaveLength(4);
  });
});
