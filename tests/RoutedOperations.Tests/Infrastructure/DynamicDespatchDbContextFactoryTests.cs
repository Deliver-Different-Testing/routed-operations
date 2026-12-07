using System.Security.Claims;
using Microsoft.AspNetCore.Http;
using Microsoft.Data.SqlClient;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;
using RoutedOperations.Core.Application.Utilities;
using RoutedOperations.Core.Domain;
using RoutedOperations.Infrastructure;

namespace RoutedOperations.Tests.Infrastructure;

public class DynamicDespatchDbContextFactoryTests
{
    private static DynamicDespatchDbContextFactory NewSut(IConnectionStringManager mgr, HttpContext? ctx)
    {
        var accessor = Substitute.For<IHttpContextAccessor>();
        accessor.HttpContext.Returns(ctx);
        var opts = Options.Create(new DbContextOptions<DespatchContext>());
        return new DynamicDespatchDbContextFactory(opts, mgr, accessor);
    }

    private static DefaultHttpContext AuthedContext(string? tenantId)
    {
        var claims = new List<Claim>();
        if (tenantId != null)
        {
            claims.Add(new Claim("CurrentTenantID", tenantId));
        }

        return new DefaultHttpContext
        {
            User = new ClaimsPrincipal(new ClaimsIdentity(claims, "test"))
        };
    }

    private static IConnectionStringManager Mgr(params (string Key, string Value)[] entries)
    {
        var mgr = Substitute.For<IConnectionStringManager>();
        mgr.GetConnectionStringAsync(Arg.Any<string>()).Returns(Task.FromResult<string?>(null));
        foreach (var (k, v) in entries)
            mgr.GetConnectionStringAsync(k).Returns(Task.FromResult<string?>(v));
        return mgr;
    }

    private static string DataSourceOf(DespatchContext c) =>
        new SqlConnectionStringBuilder(c.Database.GetConnectionString()).DataSource;

    [Fact]
    public void AuthenticatedTenantClaim_UsesOwnKeyConnectionString()
    {
        var mgr = Mgr((TenantConnectionCache.Key("42"), "Server=own-host;Database=d"));
        var sut = NewSut(mgr, AuthedContext("42"));

        using var db = sut.CreateDbContext();

        Assert.IsType<DynamicDespatchDbContext>(db);
        Assert.Equal("own-host", DataSourceOf(db));
        mgr.DidNotReceive().GetConnectionStringAsync(TenantConnectionCache.LegacyKey("42"));
    }

    [Fact]
    public void OwnKeyMissing_FallsBackToLegacyKey()
    {
        var mgr = Mgr((TenantConnectionCache.LegacyKey("7"), "Server=legacy-host;Database=d"));
        var sut = NewSut(mgr, AuthedContext("7"));

        using var db = sut.CreateDbContext();

        Assert.Equal("legacy-host", DataSourceOf(db));
    }

    [Fact]
    public void OverrideTenantItem_WinsOverClaimAndSkipsAuthChecks()
    {
        var mgr = Mgr(
            (TenantConnectionCache.Key("override"), "Server=override-host;Database=d"),
            (TenantConnectionCache.Key("claim"), "Server=claim-host;Database=d"));
        var ctx = AuthedContext("claim");
        ctx.Items[DynamicDespatchDbContextFactory.OverrideTenantIdItemsKey] = "override";
        var sut = NewSut(mgr, ctx);

        using var db = sut.CreateDbContext();

        Assert.Equal("override-host", DataSourceOf(db));
    }

    [Fact]
    public void OverrideTenantItem_WorksWithUnauthenticatedUser()
    {
        var mgr = Mgr((TenantConnectionCache.Key("job"), "Server=job-host;Database=d"));
        var ctx = new DefaultHttpContext();
        ctx.Items[DynamicDespatchDbContextFactory.OverrideTenantIdItemsKey] = "job";
        var sut = NewSut(mgr, ctx);

        using var db = sut.CreateDbContext();

        Assert.Equal("job-host", DataSourceOf(db));
    }

    [Fact]
    public void EmptyOverride_IsIgnoredAndClaimUsed()
    {
        var mgr = Mgr((TenantConnectionCache.Key("9"), "Server=nine;Database=d"));
        var ctx = AuthedContext("9");
        ctx.Items[DynamicDespatchDbContextFactory.OverrideTenantIdItemsKey] = "";
        var sut = NewSut(mgr, ctx);

        using var db = sut.CreateDbContext();

        Assert.Equal("nine", DataSourceOf(db));
    }

    [Fact]
    public void NoHttpContext_Throws_WithNullTenantAndNotAuthenticated()
    {
        var sut = NewSut(Mgr(), null);

        var ex = Assert.Throws<InvalidOperationException>(() => sut.CreateDbContext());

        Assert.Contains("TenantId: null", ex.Message);
        Assert.Contains("IsAuthenticated: False", ex.Message);
    }

    [Fact]
    public void UnauthenticatedRequest_Throws()
    {
        var ctx = new DefaultHttpContext();
        ctx.Request.Path = "/api/x";
        var sut = NewSut(Mgr(), ctx);

        var ex = Assert.Throws<InvalidOperationException>(() => sut.CreateDbContext());

        Assert.Contains("IsAuthenticated: False", ex.Message);
    }

    [Fact]
    public void AuthenticatedWithoutTenantClaim_Throws()
    {
        var sut = NewSut(Mgr(), AuthedContext(null));

        var ex = Assert.Throws<InvalidOperationException>(() => sut.CreateDbContext());

        Assert.Contains("TenantId: null", ex.Message);
        Assert.Contains("IsAuthenticated: True", ex.Message);
    }

    [Fact]
    public void TenantWithNoCachedConnection_ThrowsNamingTenant()
    {
        var mgr = Mgr();
        var sut = NewSut(mgr, AuthedContext("55"));

        var ex = Assert.Throws<InvalidOperationException>(() => sut.CreateDbContext());

        Assert.Contains("TenantId: 55", ex.Message);
        mgr.Received(1).GetConnectionStringAsync(TenantConnectionCache.Key("55"));
        mgr.Received(1).GetConnectionStringAsync(TenantConnectionCache.LegacyKey("55"));
    }

    [Fact]
    public void Adapter_ReturnsDynamicContext_AndRejectsPlainContext()
    {
        var good = Substitute.For<IDbContextFactory<DespatchContext>>();
        good.CreateDbContext().Returns(_ => new DynamicDespatchDbContext(
            new DbContextOptionsBuilder<DespatchContext>().UseInMemoryDatabase("adapter-a").Options));
        using (var ok = new DynamicDespatchDbContextFactoryAdapter(good).CreateDbContext())
            Assert.NotNull(ok);

        var bad = Substitute.For<IDbContextFactory<DespatchContext>>();
        bad.CreateDbContext().Returns(_ => new DespatchContext(
            new DbContextOptionsBuilder<DespatchContext>().UseInMemoryDatabase("adapter-b").Options));
        Assert.Throws<InvalidOperationException>(() =>
            new DynamicDespatchDbContextFactoryAdapter(bad).CreateDbContext());
    }
}
