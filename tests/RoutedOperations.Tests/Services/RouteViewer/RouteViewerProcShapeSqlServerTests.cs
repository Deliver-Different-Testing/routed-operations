using Microsoft.Data.SqlClient;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging.Abstractions;
using RoutedOperations.Core.Application.Dtos.RouteViewer;
using RoutedOperations.Core.Application.Services.Np;
using RoutedOperations.Core.Application.Services.RouteViewer;
using RoutedOperations.Core.Domain;

namespace RoutedOperations.Tests.Services.RouteViewer;

/// <summary>
/// The real Route Viewer job reads against the real procs on a local SQL Server.
/// RVW_stpLinehaulJobs, RVW_stpPrintJobChildren and RVW_stpBulkJobSearchData
/// return 54, 23 and 5 columns; reading them straight into the 83-property
/// BulkJobDto made EF throw "The required column 'AgentType' was not present"
/// on every call, before a single row was read. That is the 500 Steve saw on
/// /api/runviewer/jobs/linehaul. These tests call the service methods as the
/// controllers do and only need the call to come back.
///
/// The procs are SELECT-only; the reads still run inside a transaction that is
/// rolled back. Opt-in and skipped by default (CI has no SQL Server). Refuses
/// any server that is not the local \MSSQL instance:
///   RO_SQLSERVER_TEST_CONN     NZ, e.g. Server=localhost\MSSQL;Database=Despatch_Urgent_Staging;Trusted_Connection=True;TrustServerCertificate=True
///   RO_SQLSERVER_TEST_CONN_US  US, e.g. the same on Database=DFRNT_SEED_CR
/// </summary>
public class RouteViewerProcShapeSqlServerTests
{
    public static TheoryData<string> Tenants => ["RO_SQLSERVER_TEST_CONN", "RO_SQLSERVER_TEST_CONN_US"];

    private static async Task<(SqlConnection c, SqlTransaction tx)> OpenLocalAsync(string envVar)
    {
        var conn = Environment.GetEnvironmentVariable(envVar);
        if (string.IsNullOrWhiteSpace(conn))
        {
            Assert.Skip($"{envVar} is not set; this test needs a local SQL Server.");
        }

        var c = new SqlConnection(conn);
        await c.OpenAsync(TestContext.Current.CancellationToken);
        await using (var cmd = new SqlCommand("SELECT @@SERVERNAME", c))
        {
            var server = (string)(await cmd.ExecuteScalarAsync(TestContext.Current.CancellationToken))!;
            Assert.True(server.EndsWith(@"\MSSQL", StringComparison.OrdinalIgnoreCase),
                $"Refusing to run: {server} is not the local \\MSSQL instance.");
        }
        return (c, (SqlTransaction)await c.BeginTransactionAsync(TestContext.Current.CancellationToken));
    }

    private static RouteViewerJobService Service(SqlConnection c, SqlTransaction tx)
    {
        var opts = new DbContextOptionsBuilder<DespatchContext>().UseSqlServer(c).Options;
        var factory = Substitute.For<IDbContextFactory<DynamicDespatchDbContext>>();
        factory.CreateDbContext().Returns(_ =>
        {
            var ctx = new DynamicDespatchDbContext(opts);
            ctx.Database.UseTransaction(tx);
            return ctx;
        });
        var resolver = Substitute.For<INpScopeResolver>();
        resolver.ResolveAsync().Returns(new NpScope(true, null));
        var reader = new S3PhotoReader(Substitute.For<Amazon.S3.IAmazonS3>(), NullLogger<S3PhotoReader>.Instance);
        return new RouteViewerJobService(factory, resolver, Substitute.For<INpScopeGuard>(),
            Branches.BranchTestDoubles.Unrestricted(), reader,
            NullLogger<RouteViewerJobService>.Instance);
    }

    [Theory]
    [MemberData(nameof(Tenants))]
    public async Task Linehaul_jobs_read_does_not_throw_on_the_real_proc(string envVar)
    {
        var (c, tx) = await OpenLocalAsync(envVar);
        await using (c)
        {
            try
            {
                var rows = await Service(c, tx).GetLinehaulJobsAsync(0, "x",
                    new BulkRunListRequest { RunDate = DateTime.Today });
                Assert.NotNull(rows);
            }
            finally { await tx.RollbackAsync(TestContext.Current.CancellationToken); }
        }
    }

    /// <summary>0 rows only proves the column names. This reads real LH legs so
    /// every value type (smallint Items, tinyint RunOrder, float coords, money,
    /// bit flags, nvarchar(max) ScanHistory) goes through the mapper. Linehaul
    /// picked from the local seed data; skips if the DB does not have it.</summary>
    [Theory]
    [InlineData("RO_SQLSERVER_TEST_CONN", 4, "AKL to HAM 11am - 285", "2026-06-11")]
    [InlineData("RO_SQLSERVER_TEST_CONN_US", 35, "Reno to Sacramento (copy)", "2026-07-01")]
    public async Task Linehaul_jobs_map_real_rows(string envVar, int depotId, string name, string day)
    {
        var (c, tx) = await OpenLocalAsync(envVar);
        await using (c)
        {
            try
            {
                var rows = await Service(c, tx).GetLinehaulJobsAsync(depotId, name,
                    new BulkRunListRequest { RunDate = DateTime.Parse(day) });
                if (rows.Count == 0)
                {
                    Assert.Skip($"No linehaul rows for {name} on {day} in this local DB.");
                }

                Assert.All(rows, r =>
                {
                    Assert.True(r.JobId > 0);
                    Assert.Contains("LH", r.JobNumber);
                    Assert.DoesNotContain("LHP", r.JobNumber);
                });
                // Items reaches the DTO as Qty, which is what the Linehaul grid reads.
                Assert.Contains(rows, r => r.Qty != null);
            }
            finally { await tx.RollbackAsync(TestContext.Current.CancellationToken); }
        }
    }

    [Theory]
    [MemberData(nameof(Tenants))]
    public async Task Print_job_children_read_does_not_throw_on_the_real_proc(string envVar)
    {
        var (c, tx) = await OpenLocalAsync(envVar);
        await using (c)
        {
            try
            {
                var rows = await Service(c, tx).GetPrintJobChildrenAsync(DateTime.Today, 0);
                Assert.NotNull(rows);
            }
            finally { await tx.RollbackAsync(TestContext.Current.CancellationToken); }
        }
    }

    [Theory]
    [MemberData(nameof(Tenants))]
    public async Task Job_search_data_read_does_not_throw_on_the_real_proc(string envVar)
    {
        var (c, tx) = await OpenLocalAsync(envVar);
        await using (c)
        {
            try
            {
                var rows = await Service(c, tx).GetJobSearchDataAsync(
                    new BulkRunListRequest { RunDate = DateTime.Today });
                Assert.NotNull(rows);
            }
            finally { await tx.RollbackAsync(TestContext.Current.CancellationToken); }
        }
    }

    /// <summary>A bulk job that was never booked into tucJob has
    /// tblBulkJob.JobID NULL, and RVW_stpBulkJob returns that NULL as JobID.
    /// Reading it into a non-nullable int threw SqlNullValueException, so the
    /// CS job search and GET /api/runviewer/jobs/{id} both answered 500 for
    /// such a job. The row now reads JobID as int? and maps it to 0, the
    /// "no tucJob" value the frontend already checks (jobId &gt; 0). Uses a
    /// job already in the local DB; skips if there is none.</summary>
    [Theory]
    [MemberData(nameof(Tenants))]
    public async Task Bulk_job_without_tucJob_reads_as_job_id_zero(string envVar)
    {
        var (c, tx) = await OpenLocalAsync(envVar);
        await using (c)
        {
            try
            {
                int bulkJobId;
                string jobNumber;
                await using (var cmd = new SqlCommand(
                    @"SELECT TOP 1 b.BulkJobID, b.JobNumber FROM dbo.tblBulkJob b
                      WHERE b.JobID IS NULL AND ISNULL(b.JobNumber, '') <> ''
                        AND b.BookDate >= DATEADD(m, -3, GETDATE())
                        AND NOT EXISTS (SELECT 1 FROM dbo.tblBulkJob o
                                        WHERE o.JobNumber = b.JobNumber
                                          AND o.BulkJobID <> b.BulkJobID)
                      ORDER BY b.BookDate DESC, b.BulkJobID DESC", c, tx))
                await using (var rd = await cmd.ExecuteReaderAsync(TestContext.Current.CancellationToken))
                {
                    if (!await rd.ReadAsync(TestContext.Current.CancellationToken))
                    {
                        Assert.Skip("No recent tblBulkJob row with a NULL JobID in this local DB.");
                    }

                    bulkJobId = rd.GetInt32(0);
                    jobNumber = rd.GetString(1);
                }

                var svc = Service(c, tx);

                var detail = await svc.GetBulkJobAsync(bulkJobId);
                Assert.NotNull(detail);
                Assert.Equal(0, detail.JobId);
                Assert.Equal(bulkJobId, detail.BulkJobId);

                var hit = await svc.SearchByJobNumberAsync(jobNumber);
                Assert.NotNull(hit);
                Assert.Equal(bulkJobId, hit.BulkJobId);
                Assert.Equal(0, hit.JobId);
                Assert.Equal(jobNumber, hit.JobNumber);
            }
            finally { await tx.RollbackAsync(TestContext.Current.CancellationToken); }
        }
    }
}
