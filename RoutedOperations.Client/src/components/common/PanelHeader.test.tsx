import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { PanelHeader } from './PanelHeader';

describe('PanelHeader', () => {
  it('renders title, count, badge and action', () => {
    render(<PanelHeader title="Runs" count={3} badge="LIVE" action={<button>Go</button>} />);
    expect(screen.getByText('Runs (3)')).toBeInTheDocument();
    expect(screen.getByText('LIVE')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Go' })).toBeInTheDocument();
    expect(screen.getByTestId('panel-header')).toBeInTheDocument();
  });
});
