using RoutedOperations.Core.Application.Services.Run;

namespace RoutedOperations.Tests.Services.Run;

/// <summary>
/// Part 3 estimated delivery window (spec R1-R5, rev 6). Each test names the
/// business rule it protects: if the rule flips, the test goes red.
/// </summary>
public class StopEtaCalculatorTests
{
    private static readonly DateTime Day = new(2026, 12, 21);

    private static EtaStop Stop(int id, int minutes, bool pickup = false) =>
        new(id, pickup, new EtaPoint(32.7 + id / 1000.0, -97.1), minutes);

    // --- R1 stop minutes -----------------------------------------------------

    [Fact]
    public void Spec_test_7_service_minutes_from_the_rate_push_every_later_stop_out()
    {
        // Basic 7, White Glove 30, Threshold 15 loaded as the rates' WaitTimeIncluded.
        // Start 07:00, 10 minutes' drive into each stop.
        var minutes = new[] { 7, 30, 15 }
            .Select(m => StopEtaCalculator.ResolveStopMinutes(m, serviceMinutes: null, tenantDefault: 5).Minutes)
            .ToArray();
        var stops = minutes.Select((m, i) => Stop(i + 1, m)).ToList();

        var times = StopEtaCalculator.Compute(Day.AddHours(7), [600, 600, 600], stops);

        Assert.Equal(Day.AddHours(7).AddMinutes(10), times[0].Arrival);   // 07:10
        Assert.Equal(Day.AddHours(7).AddMinutes(17), times[0].Departure); // +7 Basic
        Assert.Equal(Day.AddHours(7).AddMinutes(27), times[1].Arrival);   // 07:27
        Assert.Equal(Day.AddHours(7).AddMinutes(57), times[1].Departure); // +30 White Glove
        Assert.Equal(Day.AddHours(8).AddMinutes(7), times[2].Arrival);    // 08:07
        Assert.Equal(Day.AddHours(8).AddMinutes(22), times[2].Departure); // +15 Threshold
    }

    [Fact]
    public void Dallin_example_white_glove_at_9_with_20_minutes_drive_gives_next_stop_9_50()
    {
        var stops = new List<EtaStop> { Stop(1, 30), Stop(2, 7) };
        // First leg chosen so the White Glove stop is reached at exactly 09:00.
        var times = StopEtaCalculator.Compute(Day.AddHours(8).AddMinutes(45), [15 * 60, 20 * 60], stops);

        Assert.Equal(Day.AddHours(9), times[0].Arrival);
        Assert.Equal(Day.AddHours(9).AddMinutes(50), times[1].Arrival);
    }

    // Order decided by Steve (R3): rate > service > tenant default > 5. The
    // rate wins because a client-specific charge is the more specific promise;
    // the service sits above the tenant default because it is what the
    // operator set for that kind of job.
    [Theory]
    [InlineData(12, null, 8, 12, "rate")]       // rate value wins
    [InlineData(20, 30, 8, 20, "rate")]         // rate beats the service
    [InlineData(null, 30, 8, 30, "service")]    // no rate -> the service's minutes
    [InlineData(0, 30, 8, 30, "service")]       // WaitTimeIncluded 0 is "not set"
    [InlineData(null, 0, 8, 8, "default")]      // service 0 is "not set" -> tenant default
    [InlineData(null, null, 8, 8, "default")]   // no service value -> tenant default
    [InlineData(0, 8, 8, 8, "service")]         // same number, but it came from the service
    [InlineData(null, null, null, 5, "default")] // nothing set -> 5
    [InlineData(0, 0, 0, 5, "default")]         // DefaultStopMinutes 0 is "not set" too
    public void Stop_minutes_resolve_rate_then_service_then_tenant_default_then_5(int? rate, int? service, int? tenant, int expected, string source)
    {
        var (minutes, src) = StopEtaCalculator.ResolveStopMinutes(rate, service, tenant);

        Assert.Equal(expected, minutes);
        Assert.Equal(source, src);
    }

    [Fact]
    public void Pickup_half_uses_pickup_minutes_and_delivery_half_uses_delivery_minutes()
    {
        Assert.Equal(4, StopEtaCalculator.MinutesForStop(isPickupHalf: true, pickupMinutes: 4, deliveryMinutes: 9));
        Assert.Equal(9, StopEtaCalculator.MinutesForStop(isPickupHalf: false, pickupMinutes: 4, deliveryMinutes: 9));

        // A "both" job becomes two stops, each with its own value.
        var job = new EtaJob(1, StopKind: 3, "32.70", "-97.10", "32.80", "-97.20", PickupStopMinutes: 4, DeliveryStopMinutes: 9);
        var stops = StopEtaCalculator.BuildStops([job], []);

        Assert.Collection(stops,
            s => { Assert.True(s.IsPickupHalf); Assert.Equal(4, s.StopMinutes); },
            s => { Assert.False(s.IsPickupHalf); Assert.Equal(9, s.StopMinutes); });
    }

    [Fact]
    public void Both_kind_job_uses_each_halfs_own_service_minutes_and_the_next_stop_moves_with_them()
    {
        // Why: a "both" job is a pickup and a delivery at two addresses. If the
        // pickup half took the delivery's 9 minutes (or the tenant 8) the next
        // stop's promised window would be wrong by the difference.
        var both = StopEtaCalculator.ResolveJobStopMinutes(new JobStopMinutes(Rate: null, ServicePickup: 4, ServiceDelivery: 9), tenantDefault: 8);
        Assert.Equal(new ResolvedStopMinutes(4, "service", 9, "service"), both);

        // Pickup set, delivery blank: the delivery half falls to the tenant
        // default and never copies the pickup value (D3).
        var next = StopEtaCalculator.ResolveJobStopMinutes(new JobStopMinutes(null, ServicePickup: 3, ServiceDelivery: null), tenantDefault: 8);
        Assert.Equal(new ResolvedStopMinutes(3, "service", 8, "default"), next);

        var jobs = new List<EtaJob>
        {
            new(1, StopKind: 3, "32.70", "-97.10", "32.80", "-97.20", both.PickupMinutes, both.DeliveryMinutes),
            new(2, StopKind: 1, "32.70", "-97.10", "32.90", "-97.30", next.PickupMinutes, next.DeliveryMinutes),
        };
        var stops = StopEtaCalculator.BuildStops(jobs, []);
        var times = StopEtaCalculator.Compute(Day.AddHours(7), [600, 600, 600], stops);

        Assert.Equal(Day.AddHours(7).AddMinutes(10), times[0].Arrival);   // job 1 pickup 07:10, +4
        Assert.Equal(Day.AddHours(7).AddMinutes(24), times[1].Arrival);   // job 1 delivery 07:24, +9
        Assert.Equal(Day.AddHours(7).AddMinutes(43), times[2].Arrival);   // job 2 07:43 (07:46 if both halves took 8)
    }

    [Fact]
    public void A_job_the_proc_did_not_return_resolves_to_the_tenant_default_on_both_halves()
    {
        // No row = no speed, or a provider that cannot run the proc.
        Assert.Equal(new ResolvedStopMinutes(8, "default", 8, "default"), StopEtaCalculator.ResolveJobStopMinutes(null, 8));
        // A rate value covers both halves (one WaitTimeIncluded column).
        Assert.Equal(new ResolvedStopMinutes(12, "rate", 12, "rate"),
            StopEtaCalculator.ResolveJobStopMinutes(new JobStopMinutes(12, 4, 9), 8));
    }

    // Steve 23 Dec: an Appliance stop takes 20 minutes for each piece. Only the
    // service's delivery value is per piece: a rate or the tenant default is
    // for the whole stop, and so are the pickup minutes.
    [Theory]
    [InlineData(null, 20, true, 3, 60, "service", 3)]
    [InlineData(null, 20, true, 1, 20, "service", 1)]
    [InlineData(null, 20, true, null, 20, "service", 1)]     // no count = one piece
    [InlineData(null, 20, true, 0, 20, "service", 1)]        // never a zero-minute stop
    [InlineData(null, 20, true, -2, 20, "service", 1)]
    [InlineData(null, 7, false, 9, 7, "service", null)]      // Basic, 9 pieces: still 7
    [InlineData(25, 20, true, 3, 25, "rate", null)]          // the rate wins and stays flat
    [InlineData(null, null, true, 3, 8, "default", null)]    // no minutes set: flat default
    [InlineData(null, 0, true, 3, 8, "default", null)]
    public void Per_piece_multiplies_only_the_services_delivery_minutes(
        int? rate, int? delivery, bool perPiece, int? pieces, int expected, string source, int? shownPieces)
    {
        var r = StopEtaCalculator.ResolveJobStopMinutes(new JobStopMinutes(rate, ServicePickup: 5, delivery, perPiece, pieces), tenantDefault: 8);

        Assert.Equal((expected, source, shownPieces), (r.DeliveryMinutes, r.DeliverySource, r.DeliveryPieces));
        Assert.Equal(rate ?? 5, r.PickupMinutes);
    }

    // --- stop kind port (must match lib/stopKind.ts) --------------------------

    [Fact]
    public void Stop_kind_rules_match_the_client()
    {
        // Three jobs share the hub pickup point, so it counts as a hub.
        EtaJob Job(int id, string pLat, string pLng, string? dLat, string? dLng, byte? kind = null) =>
            new(id, kind, pLat, pLng, dLat, dLng, 5, 5);
        var jobs = new List<EtaJob>
        {
            Job(1, "32.7000", "-97.1000", "32.8000", "-97.2000"),   // hub -> customer: delivery
            Job(2, "32.7001", "-97.1001", "32.8100", "-97.2100"),
            Job(3, "32.7002", "-97.1000", "32.7000", "-97.1000"),   // delivery at hub, pickup at hub too: delivery
            Job(4, "32.9000", "-97.3000", "32.7001", "-97.1000"),   // customer -> hub: pickup (return)
            Job(5, "32.9500", "-97.3500", "32.9900", "-97.3900"),   // neither end at hub: both
            Job(6, "32.9600", "-97.3600", null, null),              // no delivery coordinates: pickup
            Job(7, "32.9700", "-97.3700", "32.9900", "-97.3900", kind: 1), // explicit wins
        };
        var hubs = StopEtaCalculator.FindHubs(jobs);

        Assert.Single(hubs);
        Assert.Equal(EtaStopKind.Delivery, StopEtaCalculator.Classify(jobs[0], hubs));
        Assert.Equal(EtaStopKind.Delivery, StopEtaCalculator.Classify(jobs[2], hubs));
        Assert.Equal(EtaStopKind.Pickup, StopEtaCalculator.Classify(jobs[3], hubs));
        Assert.Equal(EtaStopKind.Both, StopEtaCalculator.Classify(jobs[4], hubs));
        Assert.Equal(EtaStopKind.Pickup, StopEtaCalculator.Classify(jobs[5], hubs));
        Assert.Equal(EtaStopKind.Delivery, StopEtaCalculator.Classify(jobs[6], hubs));
        // With no hub known, rule 5 cannot fire: the job stays a delivery.
        Assert.Equal(EtaStopKind.Delivery, StopEtaCalculator.Classify(jobs[4], []));
    }

    [Theory]
    [InlineData("", null)]
    [InlineData("abc", null)]
    [InlineData("0", null)]
    [InlineData("-97.25", -97.25)]
    public void Coordinates_parse_like_the_client(string raw, double? expected)
        => Assert.Equal(expected, StopEtaCalculator.ParseCoord(raw));

    // --- R2 run start -----------------------------------------------------------

    [Fact]
    public void Run_start_is_planned_time_else_earliest_ready_else_7am()
    {
        Assert.Equal(Day.AddHours(6.5), StopEtaCalculator.ResolveRunStart(Day, TimeSpan.FromHours(6.5), [Day.AddHours(5)]));
        Assert.Equal(Day.AddHours(8), StopEtaCalculator.ResolveRunStart(Day, null, [Day.AddHours(9), new DateTime(1900, 1, 1, 8, 0, 0)]));
        Assert.Equal(Day.AddHours(7), StopEtaCalculator.ResolveRunStart(Day, null, [null]));
    }

    [Fact]
    public void Date_only_ready_time_at_midnight_is_not_a_midnight_start()
    {
        // Review item 10: a ready/book time stored as a bare date reads 00:00.
        // Taking it as the run start would put every estimate in the small hours.
        Assert.Equal(Day.AddHours(7), StopEtaCalculator.ResolveRunStart(Day, null, [Day, Day.AddDays(1)]));
        Assert.Equal(Day.AddHours(9), StopEtaCalculator.ResolveRunStart(Day, null, [Day, Day.AddHours(9)]));
        // A planned start the dispatcher typed in is still taken as given.
        Assert.Equal(Day, StopEtaCalculator.ResolveRunStart(Day, TimeSpan.Zero, [Day.AddHours(9)]));
    }

    // --- origin (review item 7) ---------------------------------------------------

    [Fact]
    public void Run_leaves_from_the_hub_when_it_has_one_not_the_first_job_pickup()
    {
        // First job is a customer pickup (return); the depot is the shared pickup of jobs 2-4.
        // Starting from the customer would make the first leg zero and every estimate early.
        EtaJob Job(int id, string pLat, string pLng) => new(id, null, pLat, pLng, "32.8000", "-97.2000", 5, 5);
        var jobs = new List<EtaJob>
        {
            Job(1, "32.9000", "-97.3000"),
            Job(2, "32.7000", "-97.1000"),
            Job(3, "32.7000", "-97.1000"),
            Job(4, "32.7000", "-97.1000"),
        };
        var hubs = StopEtaCalculator.FindHubs(jobs);
        var stops = StopEtaCalculator.BuildStops(jobs, hubs);

        var origin = StopEtaCalculator.ResolveOrigin(jobs, hubs, stops);

        Assert.NotNull(origin);
        Assert.Equal(32.7, origin.Value.Lat, 6);
        Assert.Equal(-97.1, origin.Value.Lng, 6);
    }

    [Fact]
    public void With_no_hub_the_run_leaves_from_the_first_pickup_else_the_first_stop()
    {
        var withPickup = new List<EtaJob> { new(1, null, "", "", "32.8", "-97.2", 5, 5), new(2, null, "32.9", "-97.3", "32.8", "-97.2", 5, 5) };
        Assert.Equal(new EtaPoint(32.9, -97.3), StopEtaCalculator.ResolveOrigin(withPickup, [], []));

        var noPickup = new List<EtaJob> { new(1, null, "", "", "32.8", "-97.2", 5, 5) };
        Assert.Equal(Stop(1, 5).Point, StopEtaCalculator.ResolveOrigin(noPickup, [], [Stop(1, 5)]));
        Assert.Null(StopEtaCalculator.ResolveOrigin(noPickup, [], []));
    }

    // --- R4 window ----------------------------------------------------------------

    [Fact]
    public void Window_is_arrival_rounded_down_to_15_then_minus_early_plus_late()
    {
        var times = StopEtaCalculator.Compute(Day.AddHours(9), [40 * 60], [Stop(1, 5)]); // arrival 09:40
        var etas = StopEtaCalculator.ToJobEtas(times, new Dictionary<int, (int, int)> { [1] = (30, 90) });

        var e = Assert.Single(etas);
        Assert.Equal(Day.AddHours(9).AddMinutes(40), e.EstArrival);
        Assert.Equal(Day.AddHours(9), e.EstWindowStart);              // 09:30 - 30
        Assert.Equal(Day.AddHours(11), e.EstWindowEnd);               // 09:30 + 90
    }

    [Fact]
    public void Window_width_falls_back_client_speed_then_tenant_then_60()
    {
        Assert.Equal(20, StopEtaCalculator.ResolveWindowMinutes(20, 45));
        Assert.Equal(45, StopEtaCalculator.ResolveWindowMinutes(null, 45));
        Assert.Equal(60, StopEtaCalculator.ResolveWindowMinutes(null, null));
    }

    [Fact]
    public void Both_job_estimate_is_its_delivery_half_not_its_pickup_half()
    {
        var stops = new List<EtaStop> { Stop(1, 5, pickup: true), Stop(1, 10) };
        var times = StopEtaCalculator.Compute(Day.AddHours(9), [0, 30 * 60], stops);

        var e = Assert.Single(StopEtaCalculator.ToJobEtas(times, new Dictionary<int, (int, int)>()));
        Assert.Equal(Day.AddHours(9).AddMinutes(35), e.EstArrival);   // 09:00 + 5 on site + 30 drive
    }

    // --- R5 flag ---------------------------------------------------------------

    [Fact]
    public void Zero_width_booked_window_never_flags()
    {
        // 203 of 204 Cheetah jobs have start == end; that is not a promise to the customer.
        Assert.False(StopEtaCalculator.IsOutsideBookedWindow(
            Day.AddHours(13), Day.AddHours(15), Day.AddHours(7), Day.AddHours(7)));
    }

    [Fact]
    public void Estimate_reaching_outside_a_real_booked_window_flags()
    {
        Assert.True(StopEtaCalculator.IsOutsideBookedWindow(
            Day.AddHours(11), Day.AddHours(13), Day.AddHours(8), Day.AddHours(12)));
        Assert.False(StopEtaCalculator.IsOutsideBookedWindow(
            Day.AddHours(9), Day.AddHours(11), Day.AddHours(8), Day.AddHours(12)));
    }

    // --- time zone -----------------------------------------------------------------

    [Theory]
    [InlineData(12, -6)] // December: CST
    [InlineData(7, -5)]  // July: CDT
    public void Central_Standard_Time_gives_the_US_Central_offset_for_HERE(int month, int offsetHours)
    {
        var local = new DateTime(2026, month, 21, 7, 0, 0);

        var o = StopEtaCalculator.TenantLocalToOffset(local, "Central Standard Time");

        Assert.Equal(TimeSpan.FromHours(offsetHours), o.Offset);
        Assert.Equal(local, o.DateTime); // the wall-clock time is not shifted
    }

    [Fact]
    public void Unknown_zone_falls_back_to_utc_offset_without_throwing()
        => Assert.Equal(TimeSpan.Zero, StopEtaCalculator.TenantLocalToOffset(Day, "Not/AZone").Offset);
}
