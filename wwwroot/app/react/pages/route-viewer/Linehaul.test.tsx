// Linehaul page: master job row, auto-select on expand, detail panes for
// jobs with no tblBulkJob row, and which tucJob ids "Assign Courier"
// sends. Regression for P7206CRT (2026-12-01): every run toasted
// "No assignable jobs on this run." and the master job was not listed.
import { describe, expect, it, beforeEach } from 'vitest';
import { screen, waitFor, fireEvent } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { server } from '@/test/server';
import { renderWithProviders } from '@/test/renderWithProviders';
import Linehaul, { pickToPaneState, resolveLinehaulAssignIds } from './Linehaul';

const RUN = {
  id: 7, name: 'Reno to Sacramento', masterJobNumber: 'P7215CRT',
  fromDepot: 'Reno', toDepot: 'MCI Sac', toDepotId: 3, jobs: 1,
  scannedItems: 0, expectedItems: 0, pallet: null, percent: 0, class: null,
  courierId: null, courierName: null, courierCode: null,
  agentId: null, agentName: null, isNpAgent: false,
};
const MASTER = {
  jobId: 9001, bulkJobId: 0, jobNumber: 'P7206CRT', clientCode: 'CRT',
  toAddress: '1 Depot Rd', qty: 2, jobStatus: 'A',
};
const LEG = {
  jobId: 8001, bulkJobId: 0, jobNumber: 'P7206LH1', clientCode: 'CRT',
  toAddress: 'MCI Sac', pallet: null, items: 1, pickedUp: null, scanHistory: '[]',
};

describe('pickToPaneState', () => {
  it('fetches real bulk rows by bulkJobId', () => {
    expect(pickToPaneState({ jobId: 1, bulkJobId: 55, jobNumber: 'A', job: null }))
      .toEqual({ focusedJobId: 55, override: null });
  });

  it('renders jobs with no bulk row from the snapshot', () => {
    const out = pickToPaneState({ jobId: 9001, bulkJobId: 0, jobNumber: 'P7206CRT', job: MASTER as any });
    expect(out.focusedJobId).toBeNull();
    expect(out.override?.jobId).toBe(9001);
    expect(out.override?.job).toBe(MASTER);
  });
});

describe('resolveLinehaulAssignIds', () => {
  it('run: master first, then stamped and listed legs, de-duplicated', async () => {
    server.use(http.get('/api/runviewer/runs/linehaul/7/assignable-jobs', () =>
      HttpResponse.json({ response: [9001, 8001] })));
    const ids = await resolveLinehaulAssignIds(
      { kind: 'run', runId: 7, runName: 'R', toDepotId: 3 }, '2026-11-30', 'R',
      async () => [{ jobId: 8001 }, { jobId: 8002 }, { jobId: 0 }],
    );
    expect(ids).toEqual([9001, 8001, 8002]);
  });

  it('job: sends just that job, without fetching', async () => {
    const ids = await resolveLinehaulAssignIds(
      { kind: 'job', runId: 7, bulkJobId: 0, jobId: 8002, jobNumber: 'LH2' }, '2026-11-30', null,
      async () => { throw new Error('should not load'); },
    );
    expect(ids).toEqual([8002]);
  });
});

describe('Linehaul page', () => {
  let scanQuery: URLSearchParams | null;

  beforeEach(() => {
    scanQuery = null;
    (window as any).__APP_USER__ = {
      ...(window as any).__APP_USER__,
      isUsTenant: true,
      timeZone: 'America/Los_Angeles',
    };
    // Catch-all first; the specific handlers below take precedence.
    server.use(http.get('/api/*', () => HttpResponse.json({ response: [] })));
    server.use(
      http.get('/api/runviewer/runs/linehaul', () => HttpResponse.json({ response: [RUN] })),
      http.get('/api/runviewer/runs/linehaul/7/master-jobs', () => HttpResponse.json({ response: [MASTER] })),
      http.get('/api/runviewer/jobs/linehaul', () => HttpResponse.json({ response: [LEG] })),
      http.get('/api/runviewer/scans/detail', ({ request }) => {
        scanQuery = new URL(request.url).searchParams;
        return HttpResponse.json({ response: [] });
      }),
    );
  });

  function renderPage() {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return renderWithProviders(
      <QueryClientProvider client={client}>
        <Linehaul />
      </QueryClientProvider>,
    );
  }

  it('lists the master job above the legs and selects it on expand', async () => {
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Expand' }));

    const masterRow = await screen.findByTestId('lh-master-row');
    expect(masterRow).toHaveTextContent('P7206CRT');
    expect(masterRow).toHaveTextContent('Master');
    expect(await screen.findByText('P7206LH1')).toBeInTheDocument();

    // Auto-selected: row highlighted and Scan Detail searched by job number.
    await waitFor(() => expect(masterRow.className).toContain('bg-brand-cyan/20'));
    await waitFor(() => expect(scanQuery?.get('scan')).toBe('P7206CRT'));
    expect(screen.queryByText('Select a job to see its scan history.')).not.toBeInTheDocument();
  });

  it('clicking a leg with no bulk row loads its scans by job number', async () => {
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Expand' }));
    fireEvent.click(await screen.findByText('P7206LH1'));
    await waitFor(() => expect(scanQuery?.get('scan')).toBe('P7206LH1'));
  });
});
