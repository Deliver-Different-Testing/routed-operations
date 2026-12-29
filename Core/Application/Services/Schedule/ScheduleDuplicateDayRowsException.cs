using RoutedOperations.Core.Application.Dtos.Schedule;

namespace RoutedOperations.Core.Application.Services.Schedule;

/// <summary>
/// UC #1206: the save was refused because a weekday has live day rows that
/// book differently and no valid pick was sent (or the pick no longer matches
/// the rows). Nothing was written. Derives from InvalidOperationException so
/// every existing 400 arm still catches it with its readable message;
/// ScheduleSaveRefusal adds <c>code: "duplicateDayRows"</c> and the conflict.
/// </summary>
public sealed class ScheduleDuplicateDayRowsException(string message, DuplicateDayRowConflictDto conflict)
    : InvalidOperationException(message)
{
    public const string Code = "duplicateDayRows";

    public DuplicateDayRowConflictDto Conflict { get; } = conflict;
}
