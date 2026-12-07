using System.Runtime.CompilerServices;
using System.Security.Claims;
using Microsoft.AspNetCore.Http;
using Microsoft.Data.SqlClient;
using Microsoft.EntityFrameworkCore;
using RoutedOperations.Core.Application.Dtos.BulkPolygon;
using RoutedOperations.Core.Application.Services.BulkPolygon;
using RoutedOperations.Core.Domain;
using RoutedOperations.Core.Domain.Despatch;

namespace RoutedOperations.Tests.Services.BulkPolygon;

/// <summary>
/// CreateAsync end to end on SQLite. The three SQL-Server-only statements (geography
/// INSERT ... OUTPUT, per-point INSERT, zip overlay) are protected virtual seams that a
/// test subclass replaces with plain EF writes, so what runs for real is the part that
/// is C#: validation order, app defaulting/normalisation, own-transaction vs savepoint
/// handling, rollback on failure, SqlException wrapping and the returned DTO.
/// </summary>
public class BulkPolygonServiceCreateTests : IDisposable
{
    private readonly System.Data.Common.DbConnection _keeper;
    private readonly DbContextOptions<DespatchContext> _opts;

    public BulkPolygonServiceCreateTests()
    {
        (_opts, _keeper) = CockpitTestHarness.NewSqliteOptions();
    }

    public void Dispose()
    {
        _keeper.Dispose();
        GC.SuppressFinalize(this);
    }

    private sealed class TestableService(
        IDbContextFactory<DynamicDespatchDbContext> factory, IHttpContextAccessor accessor)
        : BulkPolygonService(factory, accessor)
    {
        public List<string> Calls { get; } = new();
        public string? SeenLayer { get; private set; }
        public string? SeenWkt { get; private set; }
        public string? SeenCreatedBy { get; private set; }
        public int? ForcedId { get; set; }
        public Exception? InsertThrows { get; set; }
        public Exception? PointsThrow { get; set; }
        public Exception? RefreshThrows { get; set; }

        protected override async Task<int> InsertPolygonRowAsync(
            CreateBulkPolygonRequest req, string? layer, string wkt, string createdBy)
        {
            Calls.Add("insert");
            SeenLayer = layer;
            SeenWkt = wkt;
            SeenCreatedBy = createdBy;
            if (InsertThrows is not null)
            {
                throw InsertThrows;
            }

            if (ForcedId is { } forced)
            {
                return forced;
            }

            var row = new BulkRunPolygon
            {
                Name = req.Name.Trim(), SourceType = req.SourceType, SourceCode = req.SourceCode?.Trim(),
                TagLocation = layer, CentroidLatitude = req.CentroidLatitude,
                CentroidLongitude = req.CentroidLongitude, Active = true,
                CreatedUtc = DateTime.UtcNow, CreatedBy = createdBy
            };
            Context.BulkRunPolygons.Add(row);
            await Context.SaveChangesAsync();
            return row.PolygonId;
        }

        protected override async Task InsertPointsAsync(int polygonId, List<PolygonPointDto> points)
        {
            Calls.Add("points");
            if (PointsThrow is not null)
            {
                throw PointsThrow;
            }

            foreach (var p in points)
                Context.BulkRunPolygonPoints.Add(new BulkRunPolygonPoint
                {
                    PolygonId = polygonId, RingIndex = p.RingIndex, OrderIndex = p.OrderIndex, Lat = p.Lat, Lng = p.Lng
                });
            await Context.SaveChangesAsync();
        }

        protected override Task RefreshPartiallyIncludedZipsAsync(int polygonId)
        {
            Calls.Add($"refresh:{polygonId}");
            if (RefreshThrows is not null)
            {
                throw RefreshThrows;
            }

            return Task.CompletedTask;
        }

        // Opens a caller transaction on the service's own context first, so CreateAsync
        // takes its savepoint branch.
        public async Task<(BulkPolygonDto? Dto, Exception? Error)> CreateInsideOuterTxAsync(
            CreateBulkPolygonRequest req, bool commitOuter, string outerMarkerName)
        {
            await using var tx = await Context.Database.BeginTransactionAsync();
            Context.BulkRunPolygons.Add(new BulkRunPolygon
            {
                Name = outerMarkerName, Active = true, CreatedUtc = DateTime.UtcNow, CreatedBy = "outer"
            });
            await Context.SaveChangesAsync();
            BulkPolygonDto? dto = null;
            Exception? error = null;
            try { dto = await CreateAsync(req); }
            catch (Exception ex) { error = ex; }
            // The outer transaction must still be usable after the savepoint rollback.
            Assert.NotNull(Context.Database.CurrentTransaction);
            if (commitOuter)
            {
                await tx.CommitAsync();
            }
            else
            {
                await tx.RollbackAsync();
            }

            return (dto, error);
        }
    }

    private TestableService NewSvc(string? email = null)
    {
        var claims = new List<Claim>();
        if (email is not null)
        {
            claims.Add(new Claim(ClaimTypes.Email, email));
        }

        var accessor = Substitute.For<IHttpContextAccessor>();
        accessor.HttpContext.Returns(new DefaultHttpContext
        {
            User = new ClaimsPrincipal(new ClaimsIdentity(claims))
        });
        return new TestableService(CockpitTestHarness.Factory(_opts), accessor);
    }

    private DynamicDespatchDbContext Read() => CockpitTestHarness.Context(_opts);

    private static List<PolygonPointDto> Triangle() =>
        [new(0, 0, -36.0, 174.0), new(0, 1, -36.0, 175.0), new(0, 2, -37.0, 174.5)];

    private static CreateBulkPolygonRequest Req(
        string name = "Zone A", string? layer = null, List<string>? apps = null,
        List<PolygonPointDto>? points = null, byte sourceType = 0, string? sourceCode = null) =>
        new(name, -36.5m, 174.5m, points ?? Triangle(), sourceType, sourceCode, layer, apps);

    private static SqlException NewSqlException() =>
        (SqlException)RuntimeHelpers.GetUninitializedObject(typeof(SqlException));

    [Fact]
    public async Task Create_Success_DefaultsToSchedulesAndReturnsHydratedDto()
    {
        using var svc = NewSvc("ops@example.com");

        var dto = await svc.CreateAsync(Req(name: "  Zone A  ", layer: "  North  ", sourceType: 2, sourceCode: " X1 "));

        Assert.Equal("Zone A", dto.Name);
        Assert.Equal("North", dto.Layer);
        Assert.Equal(new byte[] { 2 }, new[] { dto.SourceType });
        Assert.Equal("X1", dto.SourceCode);
        Assert.Equal("ops@example.com", dto.CreatedBy);
        Assert.Equal(new[] { PolygonApps.Schedules }, dto.Apps);
        Assert.False(dto.PerimeterChanged);
        Assert.Equal(3, dto.Points.Count);
        Assert.Equal(new[] { "insert", "points", $"refresh:{dto.PolygonId}" }, svc.Calls);
        Assert.Equal("ops@example.com", svc.SeenCreatedBy);
        Assert.StartsWith("POLYGON", svc.SeenWkt);
        using var read = Read();
        Assert.Equal(new[] { PolygonApps.Schedules },
            read.BulkRunPolygonApps.Where(a => a.PolygonId == dto.PolygonId).Select(a => a.AppCode).ToArray());
    }

    [Fact]
    public async Task Create_BlankLayer_IsStoredAsNull()
    {
        using var svc = NewSvc();

        var dto = await svc.CreateAsync(Req(layer: "   "));

        Assert.Null(svc.SeenLayer);
        Assert.Null(dto.Layer);
    }

    [Fact]
    public async Task Create_ExplicitApps_AreNormalisedAndPerimeterFlagsPriceImpact()
    {
        using var svc = NewSvc();

        var dto = await svc.CreateAsync(Req(apps: [" perimeter ", "routes", "ROUTES", ""]));

        Assert.Equal(new[] { PolygonApps.Routes, PolygonApps.Perimeter }, dto.Apps);
        Assert.True(dto.PerimeterChanged);
        using var read = Read();
        Assert.Equal(2, read.BulkRunPolygonApps.Count(a => a.PolygonId == dto.PolygonId));
    }

    [Fact]
    public async Task Create_EmptyAppsList_SavesNoTags()
    {
        using var svc = NewSvc();

        var dto = await svc.CreateAsync(Req(apps: []));

        Assert.Empty(dto.Apps);
        Assert.False(dto.PerimeterChanged);
        using var read = Read();
        Assert.Empty(read.BulkRunPolygonApps.Where(a => a.PolygonId == dto.PolygonId));
    }

    [Fact]
    public async Task Create_UnknownApp_ThrowsBeforeAnyInsert()
    {
        using var svc = NewSvc();

        var ex = await Assert.ThrowsAsync<InvalidOperationException>(() =>
            svc.CreateAsync(Req(apps: ["NOPE"])));

        Assert.Contains("NOPE", ex.Message);
        Assert.Empty(svc.Calls);
    }

    [Fact]
    public async Task Create_LayerOver200Chars_ThrowsBeforeAnyInsert()
    {
        using var svc = NewSvc();

        var ex = await Assert.ThrowsAsync<InvalidOperationException>(() =>
            svc.CreateAsync(Req(layer: new string('x', 201))));

        Assert.Contains("200", ex.Message);
        Assert.Empty(svc.Calls);
    }

    [Fact]
    public async Task Create_RingWithFewerThanThreePoints_ThrowsBeforeAnyInsert()
    {
        // 3 points overall passes ValidatePoints, but no ring has 3 vertices: WKT build refuses.
        using var svc = NewSvc();
        var points = new List<PolygonPointDto> { new(0, 0, 1, 1), new(0, 1, 2, 2), new(1, 0, 3, 3) };

        await Assert.ThrowsAsync<InvalidOperationException>(() => svc.CreateAsync(Req(points: points)));

        Assert.Empty(svc.Calls);
    }

    [Fact]
    public async Task Create_InsertReturnsNoId_ThrowsAndNothingIsPersisted()
    {
        using var svc = NewSvc();
        svc.ForcedId = 0;

        var ex = await Assert.ThrowsAsync<InvalidOperationException>(() => svc.CreateAsync(Req()));

        Assert.Contains("did not return an id", ex.Message);
        Assert.Equal(new[] { "insert" }, svc.Calls);
    }

    [Fact]
    public async Task Create_SqlServerRejectsGeometry_IsWrappedWithInnerException()
    {
        using var svc = NewSvc();
        var sql = NewSqlException();
        svc.InsertThrows = sql;

        var ex = await Assert.ThrowsAsync<InvalidOperationException>(() => svc.CreateAsync(Req()));

        Assert.Contains("rejected by SQL Server", ex.Message);
        Assert.Same(sql, ex.InnerException);
        Assert.Equal(new[] { "insert" }, svc.Calls);
    }

    [Fact]
    public async Task Create_FailureAfterInsert_RollsBackOwnTransaction()
    {
        using var svc = NewSvc();
        svc.PointsThrow = new InvalidOperationException("points failed");

        await Assert.ThrowsAsync<InvalidOperationException>(() => svc.CreateAsync(Req()));

        using var read = Read();
        Assert.Empty(read.BulkRunPolygons);
        Assert.Equal(new[] { "insert", "points" }, svc.Calls);
    }

    [Fact]
    public async Task Create_OverlayFailure_RollsBackPolygonAndPoints()
    {
        using var svc = NewSvc();
        svc.RefreshThrows = new InvalidOperationException("overlay failed");

        await Assert.ThrowsAsync<InvalidOperationException>(() => svc.CreateAsync(Req()));

        using var read = Read();
        Assert.Empty(read.BulkRunPolygons);
        Assert.Empty(read.BulkRunPolygonPoints);
        Assert.Empty(read.BulkRunPolygonApps);
    }

    [Fact]
    public async Task Create_InsideCallerTransaction_ReleasesSavepointAndCallerCommits()
    {
        using var svc = NewSvc();

        var (dto, error) = await svc.CreateInsideOuterTxAsync(Req(), commitOuter: true, "marker");

        Assert.Null(error);
        Assert.NotNull(dto);
        using var read = Read();
        Assert.Equal(new[] { "Zone A", "marker" }, read.BulkRunPolygons.Select(p => p.Name).ToList().OrderBy(n => n, StringComparer.Ordinal).ToArray());
    }

    [Fact]
    public async Task Create_FailsInsideCallerTransaction_UndoesOnlyTheCreate()
    {
        using var svc = NewSvc();
        svc.PointsThrow = new InvalidOperationException("points failed");

        var (dto, error) = await svc.CreateInsideOuterTxAsync(Req(), commitOuter: true, "marker");

        Assert.Null(dto);
        Assert.Equal("points failed", error!.Message);
        using var read = Read();
        // The caller's own earlier write survives; the half-created polygon does not.
        Assert.Equal(new[] { "marker" }, read.BulkRunPolygons.Select(p => p.Name).ToArray());
    }
}
