import { describe, it, expect } from 'vitest';
import { screen } from '@testing-library/react';
import { renderWithProviders } from '../../test/renderWithProviders';
import { LinehaulTabLink } from './LinehaulTabLink';

describe('LinehaulTabLink (spec A6)', () => {
  it('is a link naming the run, to the Linehaul tab with the run and the one client', () => {
    renderWithProviders(<LinehaulTabLink label="Set on the Linehaul tab" runId={126} runName="Regional Link" clientIds={[169]} />);
    const link = screen.getByRole('link', { name: 'Set on the Linehaul tab (Regional Link)' });
    expect(link.getAttribute('href')).toBe('/schedules-new?tab=linehaul&run=126&client=169');
    // A new browser tab, so whatever is unsaved in the open schedule editor survives.
    expect(link.getAttribute('target')).toBe('_blank');
  });

  it('stays plain text when the leg has no run to open', () => {
    renderWithProviders(<LinehaulTabLink label="Set on the Linehaul tab" runId={null} />);
    expect(screen.queryByRole('link')).toBeNull();
    expect(screen.getByText('Set on the Linehaul tab')).toBeTruthy();
  });
});
