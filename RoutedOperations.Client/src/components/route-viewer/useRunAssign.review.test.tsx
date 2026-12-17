import { describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '@/test/server';
import { renderWithProviders } from '@/test/renderWithProviders';
import { useRunAssign, type RunAssignScope } from './useRunAssign';
import type { PickedCourier } from './RvAssignCell';

// Independent review (2026-12-17): the cell path (assignCourier /
// reassignCourier) is only covered by Playwright. Pin it at unit level:
// same job scoping + toast as the dialog, and pre-assign from/to codes.

const DANA: PickedCourier = { courierId: 31, code: 'DD1', name: 'Dana Driver', label: 'Dana Driver (DD1)' };

function Harness({ scope, mode, onDone, courier = DANA }: {
  scope: RunAssignScope; mode: 'assign' | 'reassign'; onDone: () => void; courier?: PickedCourier;
}) {
  const a = useRunAssign({ runDate: '2026-08-13', viewMode: 'Outbound', onDone });
  return (
    <button type="button" onClick={() => { void (mode === 'assign' ? a.assignCourier(scope, courier) : a.reassignCourier(scope, courier)); }}>
      go
    </button>
  );
}

describe('useRunAssign cell path (review)', () => {
  it('assignCourier: per-row scoped fetch, view-mode filter, dialog toast text, onDone', async () => {
    const urls: string[] = [];
    let body: any = null;
    server.use(
      http.get('/api/runviewer/runs/:runId/jobs', ({ request }) => {
        urls.push(request.url);
        return HttpResponse.json({ response: [{ jobId: 100 }, { jobId: 0 }, { jobId: 101 }, { jobId: 102, jobNumber: '102LHP' }] });
      }),
      http.post('/api/runviewer/jobs/assign', async ({ request }) => {
        body = await request.json();
        return HttpResponse.json({ response: { succeeded: 2, failed: 0, errors: [], targetType: 'Courier', targetId: 31 } });
      }),
    );
    const onDone = vi.fn();
    const row = { id: 41, name: 'RUN41', courierId: 7, courierCode: 'C7', preAssigned: 0 };
    renderWithProviders(<Harness scope={{ runId: 41, rows: [row] }} mode="assign" onDone={onDone} />);
    await userEvent.setup().click(screen.getByRole('button', { name: 'go' }));
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    expect(urls).toHaveLength(1);
    expect(body).toEqual({ jobIds: [100, 101], targetType: 'Courier', targetId: 31 });
    expect(await screen.findByText('Assigned Dana Driver (DD1) as courier to run #41 (2 jobs).')).toBeInTheDocument();
  });

  it('assignCourier with visibleJobIds: no fetch, sends the grid ids', async () => {
    let fetched = 0;
    let body: any = null;
    server.use(
      http.get('/api/runviewer/runs/:runId/jobs', () => { fetched++; return HttpResponse.json({ response: [] }); }),
      http.post('/api/runviewer/jobs/assign', async ({ request }) => {
        body = await request.json();
        return HttpResponse.json({ response: { succeeded: 1, failed: 0, errors: [], targetType: 'Courier', targetId: 31 } });
      }),
    );
    const onDone = vi.fn();
    renderWithProviders(<Harness scope={{ runId: 41, rows: [{ id: 41 }], visibleJobIds: [0, 555] }} mode="assign" onDone={onDone} />);
    await userEvent.setup().click(screen.getByRole('button', { name: 'go' }));
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(fetched).toBe(0);
    expect(body.jobIds).toEqual([555]);
  });

  it('reassignCourier: preassign-run with to = picked code, from = clicked row code', async () => {
    let sent: any = null;
    server.use(http.post('/api/runviewer/jobs/preassign-run', async ({ request }) => {
      sent = await request.json();
      return HttpResponse.json({ response: 'ok' });
    }));
    const onDone = vi.fn();
    const rows = [{ id: -13, name: 'Glendale', courierCode: ' PP1 ', preAssigned: 1 }, { id: -12, courierCode: 'ZZ9' }];
    renderWithProviders(<Harness scope={{ runId: -13, rows }} mode="reassign" onDone={onDone} />);
    await userEvent.setup().click(screen.getByRole('button', { name: 'go' }));
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(sent).toEqual({ runId: -13, toCourierCode: 'DD1', fromCourierCode: 'PP1', runDate: '2026-08-13' });
  });

  it('reassignCourier with a code-less courier: error toast, no request', async () => {
    let hit = 0;
    server.use(http.post('/api/runviewer/jobs/preassign-run', () => { hit++; return HttpResponse.json({ response: 'ok' }); }));
    const onDone = vi.fn();
    renderWithProviders(
      <Harness scope={{ runId: -13, rows: [{ id: -13, courierCode: 'PP1', preAssigned: 1 }] }} mode="reassign" onDone={onDone}
        courier={{ ...DANA, code: null, label: 'Dana Driver' }} />,
    );
    await userEvent.setup().click(screen.getByRole('button', { name: 'go' }));
    expect(await screen.findByText('This courier has no code and cannot be pre-assigned.')).toBeInTheDocument();
    expect(hit).toBe(0);
    expect(onDone).not.toHaveBeenCalled();
  });
});
