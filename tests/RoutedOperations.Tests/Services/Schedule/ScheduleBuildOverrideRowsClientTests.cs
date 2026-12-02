using RoutedOperations.Core.Domain.Despatch;
using static RoutedOperations.Tests.Services.Schedule.OverrideRowsHarness;

namespace RoutedOperations.Tests.Services.Schedule;

/// <summary>BuildOverrideRows: collection / delivery / depot scopes, client
/// grouping, ordering, skipping and name fallbacks.</summary>
public class ScheduleBuildOverrideRowsClientTests
{
    [Fact]
    public void No_rows_gives_no_results()
        => Assert.Empty(Build(new()));

    [Fact]
    public void Client_with_no_effective_diff_is_skipped()
    {
        var rows = new List<BulkRunScheduleOverride>
        {
            new() { ClientId = 1, Scope = "schedule", IsActive = true },
            new() { ClientId = 1, Scope = "collection", SpeedId = 1 },
            new() { ClientId = 1, Scope = "unknown-scope", SpeedId = 2 },
        };
        Assert.Empty(Build(rows, pickupSpeed: 1));
    }

    [Fact]
    public void Collection_scope_diffs_against_pickup_base_and_window()
    {
        var res = Build(new()
        {
            new() { ClientId = 1, Scope = "collection", SpeedId = 2, ZoneGroupId = 20, PickupTimeMode = "exact",
                    PickupWindowStart = T("09:00"), PickupWindowEnd = T("11:00") },
        }, start: T("08:00"), end: T("10:00"), pickupSpeed: 1, pickupGroup: 10, deliverySpeed: 2, deliveryGroup: 20);

        Assert.Equal(new[]
        {
            "Pickup speed Express (base Standard)",
            "Pickup zone group South (base North)",
            "Pickup mode exact (base -)",
            "Pickup window 09:00-11:00 (base 08:00-10:00)",
        }, res.Single().DeltaLabels);
    }

    [Fact]
    public void Delivery_scope_diffs_against_delivery_base_with_no_window_base()
    {
        var res = Build(new()
        {
            new() { ClientId = 1, Scope = "delivery", SpeedId = 2, ZoneGroupId = 10,
                    PickupWindowStart = T("12:00"), PickupWindowEnd = T("13:00") },
        }, start: T("08:00"), end: T("10:00"), pickupSpeed: 2, pickupGroup: 10, deliverySpeed: 1, deliveryGroup: 20);

        Assert.Equal(new[]
        {
            "Delivery speed Express (base Standard)",
            "Delivery zone group North (base South)",
            "Delivery window 12:00-13:00 (base ---)",   // dash-dash-dash: "-" start + "-" separator + "-" end
        }, res.Single().DeltaLabels);
    }

    [Fact]
    public void Depot_scope_uses_speed_slot_and_depot_names()
    {
        var res = Build(new()
        {
            new() { ClientId = 1, Scope = "depot", SpeedId = 6 },
            new() { ClientId = 2, Scope = "depot", SpeedId = 5 },
            new() { ClientId = 3, Scope = "depot" },
        }, depot: 5);

        var only = Assert.Single(res);
        Assert.Equal(1, only.ClientId);
        Assert.Equal(new[] { "Depot Wellington (base Auckland)" }, only.DeltaLabels);
    }

    [Fact]
    public void Depot_scope_unknown_ids_fall_back()
    {
        var a = Build(new() { new() { ClientId = 1, Scope = "depot", SpeedId = 77 } });
        Assert.Equal(new[] { "Depot #77 (base -)" }, a.Single().DeltaLabels);
        var b = Build(new() { new() { ClientId = 1, Scope = "depot", SpeedId = 6 } }, depot: 88);
        Assert.Equal(new[] { "Depot Wellington (base -)" }, b.Single().DeltaLabels);
    }

    [Fact]
    public void Rows_are_grouped_per_client_and_ordered_by_code_ignoring_case()
    {
        var res = Build(new()
        {
            new() { ClientId = 1, Scope = "schedule", IsActive = false },
            new() { ClientId = 2, Scope = "schedule", IsActive = false },
            new() { ClientId = 3, Scope = "schedule", IsActive = false },
            new() { ClientId = 3, Scope = "collection", SpeedId = 2 },
        });

        Assert.Equal(new[] { 2, 3, 1 }, res.Select(r => r.ClientId));   // abc, STR, ZIM
        var str = res.Single(r => r.ClientId == 3);
        Assert.Equal("STR", str.ClientCode);
        Assert.Equal("Stryker", str.ClientName);
        Assert.Equal(2, str.DeltaLabels.Length);
    }

    [Fact]
    public void Unknown_client_has_null_code_and_name_and_sorts_by_hash_id()
    {
        var res = Build(new()
        {
            new() { ClientId = 99, Scope = "schedule", IsActive = false },
            new() { ClientId = 3, Scope = "schedule", IsActive = false },
        });

        Assert.Equal(new[] { 99, 3 }, res.Select(r => r.ClientId));   // "#99" sorts before "STR"
        var unknown = res.First();
        Assert.Null(unknown.ClientCode);
        Assert.Null(unknown.ClientName);
    }
}
