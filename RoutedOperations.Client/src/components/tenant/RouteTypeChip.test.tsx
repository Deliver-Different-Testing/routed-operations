import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { RouteTypeChip } from './RouteTypeChip';

const root = (el: HTMLElement) => el.closest('.mantine-Badge-root') as HTMLElement;
const tone = (el: HTMLElement) => root(el).getAttribute('style') ?? '';

describe('RouteTypeChip', () => {
  it('renders First/Final Mile label for kind=first-final', () => {
    render(<RouteTypeChip kind="first-final" />);
    expect(screen.getByText('First/Final Mile')).toBeInTheDocument();
  });

  it('renders Middle Mile label for kind=middle', () => {
    render(<RouteTypeChip kind="middle" />);
    expect(screen.getByText('Middle Mile')).toBeInTheDocument();
  });

  it('uses the primary colour for first-final', () => {
    render(<RouteTypeChip kind="first-final" />);
    expect(tone(screen.getByText('First/Final Mile'))).toContain('--mantine-color-brand-');
  });

  it('uses the secondary colour for middle', () => {
    render(<RouteTypeChip kind="middle" />);
    expect(tone(screen.getByText('Middle Mile'))).toContain('--mantine-color-reflex-');
  });
});
