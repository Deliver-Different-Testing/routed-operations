import { describe, expect, it, vi, beforeEach } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { useChainPictureSetting } from './useChainPictureSetting';

const api = vi.hoisted(() => ({ getChainPictureEnabled: vi.fn(), saveChainPictureEnabled: vi.fn() }));
vi.mock('../../../services/chainPicturePreferenceApi', () => api);
const toast = vi.hoisted(() => ({ show: vi.fn() }));
vi.mock('../../../context/ToastContext', () => ({ useToast: () => toast }));

const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>
);

describe('useChainPictureSetting', () => {
  beforeEach(() => vi.resetAllMocks());

  it('is off until the server says otherwise', async () => {
    api.getChainPictureEnabled.mockResolvedValue(false);
    const { result } = renderHook(() => useChainPictureSetting(), { wrapper });
    expect(result.current[0]).toBe(false);
    await waitFor(() => expect(api.getChainPictureEnabled).toHaveBeenCalled());
    expect(result.current[0]).toBe(false);
  });

  it('reads the saved value from the server', async () => {
    api.getChainPictureEnabled.mockResolvedValue(true);
    const { result } = renderHook(() => useChainPictureSetting(), { wrapper });
    await waitFor(() => expect(result.current[0]).toBe(true));
  });

  it('shows the new value straight away and saves it', async () => {
    api.getChainPictureEnabled.mockResolvedValue(false);
    api.saveChainPictureEnabled.mockResolvedValue(undefined);
    const { result } = renderHook(() => useChainPictureSetting(), { wrapper });
    await waitFor(() => expect(api.getChainPictureEnabled).toHaveBeenCalled());
    act(() => result.current[1](true));
    await waitFor(() => expect(result.current[0]).toBe(true));
    expect(api.saveChainPictureEnabled).toHaveBeenCalledWith(true, expect.anything());
  });

  it('goes back to off when the save is refused', async () => {
    api.getChainPictureEnabled.mockResolvedValue(false);
    api.saveChainPictureEnabled.mockRejectedValue(new Error('no staff record'));
    const { result } = renderHook(() => useChainPictureSetting(), { wrapper });
    await waitFor(() => expect(api.getChainPictureEnabled).toHaveBeenCalled());
    act(() => result.current[1](true));
    await waitFor(() => expect(result.current[0]).toBe(false));
    expect(toast.show).toHaveBeenCalledWith('The route picture setting was not saved: no staff record', 'error');
  });
});
