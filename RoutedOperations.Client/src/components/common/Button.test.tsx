import { describe, expect, it, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { Button } from './Button';

describe('Button', () => {
  it('renders children as button text', () => {
    render(<Button>Save</Button>);
    expect(screen.getByRole('button', { name: 'Save' })).toBeInTheDocument();
  });

  it('defaults type to button (never form submit)', () => {
    render(<Button>Cancel</Button>);
    expect(screen.getByRole('button')).toHaveAttribute('type', 'button');
  });

  it('honours an explicit type prop', () => {
    render(<Button type="submit">Submit</Button>);
    expect(screen.getByRole('button')).toHaveAttribute('type', 'submit');
  });

  it('uses the filled primary look for variant=primary', () => {
    render(<Button variant="primary">Save</Button>);
    const btn = screen.getByRole('button');
    expect(btn).toHaveAttribute('data-variant', 'filled');
    expect(btn.getAttribute('style')).toContain('--mantine-color-brand-');
  });

  it('applies the size', () => {
    render(<Button size="sm">S</Button>);
    expect(screen.getByRole('button')).toHaveAttribute('data-size', 'xs');
  });

  it('switches to the tinted look when active is true', () => {
    render(<Button variant="neutral" active>Auto Zoom</Button>);
    expect(screen.getByRole('button')).toHaveAttribute('data-variant', 'light');
  });

  it('uses a red outline for variant=danger', () => {
    render(<Button variant="danger">Delete</Button>);
    expect(screen.getByRole('button')).toHaveAttribute('data-variant', 'outline');
    expect(screen.getByRole('button').getAttribute('style')).toContain('--mantine-color-red-');
  });

  it('fires onClick when clicked', () => {
    const onClick = vi.fn();
    render(<Button onClick={onClick}>Go</Button>);
    fireEvent.click(screen.getByRole('button'));
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it('renders disabled and blocks click when disabled', () => {
    const onClick = vi.fn();
    render(<Button onClick={onClick} disabled>Off</Button>);
    const btn = screen.getByRole('button');
    expect(btn).toBeDisabled();
    fireEvent.click(btn);
    expect(onClick).not.toHaveBeenCalled();
  });

  it('keeps a custom className alongside the variant look', () => {
    render(<Button variant="primary" className="w-full">Full</Button>);
    const btn = screen.getByRole('button');
    expect(btn.className).toContain('w-full');
    expect(btn).toHaveAttribute('data-variant', 'filled');
  });
});
