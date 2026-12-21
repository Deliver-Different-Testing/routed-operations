import { describe, expect, it } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { http, HttpResponse, delay } from 'msw';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { server } from '../test/server';
import { AuthProvider } from '../context/AuthContext';
import { useBranchFilterOptions } from './useBranchFilterOptions';

// Delta review (F7): Route Viewer runs and the Linehaul list wait for `isSettled`
// (RunViewer.tsx branchReady, Linehaul.tsx lh-runs enabled). If a failed or switched-off
// branches call ever left isSettled false, the run list would stay empty for good.
// Uses the production default retry: 1 (index.tsx) to prove the hook's own retry: false wins.
function wrapper() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: 1 } } });
  return ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>
      <AuthProvider>{children}</AuthProvider>
    </QueryClientProvider>
  );
}

const cases: [string, () => Response | Promise<Response>][] = [
  ['500', () => HttpResponse.json({}, { status: 500 })],
  ['503 (e2e catch-all)', () => HttpResponse.json({}, { status: 503 })],
  ['403 (feature switch off)', () => HttpResponse.json({}, { status: 403 })],
  ['network error', () => HttpResponse.error()],
  ['switch off', () => HttpResponse.json({ enabled: false, response: [] })],
  ['200 with no enabled field (fixture catch-all)', () => HttpResponse.json({ response: [] })],
];

describe('useBranchFilterOptions settles on every outcome (F7 gate)', () => {
  for (const [name, reply] of cases) {
    it(`settles with the control hidden and nothing sent: ${name}`, async () => {
      server.use(http.get('/api/runviewer/filters/branches', reply));
      const { result } = renderHook(() => useBranchFilterOptions(true), { wrapper: wrapper() });
      expect(result.current.isSettled).toBe(false);
      await waitFor(() => expect(result.current.isSettled).toBe(true), { timeout: 3000 });
      expect(result.current.visible).toBe(false);
      expect(result.current.effective([1, 2])).toEqual([]);
    });
  }

  it('a slow answer keeps the gate shut until it lands, then opens', async () => {
    server.use(http.get('/api/runviewer/filters/branches', async () => {
      await delay(300);
      return HttpResponse.json({ enabled: true, response: [{ id: 1, label: 'A' }, { id: 2, label: 'B' }] });
    }));
    const { result } = renderHook(() => useBranchFilterOptions(true), { wrapper: wrapper() });
    await new Promise((r) => setTimeout(r, 100));
    expect(result.current.isSettled).toBe(false);
    await waitFor(() => expect(result.current.isSettled).toBe(true), { timeout: 3000 });
    expect(result.current.visible).toBe(true);
    expect(result.current.effective([1, 2])).toEqual([1, 2]);   // D1: every branch ticked is still sent; the server decides "all"
    expect(result.current.effective([2])).toEqual([2]);
  });
});
