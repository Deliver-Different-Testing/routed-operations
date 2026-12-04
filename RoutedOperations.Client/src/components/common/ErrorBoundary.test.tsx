import { render, screen } from '@testing-library/react';
import { MantineProvider } from '@mantine/core';
import { describe, expect, it, vi } from 'vitest';
import { ErrorBoundary } from './ErrorBoundary';

function Boom({ explode }: { explode: boolean }) {
  if (explode) throw new Error('boom');
  return <p>fine</p>;
}

const wrap = (ui: React.ReactNode) => <MantineProvider>{ui}</MantineProvider>;

describe('ErrorBoundary', () => {
  it('shows a recovery panel instead of a blank page', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    render(wrap(<ErrorBoundary area="Polygon Builder"><Boom explode /></ErrorBoundary>));
    expect(screen.getByRole('alert')).toHaveTextContent('Polygon Builder hit a problem');
    expect(screen.getByRole('button', { name: 'Reload page' })).toBeInTheDocument();
  });

  it('clears the error when resetKey changes', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { rerender } = render(wrap(<ErrorBoundary resetKey="/a"><Boom explode /></ErrorBoundary>));
    expect(screen.getByRole('alert')).toBeInTheDocument();
    rerender(wrap(<ErrorBoundary resetKey="/b"><Boom explode={false} /></ErrorBoundary>));
    expect(screen.getByText('fine')).toBeInTheDocument();
  });
});
