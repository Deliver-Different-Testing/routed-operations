// Linehaul page pure helpers: detail panes for jobs with no tblBulkJob row,
// and which tucJob ids "Assign Courier" sends. Regression for P7206CRT
// (2026-12-01): every run toasted "No assignable jobs on this run." The
// page flows (master row, qty, scan lookup) are covered by the Playwright
// spec tests/e2e/route-viewer-linehaul-master.spec.ts.
import { describe, expect, it } from 'vitest';
import { http, HttpResponse } from 'msw';
import { server } from '@/test/server';
import { pickToPaneState, resolveLinehaulAssignIds } from './Linehaul';

const MASTER = {
  jobId: 9001, bulkJobId: 0, jobNumber: 'P7206CRT', clientCode: 'CRT',
  toAddress: '1 Depot Rd', qty: 2, jobStatus: 'A',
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
