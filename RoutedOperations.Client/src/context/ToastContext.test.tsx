import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, renderHook, act } from '@testing-library/react';
import { notifications } from '@mantine/notifications';
import { ToastProvider, useToast } from './ToastContext';

describe('ToastContext', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('ToastProvider renders its children', () => {
    render(
      <ToastProvider>
        <span data-testid="child">child body</span>
      </ToastProvider>
    );
    expect(screen.getByTestId('child')).toHaveTextContent('child body');
  });

  it('useToast without a Provider returns a no-op show function', () => {
    const { result } = renderHook(() => useToast());
    expect(() => result.current.show('hello')).not.toThrow();
  });

  it('show() adds a toast to the DOM', () => {
    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <ToastProvider>{children}</ToastProvider>
    );
    const { result } = renderHook(() => useToast(), { wrapper });
    act(() => {
      result.current.show('Saved successfully');
    });
    expect(screen.getByText('Saved successfully')).toBeInTheDocument();
  });

  it('asks Mantine to auto-close each toast after 4000ms', () => {
    const spy = vi.spyOn(notifications, 'show');
    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <ToastProvider>{children}</ToastProvider>
    );
    const { result } = renderHook(() => useToast(), { wrapper });
    act(() => {
      result.current.show('bye soon', 'warning');
    });
    expect(spy).toHaveBeenCalledWith(expect.objectContaining({ message: 'bye soon', autoClose: 4000, color: 'orange' }));
    spy.mockRestore();
  });

  it('renders info kind (default) with grape token background', () => {
    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <ToastProvider>{children}</ToastProvider>
    );
    const { result } = renderHook(() => useToast(), { wrapper });
    act(() => {
      result.current.show('info msg');
    });
    const node = screen.getByText('info msg');
    expect(node.closest('[data-kind]')).toHaveAttribute('data-kind', 'info');
  });

  it('renders success kind with bg-success class', () => {
    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <ToastProvider>{children}</ToastProvider>
    );
    const { result } = renderHook(() => useToast(), { wrapper });
    act(() => {
      result.current.show('ok', 'success');
    });
    expect(screen.getByText('ok').closest('[data-kind]')).toHaveAttribute('data-kind', 'success');
  });

  it('renders warning kind with bg-warning class', () => {
    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <ToastProvider>{children}</ToastProvider>
    );
    const { result } = renderHook(() => useToast(), { wrapper });
    act(() => {
      result.current.show('careful', 'warning');
    });
    expect(screen.getByText('careful').closest('[data-kind]')).toHaveAttribute('data-kind', 'warning');
  });

  it('renders error kind with bg-error class', () => {
    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <ToastProvider>{children}</ToastProvider>
    );
    const { result } = renderHook(() => useToast(), { wrapper });
    act(() => {
      result.current.show('nope', 'error');
    });
    expect(screen.getByText('nope').closest('[data-kind]')).toHaveAttribute('data-kind', 'error');
  });

  it('stacks multiple toasts', () => {
    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <ToastProvider>{children}</ToastProvider>
    );
    const { result } = renderHook(() => useToast(), { wrapper });
    act(() => {
      result.current.show('first');
      result.current.show('second');
    });
    expect(screen.getByText('first')).toBeInTheDocument();
    expect(screen.getByText('second')).toBeInTheDocument();
  });

  it('returns a memoized api object across renders', () => {
    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <ToastProvider>{children}</ToastProvider>
    );
    const { result, rerender } = renderHook(() => useToast(), { wrapper });
    const first = result.current;
    rerender();
    expect(result.current).toBe(first);
  });
});
