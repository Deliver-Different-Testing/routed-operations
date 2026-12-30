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
/// BE1 list filters on GET /api/v2/schedules. The new page hides inactive
/// schedules by default, so the filter must run on the server BEFORE total
/// and paging: filtering one page in the browser would show a short page and
/// a total that counts rows the operator cannot see. Existing callers do not
/// send active, so a missing active must return exactly what it did before.
/// Also the * wildcard in q and the client-group picker read.
/// </summary>
public class SchedulesV2ListActiveSpeedWildcardTests
{
    // name, active, speed
    private static readonly (int Id, string Name, bool Active, int Speed)[] Rows =
    [
        (1, "Pre 8am Medical", true, 10),
        (2, "Pre 10am Medical", false, 10),
        (3, "Overnight Freight", true, 20),
        (4, "Same Day Medical", true, 20),
        (5, "Pre*Star Literal", false, 30),
        (6, "Weekend Parcel", true, 30),
    ];

    private static SchedulesV2Controller NewController()
    {
        var opts = ControllerTestHarness.NewOptions();
        var factory = ControllerTestHarness.Factory(opts);
        using (var seed = ControllerTestHarness.Context(opts))
        {
            seed.TblBulkRegions.Add(new TblBulkRegion { BulkRegionId = 1, Name = "Auckland" });
            foreach (var r in Rows)
            {
                seed.BulkRunScheduleHeaders.Add(new BulkRunScheduleHeader
                {
                    ScheduleId = r.Id, Name = r.Name, IsDefault = true, IsActive = r.Active,
                    CreatedUtc = DateTime.UtcNow, CreatedBy = "seed"
                });
                seed.TblBulkRunSchedules.Add(new TblBulkRunSchedule
                {
                    Name = r.Name, ScheduleId = r.Id, DayOfWeek = 1, Region = 1, SpeedId = r.Speed,
                    StartTime = TimeSpan.Parse("08:00"), EndTime = TimeSpan.Parse("17:00"), MaxJobs = 100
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

    private static (string[] Names, int Total) Read(IActionResult result)
    {
        var ok = Assert.IsType<OkObjectResult>(result);
        using var doc = JsonDocument.Parse(JsonSerializer.Serialize(ok.Value));
        var r = doc.RootElement.GetProperty("response");
        return ([.. r.GetProperty("rows").EnumerateArray().Select(x => x.GetProperty("Name").GetString()!)],
            r.GetProperty("total").GetInt32());
    }

    [Fact]
    public async Task Missing_active_returns_the_same_rows_as_active_all()
    {
        var c = NewController();
        var missing = Read(await c.List());
        var all = Read(await c.List(active: "all"));

        Assert.Equal(6, missing.Total);
        Assert.Equal(missing.Names, all.Names);
    }

    [Fact]
    public async Task Active_filter_runs_before_total_and_paging()
    {
        var c = NewController();

        // 4 active; page 1 of size 3 holds the 4th, and the total says 4.
        var page1 = Read(await c.List(active: "active", page: 1, pageSize: 3));
        Assert.Equal(4, page1.Total);
        Assert.Equal(["Weekend Parcel"], page1.Names);

        var inactive = Read(await c.List(active: "INACTIVE"));
        Assert.Equal(2, inactive.Total);
        Assert.Equal(["Pre 10am Medical", "Pre*Star Literal"], inactive.Names.Order(StringComparer.Ordinal));
    }

    [Fact]
    public async Task An_unknown_active_value_is_refused_not_ignored()
    {
        Assert.IsType<BadRequestObjectResult>(await NewController().List(active: "yes"));
    }

    [Fact]
    public async Task SpeedIds_filters_before_paging_and_combines_with_active()
    {
        var c = NewController();

        var speeds = Read(await c.List(speedIds: "10, 30,x", pageSize: 2));
        Assert.Equal(4, speeds.Total);
        Assert.Equal(2, speeds.Names.Length);

        var both = Read(await c.List(active: "active", speedIds: "10,30"));
        Assert.Equal(["Pre 8am Medical", "Weekend Parcel"], both.Names);
    }

    [Fact]
    public async Task Wildcard_q_finds_pieces_in_order_any_case()
    {
        var c = NewController();

        Assert.Equal(["Pre 10am Medical", "Pre 8am Medical"], Read(await c.List(q: "pre*med")).Names.Order());
        Assert.Equal(["Pre 8am Medical"], Read(await c.List(q: "PRE*8*MED")).Names);
        Assert.Empty(Read(await c.List(q: "med*pre")).Names);
    }

    [Fact]
    public async Task A_q_of_only_stars_is_no_search()
    {
        var c = NewController();
        Assert.Equal(6, Read(await c.List(q: "*")).Total);
        Assert.Equal(6, Read(await c.List(q: " ** ")).Total);
    }

    [Fact]
    public async Task Without_a_star_q_is_the_old_substring_search()
    {
        var c = NewController();
        Assert.Equal(3, Read(await c.List(q: "medical")).Total);
        // "3" is an id needle, exact, as before.
        Assert.Equal(["Overnight Freight"], Read(await c.List(q: "3")).Names);
    }

    // ─── WildcardMatcher, the shared rule ───────────────────────────────

    [Theory]
    [InlineData("Pre 8am Medical", "pre*med", true)]
    [InlineData("Pre 8am Medical", "*medical", true)]
    [InlineData("Pre 8am Medical", "pre*", true)]
    [InlineData("Pre 8am Medical", "med*pre", false)]
    [InlineData("Pre 8am Medical", "pre**med", true)]
    [InlineData("Pre 8am Medical", "8am", true)]
    [InlineData("a.b", "a*.b", true)]       // . is literal, not regex any-char
    [InlineData("axb", "a*.b", false)]
    [InlineData("a(b", "a*(b", true)]       // ( is literal, would break a regex
    [InlineData("pre premed", "pre*med", true)]
    [InlineData(null, "pre*med", false)]
    public void Matches_is_literal_apart_from_star(string? text, string needle, bool expected)
    {
        Assert.Equal(expected, WildcardMatcher.Matches(text, needle));
    }

    [Fact]
    public void Matches_without_a_star_is_ordinal_ignore_case_contains()
    {
        Assert.True(WildcardMatcher.Matches("Morning Delivery", "NING del"));
        Assert.False(WildcardMatcher.Matches("Morning Delivery", "ning  del"));
    }

    [Fact]
    public void A_long_needle_against_a_long_text_stays_linear()
    {
        // The classic catastrophic-backtracking shape for a naive regex.
        var text = new string('a', 20000);
        var needle = string.Concat(Enumerable.Repeat("a*", 200)) + "b";
        var sw = System.Diagnostics.Stopwatch.StartNew();
        Assert.False(WildcardMatcher.Matches(text, needle));
        Assert.True(sw.ElapsedMilliseconds < 500);
    }

    [Theory]
    [InlineData("pre*med", "%pre%med%")]
    [InlineData("50%*off", "%50\\%%off%")]
    [InlineData("a_b*[x]", "%a\\_b%\\[x]%")]
    public void Like_pattern_escapes_like_wildcards(string needle, string expected)
    {
        Assert.Equal(expected, WildcardMatcher.ToLikePattern(needle));
    }

    // ─── Client groups ──────────────────────────────────────────────────

    [Fact]
    public async Task Client_groups_are_named_by_their_head_and_list_only_active_members()
    {
        var opts = ControllerTestHarness.NewOptions();
        await using (var seed = ControllerTestHarness.Context(opts))
        {
            // Group 500 (head Acme): 500, 501 active, 502 inactive.
            seed.TucClients.Add(new TucClient { UcclId = 500, UcclCode = "ACME", UcclName = "Acme Group", UcclActive = true, UcclGroupId = 500 });
            seed.TucClients.Add(new TucClient { UcclId = 501, UcclCode = "ACME2", UcclName = "Acme North", UcclActive = true, UcclGroupId = 500 });
            seed.TucClients.Add(new TucClient { UcclId = 502, UcclCode = "ACME3", UcclName = "Acme Old", UcclActive = false, UcclGroupId = 500 });
            // A standalone client is the head of its own group of one: not a group.
            seed.TucClients.Add(new TucClient { UcclId = 600, UcclCode = "SOLO", UcclName = "Solo Ltd", UcclActive = true, UcclGroupId = 600 });
            // No head row: no name, left out.
            seed.TucClients.Add(new TucClient { UcclId = 701, UcclCode = "ORPH1", UcclName = "Orphan 1", UcclActive = true, UcclGroupId = 700 });
            seed.TucClients.Add(new TucClient { UcclId = 702, UcclCode = "ORPH2", UcclName = "Orphan 2", UcclActive = true, UcclGroupId = 700 });
            await seed.SaveChangesAsync(TestContext.Current.CancellationToken);
        }

        var accessor = new HttpContextAccessor();
        var svc = new ScheduleService(ControllerTestHarness.Factory(opts), NullLogger<ScheduleService>.Instance,
            new TenantScopedCache(new MemoryCache(new MemoryCacheOptions()), accessor),
            Substitute.For<IScheduleConverter>(), accessor);

        var group = Assert.Single(await svc.SearchClientGroupsAsync(null!));
        Assert.Equal(500, group.GroupId);
        Assert.Equal("Acme Group", group.Name);
        Assert.Equal("ACME", group.Code);
        Assert.Equal([500, 501], group.ClientIds);

        Assert.Single(await svc.SearchClientGroupsAsync("ac*group"));
        Assert.Empty(await svc.SearchClientGroupsAsync("solo"));
    }
}
