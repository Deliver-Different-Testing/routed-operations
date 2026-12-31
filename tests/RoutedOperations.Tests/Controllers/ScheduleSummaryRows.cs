using RoutedOperations.Core.Application.Dtos.Schedule;

namespace RoutedOperations.Tests.Controllers;

/// <summary>A blank Schedules NEW list row; tests set what they need with `with`.</summary>
internal static class ScheduleSummaryRows
{
    public static ScheduleGroupSummaryDto Row(int id, string name) => new(
        id, name, null, null, 0, null, null, null, [], 0, 0, 0, 0, null, false, [], null, null,
        null, null, null, null, null, null, 0, 0, null, [], null, null, true, [], false, null);
}
