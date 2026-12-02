import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { SpeedChip } from './SpeedChip';

const root = (el: HTMLElement) => el.closest('.mantine-Badge-root') as HTMLElement;
const tone = (el: HTMLElement) => root(el).getAttribute('style') ?? '';

describe('SpeedChip', () => {
  it('renders the short name when provided', () => {
    render(<SpeedChip shortName="SD" name="Same Day" groupingName="Same-day" />);
    expect(screen.getByText('SD')).toBeInTheDocument();
  });

  it('falls back to full name when short is empty', () => {
    render(<SpeedChip shortName="" name="Overnight" groupingName="Overnight" />);
    expect(screen.getByText('Overnight')).toBeInTheDocument();
  });

  it('renders dash placeholder when both names empty', () => {
    render(<SpeedChip shortName="" name="" groupingName={null} />);
    expect(screen.getByText('-')).toBeInTheDocument();
  });

  it('applies orange tone for same-day grouping', () => {
    render(<SpeedChip shortName="SD" name="Same Day" groupingName="Same-day" />);
    expect(tone(screen.getByText('SD'))).toContain('--mantine-color-orange-');
  });

  it('uses the primary colour for overnight grouping', () => {
    render(<SpeedChip shortName="ON" name="Overnight" groupingName="Overnight" />);
    expect(tone(screen.getByText('ON'))).toContain('--mantine-color-brand-');
  });

  it('uses the secondary colour for linehaul grouping', () => {
    render(<SpeedChip shortName="LH" name="Linehaul" groupingName="Linehaul" />);
    expect(tone(screen.getByText('LH'))).toContain('--mantine-color-reflex-');
  });

  it('uses grey for unknown grouping', () => {
    render(<SpeedChip shortName="X" name="Xtra" groupingName="Special" />);
    expect(tone(screen.getByText('X'))).toContain('--mantine-color-gray-');
  });

  it('sets a title tooltip with the full service name', () => {
    render(<SpeedChip shortName="SD" name="Same Day" groupingName="Same-day" />);
    expect(root(screen.getByText('SD'))).toHaveAttribute('title', 'Same Day');
  });
});
