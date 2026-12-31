using System.Diagnostics;
using System.Security.Claims;
using System.Text.Json;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Data.SqlClient;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Caching.Memory;
using Microsoft.Extensions.Logging.Abstractions;
using RoutedOperations.API.Controllers;
using RoutedOperations.Core.Application.Services.Schedule;
using RoutedOperations.Core.Application.Services.Territory;
using RoutedOperations.Core.Application.Utilities;
using RoutedOperations.Core.Domain;

namespace RoutedOperations.Tests.Controllers;

/// <summary>
/// BE2 on a real SQL Server: the per-word LIKE union, the linked client and
/// bundle client lookups and the postcode group names must translate, which
/// InMemory cannot show. Read only, no writes.
///
/// Opt-in, skipped by default. Point RO_SQLSERVER_TEST_CONN at a LOCAL database
/// (Despatch_Urgent_Staging on localhost\MSSQL), never a tenant. The tests need
/// bundles and postcode groups to exist; DFRNT_SEED_CR has none, so two fail there.
/// </summary>
public class SchedulesV2ListSqlServerTests
{
    private static string Conn()
    {
        var conn = Environment.GetEnvironmentVariable("RO_SQLSERVER_TEST_CONN");
        if (string.IsNullOrWhiteSpace(conn))
            Assert.Skip("RO_SQLSERVER_TEST_CONN is not set; this test needs a local SQL Server.");
        var server = new SqlConnectionStringBuilder(conn).DataSource;
        if (!server.StartsWith("localhost", StringComparison.OrdinalIgnoreCase))
            throw new InvalidOperationException($"Refusing to run against non-local server '{server}'.");
        return conn!;
    }

    private static IDbContextFactory<DynamicDespatchDbContext> Factory(string conn)
    {
        var opts = new DbContextOptionsBuilder<DespatchContext>().UseSqlServer(conn).Options;
        var f = Substitute.For<IDbContextFactory<DynamicDespatchDbContext>>();
        f.CreateDbContext().Returns(_ => new DynamicDespatchDbContext(opts));
        f.CreateDbContextAsync(Arg.Any<CancellationToken>()).Returns(_ => Task.FromResult(new DynamicDespatchDbContext(opts)));
        return f;
    }

    private static ScheduleService Schedules(string conn)
    {
        var accessor = new HttpContextAccessor();
        return new ScheduleService(Factory(conn), NullLogger<ScheduleService>.Instance,
            new TenantScopedCache(new MemoryCache(new MemoryCacheOptions()), accessor),
            Substitute.For<IScheduleConverter>(), accessor);
    }

    private static void Log(string line) => TestContext.Current.TestOutputHelper?.WriteLine(line);

    [Fact]
    public async Task Client_word_search_and_linked_clients_translate()
    {
        var conn = Conn();
        var svc = Schedules(conn);

        var hits = await svc.ScheduleIdsLinkedToClientWordsAsync(["a", "50%", "x_y", "ac*e", "[z]"]);
        // A seeded tenant has clients with an "a"; "ac*e" can only narrow that.
        Assert.NotEmpty(hits["a"]);
        Assert.Subset(hits["a"], hits["ac*e"]);

        var ids = hits["a"].Take(200).ToList();
        var linked = await svc.LinkedClientsForAsync(ids);
        Log($"client word 'a' -> {hits["a"].Count} schedules; linked clients for {ids.Count} -> {linked.Values.Sum(v => v.Length)} rows");
        // Every schedule found through a client must list at least one client.
        Assert.NotEmpty(ids);
        Assert.All(ids, id => Assert.NotEmpty(linked[id]));
    }

    [Fact]
    public async Task Bundle_clients_match_the_count()
    {
        var bundles = await Schedules(Conn()).ListScheduleBundlesAsync();
        Log($"bundles: {bundles.Count}");
        Assert.NotEmpty(bundles);
        Assert.All(bundles, b => Assert.Equal(b.ClientCount, b.Clients.Length));
    }

    [Fact]
    public async Task List_search_sort_and_overrides_run_on_the_real_summary()
    {
        var factory = Factory(Conn());
        var accessor = new HttpContextAccessor();
        var svc = new ScheduleService(factory, NullLogger<ScheduleService>.Instance,
            new TenantScopedCache(new MemoryCache(new MemoryCacheOptions()), accessor),
            Substitute.For<IScheduleConverter>(), accessor);
        var c = new SchedulesV2Controller(svc, new ScheduleOverrideService(factory, NullLogger<ScheduleOverrideService>.Instance));

        foreach (var key in ScheduleListSort.Keys)
        {
            foreach (var dir in new[] { "asc", "desc" })
            {
                Assert.IsType<OkObjectResult>(await c.List(sort: key, dir: dir, pageSize: 50));
            }
        }

        var sw = Stopwatch.StartNew();
        var words = Total(await c.List(q: "a e", pageSize: 50));
        Log($"q='a e' -> {words} rows in {sw.ElapsedMilliseconds} ms");
        var overrides = Total(await c.List(type: "overrides", pageSize: 50));
        Log($"type=overrides -> {overrides}");
        Assert.True(Total(await c.List(q: "a", pageSize: 50)) >= words);
    }

    private static int Total(IActionResult result)
    {
        var ok = Assert.IsType<OkObjectResult>(result);
        using var doc = JsonDocument.Parse(JsonSerializer.Serialize(ok.Value));
        return doc.RootElement.GetProperty("response").GetProperty("total").GetInt32();
    }

    [Fact]
    public async Task Postcode_group_names_translate_and_report_size()
    {
        var conn = Conn();
        var isUs = new SqlConnectionStringBuilder(conn).InitialCatalog.Contains("DFRNT", StringComparison.OrdinalIgnoreCase);
        var accessor = Substitute.For<IHttpContextAccessor>();
        accessor.HttpContext.Returns(new DefaultHttpContext
        {
            User = new ClaimsPrincipal(new ClaimsIdentity(
            [
                new Claim("CountryCode", isUs ? "US" : "NZ"),
                new Claim("CurrentTenantID", "1")
            ]))
        });
        var territory = new TerritoryService(Factory(conn), accessor);

        await territory.GetPostcodeGroupsAsync(); // warm up
        var sw = Stopwatch.StartNew();
        var groups = await territory.GetPostcodeGroupsAsync();
        var ms = sw.ElapsedMilliseconds;

        var with = JsonSerializer.Serialize(groups).Length;
        var without = JsonSerializer.Serialize(groups.Select(g => g with { DeliveryScheduleNames = null, PickupScheduleNames = null })).Length;
        Log($"postcode groups: {groups.Count} in {ms} ms; json {without} chars without names, {with} with");

        Assert.NotEmpty(groups);
        Assert.All(groups, g =>
        {
            Assert.True(g.DeliveryScheduleNames.Length <= g.DeliveryScheduleCount);
            Assert.True(g.PickupScheduleNames.Length <= g.PickupScheduleCount);
            Assert.Equal(g.DeliveryScheduleCount > 0, g.DeliveryScheduleNames.Length > 0);
        });
    }
}
