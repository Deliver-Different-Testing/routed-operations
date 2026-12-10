using System.Reflection;
using RoutedOperations.Core.Application.Dtos.Schedule;
using RoutedOperations.Core.Application.Services.Schedule;
using RoutedOperations.Core.Domain.Despatch;

namespace RoutedOperations.Tests.Services.Schedule;

/// <summary>Reflection harness for ScheduleService.BuildOverrideRows
/// (private static): builds the base snapshot and lookups.</summary>
internal static class OverrideRowsHarness
{
    public static readonly IReadOnlyDictionary<int, string> Codes =
        new Dictionary<int, string> { [1] = "ZIM", [2] = "abc", [3] = "STR" };
    public static readonly IReadOnlyDictionary<int, string> Names =
        new Dictionary<int, string> { [1] = "Zimmer", [2] = "Abc Ltd", [3] = "Stryker" };
    public static readonly IReadOnlyDictionary<int, string> Speeds =
        new Dictionary<int, string> { [1] = "Standard", [2] = "Express" };
    public static readonly IReadOnlyDictionary<int, string> Groups =
        new Dictionary<int, string> { [10] = "North", [20] = "South" };
    public static readonly IReadOnlyDictionary<int, string> Depots =
        new Dictionary<int, string> { [5] = "Auckland", [6] = "Wellington" };

    public static TimeSpan T(string s) => TimeSpan.Parse(s);

    public static BulkRunScheduleHeader Hdr(string name = "Base", string? display = null, string? desc = null, bool active = true)
        => new() { ScheduleId = 1, Name = name, DisplayName = display!, DisplayDescription = desc!, IsActive = active };

    public static List<ScheduleOverrideRowDto> Build(
        List<BulkRunScheduleOverride> rows,
        BulkRunScheduleHeader? header = null,
        byte? cutoffDay = null, TimeSpan? cutoffTime = null,
        TimeSpan? start = null, TimeSpan? end = null,
        int? depot = null, int? pickupSpeed = null, int? pickupGroup = null,
        int? deliverySpeed = null, int? deliveryGroup = null,
        int[]? activeDays = null,
        IReadOnlyDictionary<int, string>? codes = null, IReadOnlyDictionary<int, string>? names = null,
        // Spec 2026-12-09 M6: the base day's Collect by and pickup time mode.
        TimeSpan? collectBy = null, string? baseMode = null)
    {
        var tSnap = typeof(ScheduleService).GetNestedType("OverrideBaseSnapshot", BindingFlags.NonPublic)!;
        var snap = Activator.CreateInstance(tSnap, cutoffDay, cutoffTime, start, end, depot, pickupSpeed,
            pickupGroup, deliverySpeed, deliveryGroup, collectBy, baseMode)!;
        var m = typeof(ScheduleService).GetMethod("BuildOverrideRows", BindingFlags.NonPublic | BindingFlags.Static)!;
        return (List<ScheduleOverrideRowDto>)m.Invoke(null, [
            rows, header ?? Hdr(), snap, activeDays ?? [1, 2, 3, 4, 5],
            codes ?? Codes, names ?? Names, Speeds, Groups, Depots
        ])!;
    }

    public static string[] Labels(BulkRunScheduleOverride row, BulkRunScheduleHeader? header = null,
        byte? cutoffDay = null, TimeSpan? cutoffTime = null, int[]? activeDays = null)
        => Build([row], header, cutoffDay, cutoffTime, activeDays: activeDays).SingleOrDefault()?.DeltaLabels
           ?? [];
}
