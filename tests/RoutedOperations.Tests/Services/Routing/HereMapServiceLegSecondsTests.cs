using System.Net;
using RoutedOperations.Core.Application.Dtos.Route;
using RoutedOperations.Core.Application.Services.Routing;
using RoutedOperations.Infrastructure;

namespace RoutedOperations.Tests.Services.Routing;

/// <summary>
/// Part 3: HereMapService.RouteLegSecondsAsync against a stubbed handler. HERE
/// is never called live here (TODO(RB-HERE-verify) covers the one live check).
/// </summary>
public class HereMapServiceLegSecondsTests
{
    private static (HereMapService Sut, TestHttpMessageHandler Handler) NewSut(string apiKey = "K")
    {
        var handler = new TestHttpMessageHandler();
        return (new HereMapService(new HttpClient(handler), new AppSettings { HereMapsApiKey = apiKey }), handler);
    }

    private static List<HereSequenceStop> Stops(int n) =>
        [.. Enumerable.Range(0, n).Select(i => new HereSequenceStop { Name = $"s{i}", Lat = 32.7 + i / 1000.0, Lng = -97.1 })];

    private static string Sections(IEnumerable<int> durations) =>
        "{\"routes\":[{\"sections\":[" + string.Join(",", durations.Select(d => $"{{\"summary\":{{\"duration\":{d},\"length\":100}}}}")) + "]}]}";

    [Fact]
    public async Task Returns_one_duration_per_leg_and_asks_for_summary_with_the_departure()
    {
        var (sut, handler) = NewSut();
        handler.RespondJson(_ => true, Sections([300, 420]));
        var departure = new DateTimeOffset(2026, 12, 21, 7, 0, 0, TimeSpan.FromHours(-6));

        var legs = await sut.RouteLegSecondsAsync(Stops(3), departure);

        Assert.Equal([300, 420], legs);
        var url = Uri.UnescapeDataString(handler.Requests.Single().RequestUri!.ToString());
        Assert.Contains("return=summary", url);
        Assert.Contains("departureTime=2026-12-21T07:00:00-06:00", url);
        Assert.DoesNotContain("return=polyline", url);
    }

    [Fact]
    public async Task Chunks_at_90_waypoints_without_losing_or_repeating_a_leg()
    {
        var (sut, handler) = NewSut();
        // 120 stops = 119 legs: chunk 1 covers stops 0-89 (89 legs), chunk 2 stops 89-119 (30 legs).
        handler.Respond(r => r.RequestUri!.Query.Contains("departureTime=2026"), _ => Json(Sections(Enumerable.Repeat(60, 89))));
        handler.Respond(r => r.RequestUri!.Query.Contains("departureTime=any"), _ => Json(Sections(Enumerable.Repeat(30, 30))));

        var legs = await sut.RouteLegSecondsAsync(Stops(120), new DateTimeOffset(2026, 12, 21, 7, 0, 0, TimeSpan.Zero));

        Assert.NotNull(legs);
        Assert.Equal(119, legs!.Count);
        Assert.Equal(89 * 60 + 30 * 30, legs.Sum());
        Assert.Equal(2, handler.Requests.Count);
    }

    [Fact]
    public async Task Section_count_mismatch_returns_null_so_old_estimates_stay()
    {
        var (sut, handler) = NewSut();
        handler.RespondJson(_ => true, Sections([300]));

        Assert.Null(await sut.RouteLegSecondsAsync(Stops(3), null));
    }

    [Fact]
    public async Task Http_error_returns_null()
    {
        var (sut, handler) = NewSut();
        handler.Respond(_ => true, new HttpResponseMessage(HttpStatusCode.TooManyRequests) { Content = new StringContent("slow down") });

        Assert.Null(await sut.RouteLegSecondsAsync(Stops(3), null));
    }

    [Fact]
    public async Task Missing_api_key_throws_like_the_other_HERE_calls()
    {
        var (sut, _) = NewSut(apiKey: string.Empty);

        await Assert.ThrowsAsync<InvalidOperationException>(() => sut.RouteLegSecondsAsync(Stops(3), null));
    }

    // Review item 9: several jobs to one address put the same point twice in a
    // row. HERE need not return a section for a zero-length leg, and one short
    // section count throws away the whole run's estimate. So the repeats are
    // not sent and come back as 0-second legs, one leg per stop as before.

    [Fact]
    public async Task Consecutive_identical_points_are_not_sent_and_come_back_as_zero_legs()
    {
        var (sut, handler) = NewSut();
        handler.RespondJson(_ => true, Sections([300, 420]));
        var s = Stops(3);
        List<HereSequenceStop> stops = [s[0], s[1], new() { Name = "s1-again", Lat = s[1].Lat, Lng = s[1].Lng }, s[2]];

        var legs = await sut.RouteLegSecondsAsync(stops, null);

        Assert.Equal([300, 0, 420], legs);
        var url = Uri.UnescapeDataString(handler.Requests.Single().RequestUri!.ToString());
        Assert.Single(url.Split("via=").Skip(1));   // only s1 as a via, not twice
    }

    [Fact]
    public async Task All_stops_at_one_point_gives_zero_legs_without_calling_HERE()
    {
        var (sut, handler) = NewSut();
        var p = Stops(1)[0];
        List<HereSequenceStop> stops = [p, new() { Name = "b", Lat = p.Lat, Lng = p.Lng }, new() { Name = "c", Lat = p.Lat, Lng = p.Lng }];

        var legs = await sut.RouteLegSecondsAsync(stops, null);

        Assert.Equal([0, 0], legs);
        Assert.Empty(handler.Requests);
    }

    [Fact]
    public async Task Repeat_at_the_chunk_boundary_keeps_every_leg_in_place()
    {
        var (sut, handler) = NewSut();
        // 120 distinct points plus a repeat of point 89, the last stop of chunk 1
        // and the origin of chunk 2. HERE still sees 120 points in the same two
        // chunks (89 + 30 legs); the repeat becomes leg 89 (stop 89 -> its copy).
        var unique = Stops(120);
        var stops = new List<HereSequenceStop>(unique);
        stops.Insert(90, new HereSequenceStop { Name = "s89-again", Lat = unique[89].Lat, Lng = unique[89].Lng });
        handler.Respond(r => r.RequestUri!.Query.Contains("departureTime=2026"), _ => Json(Sections(Enumerable.Range(1, 89))));
        handler.Respond(r => r.RequestUri!.Query.Contains("departureTime=any"), _ => Json(Sections(Enumerable.Range(1001, 30))));

        var legs = await sut.RouteLegSecondsAsync(stops, new DateTimeOffset(2026, 12, 21, 7, 0, 0, TimeSpan.Zero));

        Assert.NotNull(legs);
        Assert.Equal(120, legs!.Count);            // one per stop after the first
        Assert.Equal(89, legs[88]);                // last leg of chunk 1
        Assert.Equal(0, legs[89]);                 // the repeat
        Assert.Equal(1001, legs[90]);              // first leg of chunk 2
        Assert.Equal(1030, legs[119]);
        Assert.Equal(2, handler.Requests.Count);
    }

    private static HttpResponseMessage Json(string body) =>
        new(HttpStatusCode.OK) { Content = new StringContent(body, System.Text.Encoding.UTF8, "application/json") };
}
