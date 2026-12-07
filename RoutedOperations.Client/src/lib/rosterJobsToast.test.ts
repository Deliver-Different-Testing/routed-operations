import { describe, expect, it } from 'vitest';
import { rosterJobsToast, routeSaveToast } from './rosterJobsToast';

// A dispatcher reads this toast to know whether tomorrow's drivers already have
// the jobs. Saying "updated" when the server did not apply would hide the gap
// until the overnight run, so the null case must say so.
describe('rosterJobsToast', () => {
  it('reports the number of jobs the roster change moved', () => {
    expect(rosterJobsToast('Roster saved', 3)).toEqual({ message: 'Roster saved. 3 jobs updated', kind: 'success' });
  });

  it('uses the singular for one job', () => {
    expect(rosterJobsToast('Roster saved', 1).message).toBe('Roster saved. 1 job updated');
  });

  it('still reports zero so the user knows the apply ran', () => {
    expect(rosterJobsToast('Roster entry added', 0).message).toBe('Roster entry added. 0 jobs updated');
  });

  it('says the overnight run will catch up when the apply failed or timed out', () => {
    expect(rosterJobsToast('Roster saved', null)).toEqual({
      message: 'Roster saved. Jobs will update on the overnight run.',
      kind: 'info',
    });
    expect(rosterJobsToast('Roster saved', undefined).kind).toBe('info');
  });

  // Fix round 1 (review R3): the server stops after a time budget on a big route.
  // "12 jobs updated" alone would let the dispatcher think the whole route is on
  // the new driver, so the jobs left for the nightly must be named.
  it('names the jobs left for the overnight run when the server ran out of time', () => {
    expect(rosterJobsToast('Roster saved', 12, 30)).toEqual({
      message: 'Roster saved. 12 jobs updated, 30 more will update on the overnight run.',
      kind: 'info',
    });
  });

  it('treats zero or missing pending as a finished apply', () => {
    expect(rosterJobsToast('Roster saved', 2, 0)).toEqual({ message: 'Roster saved. 2 jobs updated', kind: 'success' });
    expect(rosterJobsToast('Roster saved', 2, null).kind).toBe('success');
  });
});

// Review R6: the route edit save re-applies the roster only when the default
// driver or Active changed, and only then does the server send job counts.
// A plain rename must keep the plain toast, not claim "0 jobs updated".
describe('routeSaveToast', () => {
  it('keeps the plain message when the server sent no job counts', () => {
    expect(routeSaveToast('Route updated', { response: {} })).toEqual({ message: 'Route updated', kind: 'success' });
  });

  it('reports the jobs moved when the default driver changed', () => {
    expect(routeSaveToast('Route updated', { jobsUpdated: 4, jobsPending: 0 })).toEqual({
      message: 'Route updated. 4 jobs updated',
      kind: 'success',
    });
  });

  it('says overnight when the server sent a null count (apply failed)', () => {
    expect(routeSaveToast('Route paused', { jobsUpdated: null }).message).toBe('Route paused. Jobs will update on the overnight run.');
  });
});
