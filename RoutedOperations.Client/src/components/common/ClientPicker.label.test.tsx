// REVIEW3 C-4: the picker sits on three tabs; each caller can name it.
import { describe, it, expect } from 'vitest';
import { screen } from '@testing-library/react';
import { renderWithProviders } from '../../test/renderWithProviders';
import { ClientPicker } from './ClientPicker';

describe('ClientPicker accessible name', () => {
  it('is "Client" unless the caller names it', () => {
    renderWithProviders(<ClientPicker value={null} onChange={() => {}} defaultLabel="Default" />);
    expect(screen.getByRole('combobox', { name: 'Client' })).toBeInTheDocument();
  });

  it('uses the label the caller gives', () => {
    renderWithProviders(<ClientPicker value={null} onChange={() => {}} defaultLabel="All clients" label="Depot access client" />);
    expect(screen.getByRole('combobox', { name: 'Depot access client' })).toBeInTheDocument();
  });
});
