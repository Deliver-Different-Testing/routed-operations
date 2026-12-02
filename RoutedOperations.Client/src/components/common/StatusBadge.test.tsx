import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { StatusBadge } from './StatusBadge';

const root = (el: HTMLElement) => el.closest('.mantine-Badge-root') as HTMLElement;
const tone = (el: HTMLElement) => root(el).getAttribute('style') ?? '';

describe('StatusBadge', () => {
  it('renders the label text', () => {
    render(<StatusBadge label="Live" />);
    expect(screen.getByText('Live')).toBeInTheDocument();
  });

  it('applies default kind classes when kind is omitted', () => {
    render(<StatusBadge label="X" />);
    const el = screen.getByText('X');
    expect(tone(el)).toContain('--mantine-color-gray-');
  });

  it('applies success kind classes', () => {
    render(<StatusBadge label="OK" kind="success" />);
    const el = screen.getByText('OK');
    expect(tone(el)).toContain('--mantine-color-green-');
  });

  it('applies warning kind classes', () => {
    render(<StatusBadge label="Warn" kind="warning" />);
    const el = screen.getByText('Warn');
    expect(tone(el)).toContain('--mantine-color-orange-');
  });

  it('applies error kind classes', () => {
    render(<StatusBadge label="Err" kind="error" />);
    const el = screen.getByText('Err');
    expect(tone(el)).toContain('--mantine-color-red-');
  });

  it('applies info kind classes', () => {
    render(<StatusBadge label="Info" kind="info" />);
    const el = screen.getByText('Info');
    expect(tone(el)).toContain('--mantine-color-brand-');
  });
});
