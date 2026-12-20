import { describe, expect, it } from 'vitest';
import type { BulkRun } from '../services/routeViewerService';
import { completion, jobStatus, runCompletion, runStatus, velocityOrder } from './routeProgress';

describe('Route Viewer completion', () => {
  it.each([
    [0, 0, 'empty'], [10, 10, 'ready'], [10, 7, 'moving'], [10, 2, 'moving'],
    [10, 1, 'moving'], [200, 1, 'moving'], [10, 0, 'complete'],
    [-1, 0, 'unknown'], [5, -1, 'unknown'], [4, 6, 'unknown'], [5, NaN, 'unknown'],
  ])('total %i, remaining %i gives %s', (total, remaining, state) => {
    expect(completion(total, remaining).state).toBe(state);
  });

  it('keeps the exact fraction until display', () => {
    expect(completion(200, 1)).toMatchObject({ percent: 99.5, done: 199 });
  });

  it('uses counts for the selected direction and excludes void runs', () => {
    const run = { jobs: 15, incompleteJobs: 6, totalPickup: 5, incompletePickup: 2 } as BulkRun;
    expect(runCompletion(run, 'Combined')).toMatchObject({ done: 9, total: 15 });
    expect(runCompletion(run, 'Inbound')).toMatchObject({ done: 3, total: 5 });
    expect(runCompletion(run, 'Outbound')).toMatchObject({ done: 6, total: 10 });
    expect(runCompletion({ ...run, status: 'V' }, 'Combined').state).toBe('unknown');
  });
});

describe('Route Viewer status', () => {
  it('distinguishes dispatched from complete and keeps unfamiliar codes', () => {
    expect(jobStatus(' d ')).toMatchObject({ label: 'Dispatched', tone: 'moving' });
    expect(jobStatus('C').tone).toBe('complete');
    expect(jobStatus('ZX')).toMatchObject({ label: 'ZX', tone: 'neutral' });
    expect(runStatus({ status: null } as BulkRun).label).toBe('Unknown');
  });

  it.each(['OAA', 'IAA', 'GAA'])('groups %s with agent assignments', code => {
    expect(jobStatus(code)).toMatchObject({ label: 'Agent assigned', order: jobStatus('PA').order });
  });

  it.each(['READY', 'BUILDING'])('checks %s against work already done', status => {
    const run = { status, jobs: 10, incompleteJobs: 5 } as BulkRun;
    expect(runStatus(run).label).toBe('Part done');
    expect(runStatus({ ...run, incompleteJobs: 10 }).label).toBe('Ready');
    expect(runStatus({ ...run, incompleteJobs: 0 }).label).toBe('All done');
  });

  it('sorts the old velocity buckets by workflow', () => {
    expect(['red', 'orange', 'green', 'done'].map(velocityOrder)).toEqual([0, 1, 2, 3]);
  });
});
