import { describe, expect, it, vi } from 'vitest';
import { screen } from '@testing-library/react';
import { renderWithProviders } from '@/test/renderWithProviders';
import { BranchMultiSelect } from './BranchMultiSelect';

// Why: the Branch control must not appear on a tenant with the switch off or
// with nothing to choose between (card kevin-route-runs-region-filter-2026-12-19,
// M3). A visible control with one option is noise; a hidden switch that still
// shows the control leaks an unfinished feature.

const opts = [{ id: 1, label: 'Auckland' }, { id: 2, label: 'Wellington' }];

describe('BranchMultiSelect', () => {
  it('renders nothing with no options', () => {
    renderWithProviders(<BranchMultiSelect enabled options={[]} selected={[]} onChange={vi.fn()} />);
    expect(screen.queryByRole('button', { name: /branches/i })).toBeNull();
  });

  it('renders nothing with one option', () => {
    renderWithProviders(<BranchMultiSelect enabled options={[opts[0]]} selected={[]} onChange={vi.fn()} />);
    expect(screen.queryByRole('button', { name: /branches/i })).toBeNull();
  });

  it('renders nothing when the switch is off, even with 2 options', () => {
    renderWithProviders(<BranchMultiSelect enabled={false} options={opts} selected={[]} onChange={vi.fn()} />);
    expect(screen.queryByRole('button', { name: /branches/i })).toBeNull();
  });

  it('renders the Branches control with 2 options', () => {
    renderWithProviders(<BranchMultiSelect enabled options={opts} selected={[2]} onChange={vi.fn()} />);
    expect(screen.getByRole('button', { name: /branches/i })).toBeInTheDocument();
  });
});
