using static RoutedOperations.Tests.Services.Schedule.OverrideRowsHarness;

namespace RoutedOperations.Tests.Services.Schedule;

/// <summary>
/// BuildOverrideRows, collection scope, against a base day that has its own
/// Collect by and pickup time mode (spec 2026-12-09 M6). The list's nested
/// override rows say what a client differs on; before M6 they compared the
/// client's collection window with the base's Deliver by and called every
/// client mode a difference, so a client matching the base still showed up.
/// </summary>
public class ScheduleBuildOverrideRowsCollectByTests
{
    [Fact]
    public void Collection_window_matching_base_collect_by_is_not_a_difference()
        => Assert.Empty(Build(
            [new() { ClientId = 1, Scope = "collection", PickupWindowStart = T("08:00"), PickupWindowEnd = T("12:00") }],
            start: T("08:00"), end: T("17:00"), collectBy: T("12:00")));

    [Fact]
    public void Collection_window_base_side_shows_collect_by_not_deliver_by()
        => Assert.Equal(new[] { "Pickup window 09:00-11:00 (base 08:00-12:00)" },
            Build(
                [new() { ClientId = 1, Scope = "collection", PickupWindowStart = T("09:00"), PickupWindowEnd = T("11:00") }],
                start: T("08:00"), end: T("17:00"), collectBy: T("12:00")).Single().DeltaLabels);

    [Fact]
    public void Base_without_collect_by_still_ends_the_window_at_deliver_by()
        => Assert.Equal(new[] { "Pickup window 09:00-11:00 (base 08:00-17:00)" },
            Build(
                [new() { ClientId = 1, Scope = "collection", PickupWindowStart = T("09:00"), PickupWindowEnd = T("11:00") }],
                start: T("08:00"), end: T("17:00")).Single().DeltaLabels);

    [Fact]
    public void Collection_mode_matching_base_mode_is_not_a_difference()
        => Assert.Empty(Build(
            [new() { ClientId = 1, Scope = "collection", PickupTimeMode = "fixed" }],
            baseMode: "fixed"));

    [Fact]
    public void Collection_mode_differing_from_base_names_the_base_mode()
        => Assert.Equal(new[] { "Pickup mode on_demand (base window)" },
            Build([new() { ClientId = 1, Scope = "collection", PickupTimeMode = "on_demand" }],
                baseMode: "window").Single().DeltaLabels);
}
