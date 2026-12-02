import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { TargetTypeChip } from './TargetTypeChip';

const root = (el: HTMLElement) => el.closest('.mantine-Badge-root') as HTMLElement;
const tone = (el: HTMLElement) => root(el).getAttribute('style') ?? '';

describe('TargetTypeChip', () => {
  it('renders Courier label in the primary colour', () => {
    render(<TargetTypeChip type="Courier" />);
    const el = screen.getByText('Courier');
    expect(el).toBeInTheDocument();
    expect(tone(el)).toContain('--mantine-color-brand-');
  });

  it('renders Agent label in grape', () => {
    render(<TargetTypeChip type="Agent" />);
    const el = screen.getByText('Agent');
    expect(el).toBeInTheDocument();
    expect(tone(el)).toContain('--mantine-color-grape-');
  });

  it('renders NP label in orange for NetworkPartner', () => {
    render(<TargetTypeChip type="NetworkPartner" />);
    const el = screen.getByText('NP');
    expect(el).toBeInTheDocument();
    expect(tone(el)).toContain('--mantine-color-orange-');
  });
});
