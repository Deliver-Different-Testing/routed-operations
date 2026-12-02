import { describe, it, expect } from 'vitest';
import { pickSiblingAction } from './siblingTab';

// #1134: the parent tab emptied the Detail panel because a sibling with a
// tblBulkJob row was looked up in the run's rows, where the parent never is.
// These pin the rule that the tab decides what the panel shows from the
// sibling alone, never from the bulk row id.

const LHP_ROW = 27211;

describe('pickSiblingAction', () => {
  it('shows the parent from its payload even though it has a bulk row and is not on the run', () => {
    expect(pickSiblingAction({ jobId: 27216 }, LHP_ROW)).toBe('sibling');
  });

  it('shows a leg with no bulk row (LH1) from its payload', () => {
    expect(pickSiblingAction({ jobId: 27212 }, LHP_ROW)).toBe('sibling');
  });

  it('goes back to the grid row when the tab is the selected row itself', () => {
    expect(pickSiblingAction({ jobId: LHP_ROW }, LHP_ROW)).toBe('row');
  });

  it('shows the sibling when no grid row is selected', () => {
    expect(pickSiblingAction({ jobId: 27216 }, null)).toBe('sibling');
  });
});
