using Microsoft.AspNetCore.Http;
using Microsoft.EntityFrameworkCore;
using RoutedOperations.Core.Application.Services.BulkImport;
using RoutedOperations.Core.Application.Services.Routing;
using RoutedOperations.Core.Domain;
using RoutedOperations.Infrastructure;

namespace RoutedOperations.Tests.Services.BulkImport;

/// <summary>
/// US spec M1 real-call proof: the 23 named parameters and the keyless result
/// mapping only meet a real DD_stpGetExceleratorRates on SQL Server, so the
/// InMemory suite cannot catch a renamed parameter or a column type mismatch.
/// Runs the production GetExceleratorRatesAsync as InternetUser (the login the
/// app uses), which also proves grant 20261130160000 is in place.
///
/// Opt-in and skipped by default (CI has no SQL Server). LOCAL US database only:
///   RO_SQLSERVER_TEST_CONN_US e.g. Server=localhost\MSSQL;Database=DFRNT_SEED_CR;Trusted_Connection=True;TrustServerCertificate=True
/// The proc only reads; nothing is written.
/// </summary>
public class BulkImportUsRatingSqlServerTests
{
    private sealed class FakeHttpClientFactory : IHttpClientFactory
    {
        public HttpClient CreateClient(string name) => new();
    }

    private sealed class Svc : BulkImportServiceV2
    {
        public Svc(DbContextOptions<DespatchContext> opts, IHttpContextAccessor accessor)
            : base(BulkImportTestHarness.Factory(opts), new FakeHttpClientFactory(), accessor,
                new AddressService(BulkImportTestHarness.Factory(opts), accessor,
                    new HereGeocodeService(new HttpClient(), new AppSettings { HereMapsApiKey = string.Empty }),
                    BulkImportTestHarness.Cache(accessor), new BulkClientScope(accessor)),
                new BulkClientScope(accessor), Substitute.For<IBulkTruckPreflight>(), Substitute.For<IBulkTruckInserter>(), Substitute.For<IBulkP2PItemInserter>())
        { }

        public DbContext Db => Context;
        public Task<IReadOnlyList<ExceleratorRateRow>> Rates(ExceleratorRateRequest r) => GetExceleratorRatesAsync(r);
    }

    [Fact]
    public async Task The_booking_page_rate_proc_runs_as_InternetUser_and_maps_to_ExceleratorRateRow()
    {
        var conn = Environment.GetEnvironmentVariable("RO_SQLSERVER_TEST_CONN_US");
        if (string.IsNullOrWhiteSpace(conn))
            Assert.Skip("RO_SQLSERVER_TEST_CONN_US is not set; this test needs a local SQL Server.");
        if (!conn!.Contains("localhost", StringComparison.OrdinalIgnoreCase))
            Assert.Skip("Local databases only.");

        var opts = new DbContextOptionsBuilder<DespatchContext>().UseSqlServer(conn).Options;
        var svc = new Svc(opts, BulkImportTestHarness.Accessor("US"));
        await svc.Db.Database.OpenConnectionAsync(TestContext.Current.CancellationToken);
        await svc.Db.Database.ExecuteSqlRawAsync("EXECUTE AS USER = 'InternetUser'", TestContext.Current.CancellationToken);
        try
        {
            // Client 1, Reno NV 89501 to Mission Viejo CA 92656, 480 miles, 1 unit of 4 lb.
            var rows = await svc.Rates(new ExceleratorRateRequest(
                ClientId: 1, FromZipCode: 89501, FromState: "Nevada", FromLat: 39.5287m, FromLong: -119.8176m,
                ToZipCode: 92656, ToState: "California", ToLat: 33.5874m, ToLong: -117.7269m,
                TotalDistance: 480m, TotalWeight: 4m, Quantity: 1, Cubic: 0m,
                DateTime: new DateTime(2026, 12, 1, 9, 0, 0), VehicleSizeId: 1, CubicList: "0"));

            foreach (var r in rows)
                TestContext.Current.SendDiagnosticMessage($"JobTypeID={r.JobTypeID} Name={r.Name} Rate={r.Rate} Availability={r.Availability}");
            var user = (await svc.Db.Database.SqlQueryRaw<string>("SELECT USER_NAME() AS [Value]").ToListAsync(TestContext.Current.CancellationToken)).Single();
            TestContext.Current.SendDiagnosticMessage($"Ran as {user}; {rows.Count} row(s)");

            Assert.Equal("InternetUser", user);
            Assert.NotEmpty(rows);
            Assert.All(rows, r => Assert.NotNull(r.JobTypeID));
            Assert.Contains(rows, r => r.Rate > 0);
        }
        finally
        {
            await svc.Db.Database.ExecuteSqlRawAsync("REVERT", TestContext.Current.CancellationToken);
            await svc.Db.Database.CloseConnectionAsync();
        }
    }
}
