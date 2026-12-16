import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { CourierCombobox } from './CourierCombobox';
import type { Courier } from '@/types';

const couriers: Courier[] = [
  { courierId: 1, code: 'ALI', firstName: 'Alice', displayName: 'Alice Adams', fleet: 'N' },
  { courierId: 2, code: 'BOB', firstName: 'Bob', displayName: 'Bob Brown', fleet: 'N' },
  { courierId: 3, code: 'CAR', firstName: 'Cara', displayName: 'Cara Chan', fleet: 'S' },
];

const getInput = () => screen.getByRole('combobox', { name: 'Courier' }) as HTMLInputElement;

describe('CourierCombobox', () => {
  it('renders the selected courier display name in the input', () => {
    render(<CourierCombobox value={2} couriers={couriers} onChange={vi.fn()} />);
    expect(getInput().value).toBe('Bob Brown');
  });

  it('shows an Assign courier placeholder when nothing is selected', () => {
    render(<CourierCombobox value={null} couriers={couriers} onChange={vi.fn()} />);
    expect(getInput().value).toBe('');
    expect(getInput().placeholder).toBe('Assign courier...');
  });

  it('shows the fallback label when the assigned courier is not in the list', () => {
    render(<CourierCombobox value={99} couriers={couriers} onChange={vi.fn()} fallbackLabel="Inactive Ian" />);
    expect(getInput().value).toBe('Inactive Ian');
  });

  it('opens the listbox on click with an unassign row', async () => {
    render(<CourierCombobox value={null} couriers={couriers} onChange={vi.fn()} />);
    await userEvent.click(getInput());
    expect(await screen.findByRole('listbox')).toBeInTheDocument();
    expect(screen.getByText('- unassign')).toBeInTheDocument();
  });

  it('filters the option list by code, name or first name', async () => {
    render(<CourierCombobox value={null} couriers={couriers} onChange={vi.fn()} />);
    await userEvent.click(getInput());
    await userEvent.type(getInput(), 'ali');
    expect(await screen.findByRole('option', { name: 'Alice Adams' })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: 'Bob Brown' })).not.toBeInTheDocument();
  });

  it('shows a no-matches note when the filter has no results', async () => {
    render(<CourierCombobox value={null} couriers={couriers} onChange={vi.fn()} />);
    await userEvent.click(getInput());
    await userEvent.type(getInput(), 'zzz');
    expect(await screen.findByText('No matching couriers.')).toBeInTheDocument();
  });

  it('commits null when the unassign row is picked', async () => {
    const onChange = vi.fn();
    render(<CourierCombobox value={2} couriers={couriers} onChange={onChange} />);
    await userEvent.click(getInput());
    await userEvent.click(await screen.findByRole('option', { name: '- unassign' }));
    expect(onChange).toHaveBeenCalledWith(null);
  });

  it('commits the courier id when a courier row is picked', async () => {
    const onChange = vi.fn();
    render(<CourierCombobox value={null} couriers={couriers} onChange={onChange} />);
    await userEvent.click(getInput());
    await userEvent.click(await screen.findByRole('option', { name: 'Cara Chan' }));
    expect(onChange).toHaveBeenCalledWith(3);
  });

  it('respects the disabled prop', () => {
    render(<CourierCombobox value={null} couriers={couriers} onChange={vi.fn()} disabled />);
    expect(getInput()).toBeDisabled();
  });
});
