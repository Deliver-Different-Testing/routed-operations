import { describe, expect, it } from 'vitest';
import { convertNoticeText } from './convertRefusalText';

// UC #1206 (b) F2. When the only thing stopping the collapse is a blanked row
// beside a live one, the server replaces the procedure's reasons with
// KeptBlankRowBesideLiveDay:<day>; (ScheduleService.ExplainedByKeptBlankRows).
// Ops must then NOT be told to "ask support to merge them": the save has just
// merged them, and the schedule books normally.
describe('convertNoticeText', () => {
  it('returns null when there is nothing to say', () => {
    expect(convertNoticeText(null)).toBeNull();
    expect(convertNoticeText('')).toBeNull();
  });

  it('says plainly that a kept emptied row is the only reason', () => {
    const text = convertNoticeText('KeptBlankRowBesideLiveDay:4;')!;
    expect(text).toBe(
      'Saved. Thursday keeps an emptied row that past jobs or bookings still point at, '
      + 'so this schedule stays one row per day and "Occurrences ahead" is not available; it books normally.',
    );
    expect(text).not.toMatch(/ask support|KeptBlankRow/);
  });

  it('names several days with commas and "and"', () => {
    expect(convertNoticeText('KeptBlankRowBesideLiveDay:1;KeptBlankRowBesideLiveDay:3;KeptBlankRowBesideLiveDay:4;'))
      .toBe('Saved. Monday, Wednesday and Thursday keep an emptied row that past jobs or bookings '
        + 'still point at, so this schedule stays one row per day and "Occurrences ahead" is not available; '
        + 'it books normally.');
  });

  // UC #1206 retest D8: only the kept-blank case says it. The general
  // not-merged sentence is unchanged.
  it('keeps the existing not-merged sentence for the procedure\'s own reasons', () => {
    expect(convertNoticeText('DuplicateDay:4:distinct-windows-needs-split;WindowVariesByDay'))
      .toBe('Your changes are saved. The days could not be merged into one weekly pattern, so this '
        + 'schedule keeps one row per day because Thursday has two rows with different times; '
        + 'ask support to merge them; the start or end time is not the same on every day.');
  });
});
