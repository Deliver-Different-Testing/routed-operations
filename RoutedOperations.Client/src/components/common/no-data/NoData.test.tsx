import { describe, expect, it, vi } from 'vitest';
import { screen, fireEvent } from '@testing-library/react';
import { renderWithProviders } from '../../../test/renderWithProviders';
import { NoData } from './NoData';

describe('NoData', () => {
  it('renders defaults', () => {
    renderWithProviders(<NoData />);
    expect(screen.getByRole('heading', { name: 'No data' })).toBeInTheDocument();
    expect(screen.getByText('Nothing here yet.')).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('renders custom copy and fires the action', () => {
    const onAction = vi.fn();
    renderWithProviders(<NoData title="No jobs" message="Pick another day." showAction actionText="Reload" onAction={onAction} />);
    expect(screen.getByText('Pick another day.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Reload' }));
    expect(onAction).toHaveBeenCalledOnce();
  });
});
