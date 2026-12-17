import { describe, expect, it } from 'vitest';
import { describeConvertRefusal } from './convertRefusalText';

// UC #1209: the not-collapsed banner showed raw database codes such as
// "WindowVariesByDay;PayloadVaries:MaxJobs". An operator cannot act on those,
// so every code must come out as words and no code may leak through.
describe('describeConvertRefusal', () => {
  it('returns null when there is nothing to explain', () => {
    expect(describeConvertRefusal(null)).toBeNull();
    expect(describeConvertRefusal('')).toBeNull();
    expect(describeConvertRefusal('  ')).toBeNull();
  });

  it('turns the #1209 codes into plain words with no raw code left', () => {
    const text = describeConvertRefusal('WindowVariesByDay;PayloadVaries:StartTime;PayloadVaries:Region;')!;
    expect(text).toBe(
      'the start or end time is not the same on every day; '
      + 'some day settings (such as max jobs, region or speed) differ between days',
    );
    expect(text).not.toMatch(/WindowVariesByDay|PayloadVaries/);
  });

  it('names the weekday for per-day codes (1 = Monday, 7 = Sunday)', () => {
    expect(describeConvertRefusal('DuplicateDay:3:distinct-windows-needs-split'))
      .toBe('Wednesday has two rows with different times; ask support to merge them');
    expect(describeConvertRefusal('DuplicateDay:7:identical-safe-to-drop-higher-id'))
      .toBe('Sunday has two identical rows; ask support to remove the duplicate');
    expect(describeConvertRefusal('ScheduleExceptionRowExists:1'))
      .toBe('Monday has a schedule exception that blocks merging');
  });

  it('strips the app-guard prefix so the banner does not say "Not collapsed" twice', () => {
    expect(describeConvertRefusal('Not collapsed: cutoffs differ by day')).toBe('cutoffs differ by day');
  });

  it('never echoes an unknown code', () => {
    const text = describeConvertRefusal('SomethingNew:42')!;
    expect(text).not.toContain('SomethingNew');
    expect(text).toMatch(/did not name/);
  });

  it('maps every code the procedure can emit to words', () => {
    const codes = [
      'HeaderMissing', 'HeaderRetired', 'DetailAlreadyExists', 'DayTableMissing',
      'DayColumnsNotNullable:Region', 'NoDayRows', 'DayOfWeekOutOfRange',
      'CutoffDayNotExpressible:1>2', 'WindowVariesByDay', 'PayloadVaries:MaxJobs',
      'ShopWindowReferenced:5:9', 'DescriptionTooLong', 'SubSecondTime',
      'CutoffExceptionNotExpressible:2', 'ScheduleExceptionRowExists:4',
      'DuplicateDay:1:identical-safe-to-drop-higher-id', 'DuplicateDay:1:distinct-windows-needs-split',
    ];
    for (const code of codes) {
      const text = describeConvertRefusal(code)!;
      expect(text, code).not.toMatch(/did not name/);
      expect(text, code).not.toContain(code.split(':')[0]);
    }
  });
});
