using System.Reflection;
using RoutedOperations.Core.Application.Dtos.BulkPolygon;
using RoutedOperations.Core.Application.Services.BulkPolygon;

namespace RoutedOperations.Tests.Services.BulkPolygon;

// BuildPolygonWkt is private static and feeds raw geography SQL that InMemory
// cannot run, so it is exercised by reflection. Pure string logic: ring
// grouping/ordering, winding -> piece/hole inference, auto-closing, culture.
public class BulkPolygonBuildWktTests
{
    private static readonly MethodInfo Method = typeof(BulkPolygonService)
        .GetMethod("BuildPolygonWkt", BindingFlags.NonPublic | BindingFlags.Static)!;

    private static string Build(params PolygonPointDto[] pts)
    {
        try { return (string)Method.Invoke(null, new object[] { pts.ToList() })!; }
        catch (TargetInvocationException e) { throw e.InnerException!; }
    }

    // Ring helpers (lng = x, lat = y). CCW square 0..size from (ox, oy).
    private static IEnumerable<PolygonPointDto> Ccw(int ring, double ox, double oy, double size, bool closed = false)
    {
        var pts = new[] { (ox, oy), (ox + size, oy), (ox + size, oy + size), (ox, oy + size) };
        var list = pts.Select((p, i) => new PolygonPointDto(ring, i, p.Item2, p.Item1)).ToList();
        if (closed) list.Add(new PolygonPointDto(ring, 4, oy, ox));
        return list;
    }

    private static IEnumerable<PolygonPointDto> Cw(int ring, double ox, double oy, double size) =>
        Ccw(ring, ox, oy, size).Reverse().Select((p, i) => p with { OrderIndex = i });

    [Fact]
    public void SingleRing_OpenRing_IsAutoClosed()
    {
        var wkt = Build(Ccw(0, 0, 0, 10).ToArray());

        Assert.Equal("POLYGON((0 0, 10 0, 10 10, 0 10, 0 0))", wkt);
    }

    [Fact]
    public void SingleRing_AlreadyClosed_IsNotDoubleClosed()
    {
        var wkt = Build(Ccw(0, 0, 0, 10, closed: true).ToArray());

        Assert.Equal("POLYGON((0 0, 10 0, 10 10, 0 10, 0 0))", wkt);
    }

    [Fact]
    public void Points_AreSortedByOrderIndexWithinRing()
    {
        var shuffled = Ccw(0, 0, 0, 10).Reverse().ToArray();

        Assert.Equal("POLYGON((0 0, 10 0, 10 10, 0 10, 0 0))", Build(shuffled));
    }

    [Fact]
    public void FirstRingClockwise_StillBecomesOuterPiece()
    {
        var wkt = Build(Cw(0, 0, 0, 10).ToArray());

        Assert.StartsWith("POLYGON((", wkt);
        Assert.DoesNotContain("MULTIPOLYGON", wkt);
    }

    [Fact]
    public void CwRingAfterCcw_IsHoleOfSamePolygon()
    {
        var wkt = Build(Ccw(0, 0, 0, 10).Concat(Cw(1, 2, 2, 4)).ToArray());

        Assert.StartsWith("POLYGON((0 0, 10 0, 10 10, 0 10, 0 0), (", wkt);
        Assert.DoesNotContain("MULTIPOLYGON", wkt);
        Assert.Equal(2, wkt.Split("), (").Length);
    }

    [Fact]
    public void SecondCcwRing_StartsNewPiece_AsMultiPolygon()
    {
        var wkt = Build(Ccw(0, 0, 0, 10).Concat(Ccw(1, 20, 20, 5)).ToArray());

        Assert.Equal(
            "MULTIPOLYGON(((0 0, 10 0, 10 10, 0 10, 0 0)), ((20 20, 25 20, 25 25, 20 25, 20 20)))", wkt);
    }

    [Fact]
    public void MultiPiece_WithHoleInFirstPiece_AttachesHoleToCorrectPiece()
    {
        var pts = Ccw(0, 0, 0, 10)
            .Concat(Cw(1, 2, 2, 4))
            .Concat(Ccw(2, 20, 20, 5))
            .ToArray();

        var wkt = Build(pts);

        Assert.StartsWith("MULTIPOLYGON(((0 0, 10 0, 10 10, 0 10, 0 0), (", wkt);
        Assert.EndsWith("), ((20 20, 25 20, 25 25, 20 25, 20 20)))", wkt);
    }

    [Fact]
    public void Rings_AreProcessedInRingIndexOrder_NotInputOrder()
    {
        var wkt = Build(Ccw(1, 20, 20, 5).Concat(Ccw(0, 0, 0, 10)).ToArray());

        Assert.StartsWith("MULTIPOLYGON(((0 0,", wkt);
    }

    [Fact]
    public void DegenerateRings_UnderThreeVertices_AreDropped()
    {
        var pts = Ccw(0, 0, 0, 10)
            .Concat(new[] { new PolygonPointDto(1, 0, 50, 50), new PolygonPointDto(1, 1, 51, 51) })
            .ToArray();

        var wkt = Build(pts);

        Assert.Equal("POLYGON((0 0, 10 0, 10 10, 0 10, 0 0))", wkt);
    }

    [Fact]
    public void NoUsableRings_Throws()
    {
        Assert.Throws<InvalidOperationException>(() => Build());
        Assert.Throws<InvalidOperationException>(() =>
            Build(new PolygonPointDto(0, 0, 1, 1), new PolygonPointDto(0, 1, 2, 2)));
    }

    [Fact]
    public void Coordinates_UseInvariantCulture_LngBeforeLat()
    {
        var old = Thread.CurrentThread.CurrentCulture;
        try
        {
            Thread.CurrentThread.CurrentCulture = new System.Globalization.CultureInfo("de-DE");
            var wkt = Build(
                new PolygonPointDto(0, 0, -36.5, 174.25),
                new PolygonPointDto(0, 1, -36.5, 175.5),
                new PolygonPointDto(0, 2, -35.5, 175.5));

            Assert.Equal("POLYGON((174.25 -36.5, 175.5 -36.5, 175.5 -35.5, 174.25 -36.5))", wkt);
        }
        finally { Thread.CurrentThread.CurrentCulture = old; }
    }
}
