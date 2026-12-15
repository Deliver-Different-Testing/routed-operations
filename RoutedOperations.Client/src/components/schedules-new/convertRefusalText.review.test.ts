import { describe, expect, it } from 'vitest';
import { describeConvertRefusal } from './convertRefusalText';

// Independent review of UC #1206 (b). Reason string returned by
// dbo.uspScheduleConvert on local NZ #185 after the save merged Thursday
// (identical extra row 7361 is referenced, so it was blanked beside the kept
// live row 7614), run in a rolled-back transaction on 2026-12-15.
const AFTER_MERGE_185 =
  'DuplicateDay:4:distinct-windows-needs-split;WindowVariesByDay;PayloadVaries:AutoBook;PayloadVaries:MaxJobs';

describe('review 1206b: banner shown after a successful identical-duplicate merge', () => {
  it('tells the operator to ask support to merge rows the save has just merged', () => {
    const text = describeConvertRefusal(AFTER_MERGE_185);
    // Pins today's wording. The rows are no longer different runs: one is a
    // blanked history row. If this test starts failing because the wording
    // was fixed, that is the intended outcome of review finding F2.
    expect(text).toContain('Thursday has two rows with different times; ask support to merge them');
    expect(text).toContain('the start or end time is not the same on every day');
  });
});
