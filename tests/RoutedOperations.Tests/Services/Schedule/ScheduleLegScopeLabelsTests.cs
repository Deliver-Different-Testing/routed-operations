using System.Reflection;
using RoutedOperations.Core.Application.Services.Schedule;
using RoutedOperations.Core.Domain.Despatch;

namespace RoutedOperations.Tests.Services.Schedule;

/// <summary>
/// ScheduleService.AddLegScopeLabels (private static, no public path that
/// avoids a full override-summary read) via reflection: one test per delta
/// kind, base-equal suppression, name fallbacks and window formatting.
/// </summary>
public class ScheduleLegScopeLabelsTests
{
    private static readonly IReadOnlyDictionary<int, string> Speeds =
        new Dictionary<int, string> { [1] = "Standard", [2] = "Express" };
    private static readonly IReadOnlyDictionary<int, string> Groups =
        new Dictionary<int, string> { [10] = "North", [20] = "South" };

    private static TimeSpan T(string s) => TimeSpan.Parse(s);

    private static List<string> Run(BulkRunScheduleOverride row, int? baseSpeed = null, int? baseGroup = null,
        TimeSpan? baseStart = null, TimeSpan? baseEnd = null, string leg = "Collection", string? baseMode = null)
    {
        var labels = new List<string>();
        var m = typeof(ScheduleService).GetMethod("AddLegScopeLabels",
            BindingFlags.NonPublic | BindingFlags.Static)!;
        m.Invoke(null, [labels, row, baseSpeed, baseGroup, baseStart, baseEnd, baseMode, leg, Speeds, Groups]);
        return labels;
    }

    [Fact]
    public void Empty_override_adds_nothing()
        => Assert.Empty(Run(new BulkRunScheduleOverride()));

    [Fact]
    public void Speed_differing_from_base_uses_names()
        => Assert.Equal(new[] { "Collection speed Express (base Standard)" },
            Run(new BulkRunScheduleOverride { SpeedId = 2 }, baseSpeed: 1));

    [Fact]
    public void Speed_equal_to_base_is_suppressed()
        => Assert.Empty(Run(new BulkRunScheduleOverride { SpeedId = 1 }, baseSpeed: 1));

    [Fact]
    public void Speed_unknown_id_and_no_base_fall_back()
        => Assert.Equal(new[] { "Collection speed #99 (base -)" },
            Run(new BulkRunScheduleOverride { SpeedId = 99 }));

    [Fact]
    public void Speed_base_id_not_in_lookup_shows_dash()
        => Assert.Equal(new[] { "Collection speed Express (base -)" },
            Run(new BulkRunScheduleOverride { SpeedId = 2 }, baseSpeed: 77));

    [Fact]
    public void Zone_group_differing_from_base_uses_names()
        => Assert.Equal(new[] { "Depot zone group South (base North)" },
            Run(new BulkRunScheduleOverride { ZoneGroupId = 20 }, baseGroup: 10, leg: "Depot"));

    [Fact]
    public void Zone_group_equal_to_base_is_suppressed()
        => Assert.Empty(Run(new BulkRunScheduleOverride { ZoneGroupId = 10 }, baseGroup: 10));

    [Fact]
    public void Zone_group_unknown_id_and_no_base_fall_back()
        => Assert.Equal(new[] { "Collection zone group #5 (base -)" },
            Run(new BulkRunScheduleOverride { ZoneGroupId = 5 }));

    [Fact]
    public void Zone_group_base_not_in_lookup_shows_dash()
        => Assert.Equal(new[] { "Collection zone group North (base -)" },
            Run(new BulkRunScheduleOverride { ZoneGroupId = 10 }, baseGroup: 55));

    // Spec 2026-12-09 M6: the base day has its own PickupTimeMode now, so an
    // override's mode is only a difference when it is not the base's mode.
    // Before M6 every override mode was labelled "(base -)", which told the
    // operator the base had no mode even when it had the same one.

    [Fact]
    public void Pickup_mode_with_no_base_mode_shows_dash()
        => Assert.Equal(new[] { "Delivery mode exact (base -)" },
            Run(new BulkRunScheduleOverride { PickupTimeMode = "exact" }, leg: "Delivery"));

    [Fact]
    public void Pickup_mode_differing_from_base_names_the_base_mode()
        => Assert.Equal(new[] { "Pickup mode fixed (base window)" },
            Run(new BulkRunScheduleOverride { PickupTimeMode = "fixed" }, leg: "Pickup", baseMode: "window"));

    [Fact]
    public void Pickup_mode_equal_to_base_is_suppressed()
        => Assert.Empty(Run(new BulkRunScheduleOverride { PickupTimeMode = "window" }, leg: "Pickup", baseMode: "window"));

    [Fact]
    public void Empty_pickup_mode_is_ignored()
        => Assert.Empty(Run(new BulkRunScheduleOverride { PickupTimeMode = "" }));

    [Fact]
    public void Window_differing_from_base_formats_both_sides()
        => Assert.Equal(new[] { "Collection window 09:00-11:30 (base 08:00-10:00)" },
            Run(new BulkRunScheduleOverride { PickupWindowStart = T("09:00"), PickupWindowEnd = T("11:30") },
                baseStart: T("08:00"), baseEnd: T("10:00")));

    [Fact]
    public void Window_equal_to_base_is_suppressed()
        => Assert.Empty(Run(new BulkRunScheduleOverride { PickupWindowStart = T("08:00"), PickupWindowEnd = T("10:00") },
            baseStart: T("08:00"), baseEnd: T("10:00")));

    [Fact]
    public void Window_start_only_shows_dash_for_end()
        => Assert.Equal(new[] { "Collection window 09:00-- (base ---)" },
            Run(new BulkRunScheduleOverride { PickupWindowStart = T("09:00") }));

    [Fact]
    public void Window_end_only_shows_dash_for_start_and_base_values()
        => Assert.Equal(new[] { "Collection window --12:00 (base 07:00-10:00)" },
            Run(new BulkRunScheduleOverride { PickupWindowEnd = T("12:00") },
                baseStart: T("07:00"), baseEnd: T("10:00")));

    [Fact]
    public void All_deltas_emit_in_fixed_order()
    {
        var l = Run(new BulkRunScheduleOverride
        {
            SpeedId = 2, ZoneGroupId = 20, PickupTimeMode = "exact",
            PickupWindowStart = T("09:00"), PickupWindowEnd = T("10:00")
        }, baseSpeed: 1, baseGroup: 10, baseStart: T("08:00"), baseEnd: T("09:00"), leg: "Depot");
        Assert.Equal(4, l.Count);
        Assert.StartsWith("Depot speed", l[0]);
        Assert.StartsWith("Depot zone group", l[1]);
        Assert.StartsWith("Depot mode", l[2]);
        Assert.StartsWith("Depot window", l[3]);
    }
}
