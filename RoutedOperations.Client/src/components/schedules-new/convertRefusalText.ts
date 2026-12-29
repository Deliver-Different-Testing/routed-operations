// Plain wording for why a saved schedule could not be collapsed onto one
// row (UC #1209). The backend passes through two kinds of reason:
//   - the app-side guard (ScheduleConvertGuard.cs), already in words and
//     prefixed "Not collapsed: ";
//   - dbo.uspScheduleConvert codes, ';'-separated, some with ':' arguments,
//     e.g. "WindowVariesByDay;PayloadVaries:MaxJobs;DuplicateDay:3:distinct-windows-needs-split".
// An operator must never see a raw code, so anything unknown falls back to a
// generic sentence rather than being echoed.

const DAY_NAMES: Record<string, string> = {
  '1': 'Monday', '2': 'Tuesday', '3': 'Wednesday', '4': 'Thursday',
  '5': 'Friday', '6': 'Saturday', '7': 'Sunday',
};

const UNKNOWN = 'the database could not merge the days for a reason it did not name';

function dayName(arg: string | undefined): string {
  return (arg && DAY_NAMES[arg]) ?? 'one of the days';
}

function describeOne(code: string): string {
  const [head, ...args] = code.split(':');
  switch (head) {
    case 'WindowVariesByDay':
      return 'the start or end time is not the same on every day';
    case 'PayloadVaries':
      return 'some day settings (such as max jobs, region or speed) differ between days';
    case 'CutoffDayNotExpressible':
      return 'the booking cutoff cannot be written as one rule for every day';
    case 'DuplicateDay':
      return args[1] === 'identical-safe-to-drop-higher-id'
        ? `${dayName(args[0])} has two identical rows; ask support to remove the duplicate`
        : `${dayName(args[0])} has two rows with different times; ask support to merge them`;
    case 'CutoffExceptionNotExpressible':
      return `${dayName(args[0])} has a cutoff exception that cannot be carried over`;
    case 'ScheduleExceptionRowExists':
      return `${dayName(args[0])} has a schedule exception that blocks merging`;
    case 'ShopWindowReferenced':
      return 'a shop delivery window points at one of the day rows';
    case 'DescriptionTooLong':
      return 'the description is too long to merge';
    case 'SubSecondTime':
      return 'a time has fractions of a second, which cannot be merged';
    case 'NoDayRows':
      return 'the schedule has no operating days';
    case 'DayOfWeekOutOfRange':
      return 'a day row has an invalid weekday';
    case 'HeaderMissing':
    case 'HeaderRetired':
      return 'the schedule is retired or missing';
    case 'DetailAlreadyExists':
      return 'the schedule is already merged';
    case 'DayTableMissing':
    case 'DayColumnsNotNullable':
      return 'the database is not ready for merged schedules yet';
    default:
      return UNKNOWN;
  }
}

/**
 * Turns the raw refusal string into one plain sentence fragment, joined with
 * "; " and de-duplicated. Returns null for an empty input.
 */
export function describeConvertRefusal(raw: string | null | undefined): string | null {
  if (!raw || !raw.trim()) return null;
  const guardPrefix = 'Not collapsed:';
  const text = raw.trim();
  if (text.startsWith(guardPrefix)) {
    return text.slice(guardPrefix.length).trim() || UNKNOWN;
  }
  const parts = text.split(';').map((p) => p.trim()).filter(Boolean).map(describeOne);
  return [...new Set(parts)].join('; ');
}

// UC #1206 (b) F2. Not a database code: ScheduleService.ExplainedByKeptBlankRows
// sends "KeptBlankRowBesideLiveDay:<day>;" instead of the procedure's reasons
// when the only thing stopping the collapse is an emptied row that still has
// references, sitting beside the live row on the same weekday. The server
// decides that from the rows themselves; this only words it.
const KEPT_BLANK = 'KeptBlankRowBesideLiveDay';

function joinWithAnd(items: string[]): string {
  return items.length <= 1
    ? items.join('')
    : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

/**
 * The whole sentence for the after-save banner, or null when there is
 * nothing to say.
 */
export function convertNoticeText(raw: string | null | undefined): string | null {
  if (!raw || !raw.trim()) return null;
  const codes = raw.split(';').map((p) => p.trim()).filter(Boolean);
  if (codes.every((c) => c.startsWith(`${KEPT_BLANK}:`))) {
    const days = [...new Set(codes.map((c) => dayName(c.split(':')[1])))];
    return `Saved. ${joinWithAnd(days)} ${days.length === 1 ? 'keeps' : 'keep'} an emptied row `
      + 'that past jobs or bookings still point at, so this schedule stays one row per day and '
      // UC #1206 retest D8: the field lives on the collapsed schedule's
      // detail row, and this code is only sent when the convert refused.
      + '"Occurrences ahead" is not available; it books normally.';
  }
  return 'Your changes are saved. The days could not be merged into one weekly pattern, so this '
    + `schedule keeps one row per day because ${describeConvertRefusal(raw)}.`;
}
