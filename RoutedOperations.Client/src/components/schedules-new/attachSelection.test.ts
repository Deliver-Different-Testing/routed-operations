import { describe, it, expect } from 'vitest';
import { allExceptIds, mergeGroup } from './attachSelection';

describe('mergeGroup', () => {
  it('adds only new clients and counts the attached and already picked apart', () => {
    // 100 is on the schedule, 300 is already picked, 400 and 500 are new.
    const r = mergeGroup([300], [100, 300, 400, 500], new Set([100]));
    expect(r.next).toEqual([300, 400, 500]);
    expect(r).toMatchObject({ added: 2, alreadyAttached: 1, alreadyPicked: 1 });
  });

  it('never picks a client already on the schedule', () => {
    // An attached client must not be sent again; the server would audit a
    // second link for it.
    const r = mergeGroup([], [100], new Set([100]));
    expect(r.next).toEqual([]);
    expect(r.alreadyAttached).toBe(1);
  });

  it('counts a client listed twice in the group once', () => {
    const r = mergeGroup([], [400, 400], new Set());
    expect(r.next).toEqual([400]);
    expect(r.added).toBe(1);
  });
});

describe('allExceptIds', () => {
  it('is every listed client not attached and not excepted: the number shown is the number sent', () => {
    expect(allExceptIds([1, 2, 3, 4, 4], new Set([1]), [3])).toEqual([2, 4]);
  });
});
