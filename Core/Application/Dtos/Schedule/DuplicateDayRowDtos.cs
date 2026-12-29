namespace RoutedOperations.Core.Application.Dtos.Schedule;

/// <summary>
/// UC #1206: a save refused because a weekday has more than one live day row
/// and those rows book differently. Returned in the 400 body next to the
/// readable message (ScheduleSaveRefusal), so the detail modal can let the
/// operator pick which rows to keep instead of asking support.
///
/// A set is the rows that share everything the form edits once for the whole
/// schedule (template fields, zones, pickup zones, linehaul legs). Fields the
/// form edits per weekday (start, end, cutoff, collection end, pickup mode)
/// do not split a set; they are shown per row instead.
/// </summary>
/// <param name="Token">Fingerprint of every live day row of the schedule. Sent
/// back in DuplicateDayRowPickRequest; a different value at save time means the
/// rows changed since this list was made.</param>
/// <param name="ConflictDays">Weekdays (1 = Monday) whose live rows book differently.</param>
/// <param name="PickPerDay">True when there is only one set, i.e. the rows differ
/// only in per-day fields, so the choice is one row per weekday.</param>
public sealed record DuplicateDayRowConflictDto(
    int ScheduleId,
    string Token,
    IReadOnlyList<short> ConflictDays,
    bool PickPerDay,
    IReadOnlyList<DuplicateDayRowSetDto> Sets);

/// <param name="SetNumber">1-based, in order of the set's lowest row id.</param>
/// <param name="CoversAllDays">The set has a live row on every weekday the schedule
/// has one. Only such a set can be picked.</param>
/// <param name="NotPickableReason">Why the set cannot be picked, or null.</param>
/// <param name="Differences">The schedule-wide fields whose value differs between
/// the sets, with this set's value. Leg amounts included.</param>
/// <param name="Detail">The schedule as the form would load it from this set's
/// rows, so picking the set can reload the form. Null when not pickable.</param>
public sealed record DuplicateDayRowSetDto(
    int SetNumber,
    IReadOnlyList<DuplicateDayRowDto> Rows,
    bool CoversAllDays,
    string? NotPickableReason,
    IReadOnlyList<DuplicateDayRowFieldDto> Differences,
    ScheduleGroupDto? Detail);

/// <param name="LastJobDate">Latest date of a job booked on this row (tblBulkJob
/// not void, tucJob, tucJobArchive), or null when none.</param>
/// <param name="DayDifferences">Per-day fields whose value differs between the
/// live rows of this weekday, with this row's value.</param>
public sealed record DuplicateDayRowDto(
    int Id,
    short DayOfWeek,
    DateTime? LastJobDate,
    IReadOnlyList<DuplicateDayRowFieldDto> DayDifferences);

public sealed record DuplicateDayRowFieldDto(string Field, string Value);
