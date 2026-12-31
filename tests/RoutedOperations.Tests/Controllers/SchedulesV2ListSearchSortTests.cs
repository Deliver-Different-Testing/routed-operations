using System.Text.Json;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.Caching.Memory;
using Microsoft.Extensions.Logging.Abstractions;
using RoutedOperations.API.Controllers;
using RoutedOperations.Core.Application.Dtos.Schedule;
using RoutedOperations.Core.Application.Services.Schedule;
using RoutedOperations.Core.Application.Utilities;
using RoutedOperations.Core.Domain;
using RoutedOperations.Core.Domain.Despatch;
using static RoutedOperations.Tests.Controllers.ScheduleSummaryRows;

namespace RoutedOperations.Tests.Controllers;

/// <summary>
/// BE2 (rules 5, 7, 9). The list search, sort and paging run on the server over
/// the whole filtered set. Sorting or searching one page in the browser shows
/// the wrong first page and a total that does not match the rows.
/// </summary>
public class SchedulesV2ListSearchSortTests
{
    // ─── The word rule ──────────────────────────────────────────────────

    [Fact]
    public void Every_word_must_be_found_in_any_order()
    {
        Assert.True(WildcardMatcher.MatchesAllWords("delivery morning", "Morning Delivery"));
        Assert.False(WildcardMatcher.MatchesAllWords("morning freight", "Morning Delivery"));
    }

    [Fact]
    public void Words_may_hit_different_fields()
    {
        // "auckland" is the depot, "overnight" the speed, neither is in the name.
        var row = Row(1, "Metro run") with { PickupDepotName = "Auckland", SpeedName = "Overnight" };
        Assert.True(Search(row, "overnight auckland"));
        Assert.False(Search(row, "overnight hamilton"));
    }

    [Fact]
    public void A_star_query_is_one_pattern_not_words()
    {
        Assert.Equal(["pre 8*med"], WildcardMatcher.Words(" pre 8*med "));
        // One pattern per field: the pieces must sit in one field, in order.
        var row = Row(1, "Pre 8am Medical") with { SpeedName = "Overnight" };
        Assert.True(Search(row, "pre*med"));
        Assert.False(Search(row, "pre*overnight"));
    }

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("  ")]
    [InlineData(" * ")]
    public void Blank_or_only_stars_is_no_search(string? q)
    {
        Assert.Empty(WildcardMatcher.Words(q));
    }

    [Fact]
    public void A_linked_client_counts_per_word()
    {
        var row = Row(7, "Metro run");
        var linked = new Dictionary<string, HashSet<int>> { ["acme"] = [7], ["metro"] = [] };
        Assert.True(SchedulesV2Controller.MatchesSearch(row, "acme metro", linked, new HashSet<int>()));
        linked = new() { ["acme"] = [8], ["metro"] = [] };
        Assert.False(SchedulesV2Controller.MatchesSearch(row, "acme metro", linked, new HashSet<int>()));
    }

    [Fact]
    public void Display_name_and_description_are_searched()
    {
        Assert.True(Search(Row(1, "Internal") with { DisplayName = "Chilled Express" }, "chilled"));
        Assert.True(Search(Row(1, "Internal") with { Description = "Hospital pharmacy" }, "pharmacy"));
    }

    private static bool Search(ScheduleGroupSummaryDto row, string q) =>
        SchedulesV2Controller.MatchesSearch(row, q,
            WildcardMatcher.Words(q).ToDictionary(w => w, _ => new HashSet<int>()), new HashSet<int>());

    // ─── Sort keys ──────────────────────────────────────────────────────

    private static int[] Sorted(string key, string dir, params ScheduleGroupSummaryDto[] rows) =>
        [.. ScheduleListSort.Apply([.. rows], key, dir).Select(r => r.ScheduleId)];

    [Fact]
    public void Name_sorts_any_case_and_ties_break_on_id()
    {
        ScheduleGroupSummaryDto[] rows = [Row(3, "beta"), Row(1, "Alpha"), Row(2, "BETA")];
        Assert.Equal([1, 2, 3], Sorted("name", "asc", rows));
        // The tie stays id ascending in both directions, so paging is stable.
        Assert.Equal([2, 3, 1], Sorted("name", "desc", rows));
    }

    [Theory]
    [InlineData("asc")]
    [InlineData("desc")]
    public void Empty_values_go_last_both_ways(string dir)
    {
        var lastIds = new Dictionary<string, ScheduleGroupSummaryDto[]>
        {
            ["days"] = [Row(1, "a") with { ActiveDays = [1] }, Row(2, "b")],
            ["route"] = [Row(1, "a") with { PickupDepotName = "Akl", RegionName = "Ham" }, Row(2, "b") with { PickupDepotName = "Akl" }],
            ["window"] = [Row(1, "a") with { WindowStart = "08:00", WindowEnd = "10:00" }, Row(2, "b") with { WindowStart = "07:00" }],
            ["cutoff"] = [Row(1, "a") with { OtherCutoffHours = 4 }, Row(2, "b")],
            ["roster"] = [Row(1, "a") with { RouteCount = 1, LinehaulHint = "LH" }, Row(2, "b") with { RouteCount = 1 }],
        };
        foreach (var (key, rows) in lastIds)
        {
            Assert.Equal([1, 2], Sorted(key, dir, rows[1], rows[0]));
        }
    }

    [Fact]
    public void Days_sort_fewer_days_first_then_earliest_day()
    {
        ScheduleGroupSummaryDto[] rows =
        [
            Row(1, "a") with { ActiveDays = [1, 2, 3, 4, 5] },
            Row(2, "b") with { ActiveDays = [2] },
            Row(3, "c") with { ActiveDays = [1] },
        ];
        Assert.Equal([3, 2, 1], Sorted("days", "asc", rows));
        Assert.Equal([1, 2, 3], Sorted("days", "desc", rows));
    }

    [Fact]
    public void Route_sorts_by_the_shown_origin_then_region()
    {
        ScheduleGroupSummaryDto[] rows =
        [
            Row(1, "a") with { PickupDepotName = "Auckland", RegionName = "Wellington" },
            Row(2, "b") with { PickupDepotName = "Auckland", RegionName = "Hamilton" },
            // No depot shows "Client address" / "Direct".
            Row(3, "c") with { RegionName = "Napier" },
            Row(4, "d") with { OriginType = "direct", RegionName = "Napier" },
        ];
        Assert.Equal([2, 1, 3, 4], Sorted("route", "asc", rows));
        Assert.Equal([4, 3, 1, 2], Sorted("route", "desc", rows));
    }

    [Fact]
    public void Window_sorts_start_then_end()
    {
        ScheduleGroupSummaryDto[] rows =
        [
            Row(1, "a") with { WindowStart = "09:00", WindowEnd = "11:00" },
            Row(2, "b") with { WindowStart = "08:00", WindowEnd = "12:00" },
            Row(3, "c") with { WindowStart = "08:00", WindowEnd = "10:00" },
        ];
        Assert.Equal([3, 2, 1], Sorted("window", "asc", rows));
        Assert.Equal([1, 2, 3], Sorted("window", "desc", rows));
    }

    [Fact]
    public void Cutoff_sorts_by_the_shown_value()
    {
        ScheduleGroupSummaryDto[] rows =
        [
            Row(1, "a") with { MonCutoffHours = 2, OtherCutoffHours = 6 },
            Row(2, "b") with { MonCutoffHours = 2, OtherCutoffHours = 4 },
            // Shows "3h" from the other-days value.
            Row(3, "c") with { OtherCutoffHours = 3 },
        ];
        Assert.Equal([2, 1, 3], Sorted("cutoff", "asc", rows));
        Assert.Equal([3, 1, 2], Sorted("cutoff", "desc", rows));
    }

    [Fact]
    public void Clients_roster_active_and_autobook_sort_by_value()
    {
        Assert.Equal([2, 1], Sorted("clients", "asc", Row(1, "a") with { ClientCount = 5 }, Row(2, "b") with { ClientCount = 0 }));
        Assert.Equal([1, 2], Sorted("clients", "desc", Row(1, "a") with { ClientCount = 5 }, Row(2, "b") with { ClientCount = 0 }));
        Assert.Equal([2, 1], Sorted("roster", "asc", Row(1, "a") with { RouteCount = 3 }, Row(2, "b") with { RouteCount = 1 }));
        Assert.Equal([1, 2], Sorted("roster", "desc", Row(1, "a") with { RouteCount = 3 }, Row(2, "b") with { RouteCount = 1 }));
        Assert.Equal([2, 1], Sorted("active", "asc", Row(1, "a"), Row(2, "b") with { IsActive = false }));
        Assert.Equal([1, 2], Sorted("active", "desc", Row(1, "a"), Row(2, "b") with { IsActive = false }));
        Assert.Equal([2, 1], Sorted("autobook", "asc", Row(1, "a") with { AutoBook = true }, Row(2, "b") with { AutoBook = false }));
        Assert.Equal([1, 2], Sorted("autobook", "desc", Row(1, "a") with { AutoBook = true }, Row(2, "b") with { AutoBook = false }));
    }

    // The row shows a null AutoBook as off, so null sorts with off (then by
    // name), not last as a blank.
    [Fact]
    public void Autobook_null_sorts_as_off()
    {
        ScheduleGroupSummaryDto[] rows =
            [Row(1, "a") with { AutoBook = null }, Row(2, "b") with { AutoBook = true }, Row(3, "c") with { AutoBook = false }];
        Assert.Equal([1, 3, 2], Sorted("autobook", "asc", rows));
        Assert.Equal([2, 1, 3], Sorted("autobook", "desc", rows));
    }

    [Fact]
    public void No_sort_keeps_the_order_given()
    {
        Assert.Equal([3, 1, 2], Sorted(null!, null!, Row(3, "c"), Row(1, "a"), Row(2, "b")));
    }

    // ─── The endpoint ───────────────────────────────────────────────────

    private static SchedulesV2Controller NewController()
    {
        var opts = ControllerTestHarness.NewOptions();
        var factory = ControllerTestHarness.Factory(opts);
        using (var seed = ControllerTestHarness.Context(opts))
        {
            seed.TblBulkRegions.Add(new TblBulkRegion { BulkRegionId = 1, Name = "Auckland" });
            (int Id, string Name)[] rows = [(1, "Charlie run"), (2, "alpha run"), (3, "Bravo run"), (4, "Delta run")];
            foreach (var (id, name) in rows)
            {
                seed.BulkRunScheduleHeaders.Add(new BulkRunScheduleHeader
                {
                    ScheduleId = id, Name = name, IsDefault = id != 3, IsActive = true,
                    CreatedUtc = DateTime.UtcNow, CreatedBy = "seed"
                });
                seed.TblBulkRunSchedules.Add(new TblBulkRunSchedule
                {
                    Name = name, ScheduleId = id, DayOfWeek = 1, Region = 1,
                    StartTime = TimeSpan.Parse("08:00"), EndTime = TimeSpan.Parse("17:00"), MaxJobs = 100
                });
            }

            // Bravo is shared with two clients; Charlie and Delta each carry a client override.
            seed.TucClients.Add(new TucClient { UcclId = 41, UcclCode = "ZED", UcclName = "Zed Freight", UcclActive = true });
            seed.TucClients.Add(new TucClient { UcclId = 42, UcclCode = "ACME", UcclName = "Acme Medical", UcclActive = true });
            seed.ScheduleClients.Add(new ScheduleClient { ScheduleId = 3, ClientId = 41, CreatedUtc = DateTime.UtcNow, CreatedBy = "seed" });
            seed.ScheduleClients.Add(new ScheduleClient { ScheduleId = 3, ClientId = 42, CreatedUtc = DateTime.UtcNow, CreatedBy = "seed" });
            foreach (var id in new[] { 1, 4 })
            {
                seed.BulkRunScheduleOverrides.Add(new BulkRunScheduleOverride
                {
                    ScheduleId = id, ClientId = 41, Scope = BulkRunScheduleOverride.ScopeSchedule, CutoffDay = 5, CutoffTime = TimeSpan.Parse("13:00"),
                    CreatedUtc = DateTime.UtcNow, CreatedBy = "seed"
                });
            }

            seed.SaveChanges();
        }

        var accessor = new HttpContextAccessor();
        var cache = new TenantScopedCache(new MemoryCache(new MemoryCacheOptions()), accessor);
        var svc = new ScheduleService(factory, NullLogger<ScheduleService>.Instance, cache,
            Substitute.For<IScheduleConverter>(), accessor);
        return new SchedulesV2Controller(svc, new ScheduleOverrideService(factory, NullLogger<ScheduleOverrideService>.Instance));
    }

    private static (JsonElement[] Rows, int Total) Read(IActionResult result)
    {
        var ok = Assert.IsType<OkObjectResult>(result);
        var doc = JsonDocument.Parse(JsonSerializer.Serialize(ok.Value));
        var r = doc.RootElement.GetProperty("response");
        return ([.. r.GetProperty("rows").EnumerateArray()], r.GetProperty("total").GetInt32());
    }

    private static string[] Names((JsonElement[] Rows, int Total) page) =>
        [.. page.Rows.Select(x => x.GetProperty("Name").GetString()!)];

    [Fact]
    public async Task Sort_runs_on_the_whole_set_before_paging()
    {
        var c = NewController();
        var page1 = Read(await c.List(sort: "name", dir: "desc", page: 1, pageSize: 2));
        Assert.Equal(4, page1.Total);
        Assert.Equal(["Bravo run", "alpha run"], Names(page1));
    }

    [Theory]
    [InlineData("colour", null)]
    [InlineData("name", "up")]
    [InlineData(null, "sideways")]
    public async Task An_unknown_sort_or_dir_is_refused_with_a_plain_message(string? sort, string? dir)
    {
        var bad = Assert.IsType<BadRequestObjectResult>(await NewController().List(sort: sort, dir: dir));
        Assert.Contains("must be", JsonSerializer.Serialize(bad.Value));
    }

    [Fact]
    public async Task Type_overrides_counts_only_schedules_with_a_client_override()
    {
        var c = NewController();
        var page0 = Read(await c.List(type: "overrides", sort: "name", pageSize: 1));
        Assert.Equal(2, page0.Total);
        Assert.Equal(["Charlie run"], Names(page0));
    }

    [Fact]
    public async Task Search_finds_a_schedule_by_linked_client_name_word()
    {
        var c = NewController();
        Assert.Equal(["Bravo run"], Names(Read(await c.List(q: "medical run"))));
        Assert.Empty(Read(await c.List(q: "medical charlie")).Rows);
    }

    [Fact]
    public async Task Page_rows_list_every_linked_client_by_code()
    {
        var c = NewController();
        var bravo = Read(await c.List(q: "bravo")).Rows.Single();
        var codes = bravo.GetProperty("LinkedClients").EnumerateArray()
            .Select(x => x.GetProperty("Code").GetString()).ToArray();
        Assert.Equal(["ACME", "ZED"], codes);
        Assert.Equal("Acme Medical", bravo.GetProperty("LinkedClients")[0].GetProperty("Name").GetString());

        // A schedule with no links sends an empty list, not null.
        var alpha = Read(await c.List(q: "alpha")).Rows.Single();
        Assert.Equal(0, alpha.GetProperty("LinkedClients").GetArrayLength());
    }

    [Fact]
    public async Task A_bundle_names_the_same_clients_its_count_counts_by_name()
    {
        var opts = ControllerTestHarness.NewOptions();
        await using (var seed = ControllerTestHarness.Context(opts))
        {
            foreach (var (id, isDefault) in new[] { (10, false), (11, false), (12, true) })
            {
                seed.BulkRunScheduleHeaders.Add(new BulkRunScheduleHeader
                {
                    ScheduleId = id, Name = "S" + id, IsDefault = isDefault, IsActive = true, CreatedUtc = DateTime.UtcNow, CreatedBy = "seed"
                });
                seed.BulkRunScheduleBundleMembers.Add(new BulkRunScheduleBundleMember { BundleId = 5, ScheduleId = id });
            }

            seed.BulkRunScheduleBundles.Add(new BulkRunScheduleBundle
            {
                BundleId = 5, Name = "B", IsActive = true, CreatedUtc = DateTime.UtcNow, CreatedBy = "seed"
            });
            seed.TucClients.Add(new TucClient { UcclId = 41, UcclCode = "ZED", UcclName = "Zed Freight", UcclActive = true });
            seed.TucClients.Add(new TucClient { UcclId = 42, UcclCode = "ACME", UcclName = "Acme Medical", UcclActive = true });
            seed.TucClients.Add(new TucClient { UcclId = 43, UcclCode = "OLD", UcclName = "On a default", UcclActive = true });
            // 41 on two members counts once; 43 sits on the default member, which the count skips.
            seed.ScheduleClients.Add(new ScheduleClient { ScheduleId = 10, ClientId = 41, CreatedUtc = DateTime.UtcNow, CreatedBy = "seed" });
            seed.ScheduleClients.Add(new ScheduleClient { ScheduleId = 11, ClientId = 41, CreatedUtc = DateTime.UtcNow, CreatedBy = "seed" });
            seed.ScheduleClients.Add(new ScheduleClient { ScheduleId = 11, ClientId = 42, CreatedUtc = DateTime.UtcNow, CreatedBy = "seed" });
            seed.ScheduleClients.Add(new ScheduleClient { ScheduleId = 12, ClientId = 43, CreatedUtc = DateTime.UtcNow, CreatedBy = "seed" });
            await seed.SaveChangesAsync(TestContext.Current.CancellationToken);
        }

        var accessor = new HttpContextAccessor();
        var svc = new ScheduleService(ControllerTestHarness.Factory(opts), NullLogger<ScheduleService>.Instance,
            new TenantScopedCache(new MemoryCache(new MemoryCacheOptions()), accessor),
            Substitute.For<IScheduleConverter>(), accessor);

        var bundle = Assert.Single(await svc.ListScheduleBundlesAsync());
        Assert.Equal(bundle.ClientCount, bundle.Clients.Length);
        Assert.Equal(["Acme Medical", "Zed Freight"], bundle.Clients.Select(x => x.Name));
    }
}
