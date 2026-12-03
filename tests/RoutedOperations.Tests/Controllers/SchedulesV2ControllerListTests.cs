using System.Text.Json;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Caching.Memory;
using Microsoft.Extensions.Logging.Abstractions;
using RoutedOperations.API.Controllers;
using RoutedOperations.Core.Application.Services.Schedule;
using RoutedOperations.Core.Application.Utilities;
using RoutedOperations.Core.Domain;
using RoutedOperations.Core.Domain.Despatch;

namespace RoutedOperations.Tests.Controllers;

/// <summary>
/// GET /api/v2/schedules (SchedulesV2Controller.List) end to end over a real
/// ScheduleService on InMemory EF: type bucket, search, depot filter, client
/// view-as resolution and server-side paging. The pure predicates are covered
/// in SchedulesV2ListFilterTests; this proves they are wired in the right
/// order (filter, then count, then page).
/// </summary>
public class SchedulesV2ControllerListTests
{
    private const int Alpha = 1;    // default, depot "Hamilton Depot", region Auckland
    private const int Bravo = 2;    // shared, region Wellington, linked to client 200
    private const int Charlie = 3;  // clone override of Alpha (BaseScheduleId = 1)
    private const int Delta = 4;    // default, region Auckland, linked to client 100 (ACME)
    private const int Echo = 5;     // shared, region Wellington, legacy code "ZED"

    private static SchedulesV2Controller NewController() => NewController(out _);

    private static SchedulesV2Controller NewController(out DbContextOptions<DespatchContext> opts)
    {
        opts = ControllerTestHarness.NewOptions();
        var factory = ControllerTestHarness.Factory(opts);
        using (var seed = ControllerTestHarness.Context(opts))
        {
            seed.TblBulkRegions.Add(new TblBulkRegion { BulkRegionId = 1, Name = "Auckland" });
            seed.TblBulkRegions.Add(new TblBulkRegion { BulkRegionId = 2, Name = "Wellington" });
            seed.TblBulkRegions.Add(new TblBulkRegion { BulkRegionId = 10, Name = "Hamilton Depot" });
            seed.TucClients.Add(new TucClient { UcclId = 100, UcclCode = "ACME", UcclName = "Acme Ltd" });
            seed.TucClients.Add(new TucClient { UcclId = 200, UcclCode = "BETA", UcclName = "Beta Ltd" });
            seed.TucClients.Add(new TucClient { UcclId = 300, UcclCode = "ZED", UcclName = "Zed Ltd" });

            Header(seed, Alpha, "Alpha", isDefault: true);
            Header(seed, Bravo, "Bravo", isDefault: false);
            Header(seed, Charlie, "Charlie", isDefault: false, baseId: Alpha);
            Header(seed, Delta, "Delta", isDefault: true);
            Header(seed, Echo, "Echo", isDefault: false, legacyClientId: 300);

            Day(seed, Alpha, region: 1, depot: 10);
            Day(seed, Bravo, region: 2);
            Day(seed, Charlie, region: 1);
            Day(seed, Delta, region: 1);
            Day(seed, Echo, region: 2);

            seed.ScheduleClients.Add(new ScheduleClient { ScheduleId = Delta, ClientId = 100, CreatedUtc = DateTime.UtcNow, CreatedBy = "seed" });
            seed.ScheduleClients.Add(new ScheduleClient { ScheduleId = Bravo, ClientId = 200, CreatedUtc = DateTime.UtcNow, CreatedBy = "seed" });
            seed.SaveChanges();
        }

        var accessor = new HttpContextAccessor();
        var cache = new TenantScopedCache(new MemoryCache(new MemoryCacheOptions()), accessor);
        var svc = new ScheduleService(factory, NullLogger<ScheduleService>.Instance, cache,
            Substitute.For<IScheduleConverter>(), accessor);
        var overrides = new ScheduleOverrideService(factory, NullLogger<ScheduleOverrideService>.Instance);
        return new SchedulesV2Controller(svc, overrides);
    }

    private static void Header(DynamicDespatchDbContext c, int id, string name, bool isDefault, int? baseId = null, int? legacyClientId = null) =>
        c.BulkRunScheduleHeaders.Add(new BulkRunScheduleHeader
        {
            ScheduleId = id,
            Name = name,
            IsDefault = isDefault,
            IsActive = true,
            BaseScheduleId = baseId,
            LegacyClientId = legacyClientId,
            CreatedUtc = DateTime.UtcNow,
            CreatedBy = "seed",
        });

    private static void Day(DynamicDespatchDbContext c, int scheduleId, int region, int? depot = null)
    {
        c.TblBulkRunSchedules.Add(new TblBulkRunSchedule
        {
            Name = "row" + scheduleId,
            ScheduleId = scheduleId,
            DayOfWeek = 1,
            Region = region,
            PickupDepotId = depot,
            StartTime = TimeSpan.Parse("08:00"),
            EndTime = TimeSpan.Parse("17:00"),
            MaxJobs = 100,
        });
    }

    private sealed record Page(string[] Names, int Total, int PageNo, int PageSize);

    private static Page Read(IActionResult result)
    {
        var ok = Assert.IsType<OkObjectResult>(result);
        using var doc = JsonDocument.Parse(JsonSerializer.Serialize(ok.Value));
        var r = doc.RootElement.GetProperty("response");
        var names = r.GetProperty("rows").EnumerateArray()
            .Select(x => x.GetProperty("Name").GetString()!).ToArray();
        return new Page(names, r.GetProperty("total").GetInt32(),
            r.GetProperty("page").GetInt32(), r.GetProperty("pageSize").GetInt32());
    }

    [Fact]
    public async Task Default_returns_every_live_header_sorted_by_name_unpaged()
    {
        var page = Read(await NewController().List());

        Assert.Equal(new[] { "Alpha", "Bravo", "Charlie", "Delta", "Echo" }, page.Names.OrderBy(n => n));
        Assert.Equal(5, page.Total);
        Assert.Equal(0, page.PageSize);
    }

    [Theory]
    [InlineData("default", new[] { "Alpha", "Delta" })]
    [InlineData("DEFAULT", new[] { "Alpha", "Delta" })]
    [InlineData("shared", new[] { "Bravo", "Echo" })]
    [InlineData("override", new[] { "Charlie" })]
    [InlineData("all", new[] { "Alpha", "Bravo", "Charlie", "Delta", "Echo" })]
    [InlineData("nonsense", new[] { "Alpha", "Bravo", "Charlie", "Delta", "Echo" })]
    public async Task Type_filter_buckets_by_default_flag_and_base_schedule(string type, string[] expected)
    {
        var page = Read(await NewController().List(type: type));

        Assert.Equal(expected, page.Names.OrderBy(n => n));
        Assert.Equal(expected.Length, page.Total);
    }

    [Fact]
    public async Task Search_matches_name_legacy_code_and_linked_client_code()
    {
        var c = NewController();

        Assert.Equal(new[] { "Charlie" }, Read(await c.List(q: "  charl ")).Names);
        Assert.Equal(new[] { "Echo" }, Read(await c.List(q: "zed")).Names);
        // ACME is linked to Delta through tblScheduleClient, not by name.
        Assert.Equal(new[] { "Delta" }, Read(await c.List(q: "acme")).Names);
        Assert.Empty(Read(await c.List(q: "nothing-matches")).Names);
    }

    // SP1 review S1: on NZ staging most header ids are also the day-row id of
    // a different schedule, so "type 2746 and the schedule is the only result"
    // only holds if a header id wins over a day-row id.

    private static SchedulesV2Controller NewControllerWithDayRows(params (int DayRowId, int Owner)[] rows)
    {
        var c = NewController(out var opts);
        using var seed = ControllerTestHarness.Context(opts);
        foreach (var (dayRowId, owner) in rows)
            seed.TblBulkRunScheduleDays.Add(new TblBulkRunScheduleDay { BulkRunScheduleId = dayRowId, ScheduleId = owner, DayOfWeek = 1 });
        seed.SaveChanges();
        return c;
    }

    [Fact]
    public async Task An_id_that_is_a_header_finds_only_that_header_even_when_a_day_row_shares_it()
    {
        // Day row 2 belongs to Echo, and Bravo's header id is 2.
        var c = NewControllerWithDayRows((Bravo, Echo));

        Assert.Equal(new[] { "Bravo" }, Read(await c.List(q: "2")).Names);
        Assert.Equal(new[] { "Bravo" }, Read(await c.List(q: "#2")).Names);
    }

    [Fact]
    public async Task An_id_with_no_header_finds_the_schedule_owning_that_day_row()
    {
        var c = NewControllerWithDayRows((2746, Echo));

        Assert.Equal(new[] { "Echo" }, Read(await c.List(q: "#2746")).Names);
    }

    [Fact]
    public async Task Whitespace_search_is_ignored()
    {
        Assert.Equal(5, Read(await NewController().List(q: "   ")).Total);
    }

    [Fact]
    public async Task Depot_filter_matches_origin_depot_or_region_name_case_insensitively()
    {
        var c = NewController();

        Assert.Equal(new[] { "Alpha" }, Read(await c.List(depots: "hamilton depot")).Names);
        Assert.Equal(new[] { "Bravo", "Echo" }, Read(await c.List(depots: "Wellington")).Names.OrderBy(n => n));
        var both = Read(await c.List(depots: "Hamilton Depot|Wellington"));
        Assert.Equal(new[] { "Alpha", "Bravo", "Echo" }, both.Names.OrderBy(n => n));
        Assert.Equal(3, both.Total);
    }

    [Fact]
    public async Task Filters_combine_before_counting()
    {
        // default AND Auckland region: Alpha, Delta; then name search narrows to Delta.
        var page = Read(await NewController().List(type: "default", depots: "Auckland", q: "delt"));

        Assert.Equal(new[] { "Delta" }, page.Names);
        Assert.Equal(1, page.Total);
    }

    [Fact]
    public async Task Paging_slices_after_filtering_and_reports_the_unpaged_total()
    {
        var c = NewController();
        var all = Read(await c.List()).Names;

        var p0 = Read(await c.List(page: 0, pageSize: 2));
        var p1 = Read(await c.List(page: 1, pageSize: 2));
        var p2 = Read(await c.List(page: 2, pageSize: 2));
        var beyond = Read(await c.List(page: 9, pageSize: 2));

        Assert.Equal(all.Take(2), p0.Names);
        Assert.Equal(all.Skip(2).Take(2), p1.Names);
        Assert.Equal(all.Skip(4), p2.Names);
        Assert.Empty(beyond.Names);
        Assert.All(new[] { p0, p1, p2, beyond }, p => Assert.Equal(5, p.Total));
        Assert.Equal(1, p1.PageNo);
        Assert.Equal(2, p1.PageSize);
    }

    [Fact]
    public async Task Negative_page_is_clamped_to_zero()
    {
        var page = Read(await NewController().List(page: -3, pageSize: 2));

        Assert.Equal(0, page.PageNo);
        Assert.Equal(2, page.Names.Length);
    }

    [Fact]
    public async Task Single_client_view_is_its_linked_schedules_plus_every_default()
    {
        // Client 200 is linked to Bravo; Alpha and Delta are defaults everyone sees.
        var page = Read(await NewController().List(clientId: 200));

        Assert.Equal(new[] { "Alpha", "Bravo", "Delta" }, page.Names);
    }

    [Fact]
    public async Task Client_without_links_falls_back_to_default_schedules()
    {
        var page = Read(await NewController().List(clientId: 999));

        Assert.Equal(new[] { "Alpha", "Delta" }, page.Names.OrderBy(n => n));
    }

    [Fact]
    public async Task Zero_client_id_is_treated_as_no_client()
    {
        Assert.Equal(5, Read(await NewController().List(clientId: 0)).Total);
    }

    [Fact]
    public async Task Multiple_clients_union_their_schedules_sorted_by_name_and_deduplicated()
    {
        // 100 -> Delta + defaults, 200 -> Bravo + defaults; repeated and garbage ids are dropped.
        var page = Read(await NewController().List(clientIds: "200, 100,100,abc,0,-4"));

        Assert.Equal(new[] { "Alpha", "Bravo", "Delta" }, page.Names);
        Assert.Equal(3, page.Total);
    }

    [Fact]
    public async Task Client_ids_take_precedence_over_single_client_id()
    {
        // clientId=100 alone would give Alpha+Delta; clientIds=200 wins and adds Bravo.
        var page = Read(await NewController().List(clientId: 100, clientIds: "200"));

        Assert.Equal(new[] { "Alpha", "Bravo", "Delta" }, page.Names);
    }

    [Fact]
    public async Task Garbage_only_client_ids_fall_through_to_the_full_live_set()
    {
        Assert.Equal(5, Read(await NewController().List(clientIds: "x,0")).Total);
    }
}
