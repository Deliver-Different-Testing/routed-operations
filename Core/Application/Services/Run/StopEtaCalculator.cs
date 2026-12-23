using System.Globalization;

namespace RoutedOperations.Core.Application.Services.Run;

/// <summary>Where a stop is on a job: the pickup end or the delivery end.</summary>
public enum EtaStopKind : byte
{
    Delivery = 1,
    Pickup = 2,
    Both = 3,
}

/// <summary>The job facts the ETA pass reads. One per job on the run, in run order.</summary>
public sealed record EtaJob(
    int BulkJobId,
    byte? StopKind,
    string? PickUpLatitude,
    string? PickUpLongitude,
    string? DeliveryLatitude,
    string? DeliveryLongitude,
    int PickupStopMinutes,
    int DeliveryStopMinutes);

/// <summary>
/// One job's stop-minute inputs from dbo.RO_stpBulkJobStopMinutes: the rate's
/// extra-charge WaitTimeIncluded (one value for both halves) and the service's
/// tucJobType.PickupStopMinutes / DeliveryStopMinutes. NULL or 0 = not set.
/// DeliveryPerPiece = ServiceDelivery is minutes per piece, for Pieces
/// (tblBulkJob.Qty) pieces.
/// </summary>
public sealed record JobStopMinutes(
    int? Rate, int? ServicePickup, int? ServiceDelivery, bool DeliveryPerPiece = false, int? Pieces = null);

/// <summary>
/// Resolved minutes and source ("rate" | "service" | "default") for each half of
/// a job. DeliveryPieces is the piece count DeliveryMinutes was multiplied by,
/// null when it is a flat value.
/// </summary>
public readonly record struct ResolvedStopMinutes(
    int PickupMinutes, string PickupSource, int DeliveryMinutes, string DeliverySource, int? DeliveryPieces = null);

public readonly record struct EtaPoint(double Lat, double Lng);

/// <summary>One physical stop on the run. A "both" job gives two: pickup then delivery.</summary>
public sealed record EtaStop(int BulkJobId, bool IsPickupHalf, EtaPoint Point, int StopMinutes);

/// <summary>Computed times for one stop.</summary>
public sealed record EtaStopTimes(EtaStop Stop, DateTime Arrival, DateTime Departure);

/// <summary>What RunEtaService writes to the job's Est* columns.</summary>
public sealed record JobEta(
    int BulkJobId,
    DateTime EstArrival,
    DateTime EstDeparture,
    DateTime EstWindowStart,
    DateTime EstWindowEnd);

/// <summary>
/// Part 3 (estimated delivery window per stop), pure arithmetic only so it can
/// be tested without a database or HERE. DESIGN.md section 2.3 / spec R1-R4.
///
/// All times are naive tenant-local DateTimes (same convention as
/// tblBulkJob.DeliveryWindowStart). Adding seconds to a naive local time is the
/// arithmetic the spec asks for; the zone is only needed to build the HERE
/// departureTime (TenantLocalToOffset).
/// </summary>
public static class StopEtaCalculator
{
    /// <summary>Stop minutes when none of the rate, the service and tblSetting.DefaultStopMinutes has a value.</summary>
    public const int FallbackStopMinutes = 5;

    /// <summary>
    /// Early / late minutes when neither the client speed nor tblSetting has them.
    /// TODO(RB-D2): window width. Spec recommendation is client-speed
    /// TrackingEtaEarly/LateMinutes, else tblSetting defaults, else 60 / 60.
    /// If Steve picks a different width, change this constant (and the
    /// COALESCE in RunEtaService.LoadAsync).
    /// </summary>
    public const int FallbackWindowMinutes = 60;

    /// <summary>Run start when tblBulkRun.PlannedStartTime is NULL and no job has a ready / book time.</summary>
    public static readonly TimeSpan FallbackStartTime = new(7, 0, 0);

    public const string SourceRate = "rate";
    public const string SourceService = "service";
    public const string SourceDefault = "default";

    // Same thresholds as RoutedOperations.Client/src/lib/stopKind.ts.
    public const double HubRadiusMetres = 150;
    public const int HubMinJobs = 3;

    // ------------------------------------------------------------------ stop minutes

    /// <summary>
    /// Stop time per service (R3): the rate's extra-charge WaitTimeIncluded,
    /// else the service's minutes for this half, else the tenant default,
    /// else 5. NULL and 0 both mean "not set" at each level.
    /// </summary>
    public static (int Minutes, string Source) ResolveStopMinutes(int? rateMinutes, int? serviceMinutes, int? tenantDefault)
    {
        if (rateMinutes is > 0)
        {
            return (rateMinutes.Value, SourceRate);
        }

        if (serviceMinutes is > 0)
        {
            return (serviceMinutes.Value, SourceService);
        }

        return (tenantDefault is > 0 ? tenantDefault.Value : FallbackStopMinutes, SourceDefault);
    }

    /// <summary>
    /// Both halves of one job: the pickup half uses the service's pickup
    /// minutes and the delivery half its delivery minutes. A half the service
    /// leaves blank falls to the tenant default; the other half's value is
    /// never copied (D3). A per-piece service multiplies its delivery minutes
    /// by the job's pieces (no count = 1); a rate or default value is never
    /// multiplied. Shared by RunEtaService (estimate) and JobService
    /// (job detail) so the two cannot disagree. job is null when the proc
    /// returned no row (no speed, or not SQL Server).
    /// </summary>
    public static ResolvedStopMinutes ResolveJobStopMinutes(JobStopMinutes? job, int? tenantDefault)
    {
        var (pickup, pickupSource) = ResolveStopMinutes(job?.Rate, job?.ServicePickup, tenantDefault);
        var (delivery, deliverySource) = ResolveStopMinutes(job?.Rate, job?.ServiceDelivery, tenantDefault);
        if (deliverySource != SourceService || job is not { DeliveryPerPiece: true })
        {
            return new ResolvedStopMinutes(pickup, pickupSource, delivery, deliverySource);
        }

        var pieces = Math.Max(job.Pieces ?? 1, 1);
        return new ResolvedStopMinutes(pickup, pickupSource, delivery * pieces, deliverySource, pieces);
    }

    /// <summary>Pickup halves use the pickup value, delivery halves the delivery value.</summary>
    public static int MinutesForStop(bool isPickupHalf, int pickupMinutes, int deliveryMinutes)
        => isPickupHalf ? pickupMinutes : deliveryMinutes;

    /// <summary>R4 / D2: client speed, else tenant default, else 60. NULL or below 0 = not set.</summary>
    public static int ResolveWindowMinutes(int? clientSpeed, int? tenantDefault)
    {
        if (clientSpeed is >= 0)
        {
            return clientSpeed.Value;
        }

        return tenantDefault is >= 0 ? tenantDefault.Value : FallbackWindowMinutes;
    }

    // ------------------------------------------------------------------ run start

    /// <summary>
    /// R2: PlannedStartTime on the run date, else the earliest ready / book
    /// time of the run's jobs, else 07:00. readyTimes are the jobs'
    /// COALESCE(PickupReadyDateTime, BookTime) values; only their time of day is used.
    /// A time of exactly 00:00 is a date-only value (no time was booked), not a
    /// midnight start, so it is ignored (review item 10).
    /// </summary>
    public static DateTime ResolveRunStart(DateTime runDate, TimeSpan? plannedStart, IEnumerable<DateTime?> readyTimes)
    {
        if (plannedStart is { } planned)
        {
            return runDate.Date.Add(planned);
        }

        var earliest = readyTimes
            .Where(t => t.HasValue && t.Value.TimeOfDay != TimeSpan.Zero)
            .Select(t => t!.Value.TimeOfDay)
            .DefaultIfEmpty(FallbackStartTime)
            .Min();
        return runDate.Date.Add(earliest);
    }

    // ------------------------------------------------------------------ stop kind (port of lib/stopKind.ts)

    /// <summary>Same parse as the client: empty, non-numeric and 0 mean "no coordinate".</summary>
    public static double? ParseCoord(string? raw)
    {
        if (string.IsNullOrWhiteSpace(raw))
        {
            return null;
        }

        return double.TryParse(raw, NumberStyles.Float, CultureInfo.InvariantCulture, out var n)
            && double.IsFinite(n) && n != 0
            ? n
            : null;
    }

    public static EtaPoint? PickupPoint(EtaJob j)
        => ParseCoord(j.PickUpLatitude) is { } lat && ParseCoord(j.PickUpLongitude) is { } lng ? new EtaPoint(lat, lng) : null;

    public static EtaPoint? DeliveryPoint(EtaJob j)
        => ParseCoord(j.DeliveryLatitude) is { } lat && ParseCoord(j.DeliveryLongitude) is { } lng ? new EtaPoint(lat, lng) : null;

    public static double DistanceMetres(EtaPoint a, EtaPoint b)
    {
        const double R = 6371000;
        static double ToRad(double d) => d * Math.PI / 180;
        var dLat = ToRad(b.Lat - a.Lat);
        var dLng = ToRad(b.Lng - a.Lng);
        var s = Math.Pow(Math.Sin(dLat / 2), 2)
            + Math.Cos(ToRad(a.Lat)) * Math.Cos(ToRad(b.Lat)) * Math.Pow(Math.Sin(dLng / 2), 2);
        return 2 * R * Math.Asin(Math.Sqrt(s));
    }

    /// <summary>
    /// Where the run leaves from (review item 7): the hub (depot) when the run
    /// has one, using the same FindHubs set as the stop kinds; else the first
    /// job's pickup point; else the first stop. With several hubs the first is
    /// used: FindHubs keeps run order, so that is the hub of the earliest job.
    /// </summary>
    public static EtaPoint? ResolveOrigin(IReadOnlyList<EtaJob> orderedJobs, IReadOnlyList<EtaPoint> hubs, IReadOnlyList<EtaStop> stops)
    {
        if (hubs.Count > 0)
        {
            return hubs[0];
        }

        return orderedJobs.Select(PickupPoint).FirstOrDefault(p => p.HasValue)
            ?? stops.FirstOrDefault()?.Point;
    }

    /// <summary>Pickup points rounded to 3 decimals shared by 3+ jobs; mean point of each group.</summary>
    public static List<EtaPoint> FindHubs(IEnumerable<EtaJob> jobs)
    {
        var groups = new Dictionary<string, List<EtaPoint>>();
        foreach (var j in jobs)
        {
            if (PickupPoint(j) is not { } p)
            {
                continue;
            }

            // toFixed(3) in JS rounds half away from zero for these magnitudes.
            var key = string.Create(CultureInfo.InvariantCulture,
                $"{Math.Round(p.Lat, 3, MidpointRounding.AwayFromZero):F3},{Math.Round(p.Lng, 3, MidpointRounding.AwayFromZero):F3}");
            if (!groups.TryGetValue(key, out var list))
            {
                groups[key] = list = [];
            }

            list.Add(p);
        }

        return [.. groups.Values
            .Where(l => l.Count >= HubMinJobs)
            .Select(l => new EtaPoint(l.Average(p => p.Lat), l.Average(p => p.Lng)))];
    }

    /// <summary>Rules 1-6 of lib/stopKind.ts for one job against a known hub set.</summary>
    public static EtaStopKind Classify(EtaJob job, IReadOnlyList<EtaPoint> hubs)
    {
        if (job.StopKind is 1 or 2 or 3)
        {
            return (EtaStopKind)job.StopKind.Value;
        }

        var from = PickupPoint(job);
        var to = DeliveryPoint(job);
        if (to is null)
        {
            return from is null ? EtaStopKind.Delivery : EtaStopKind.Pickup;
        }

        if (from is null || hubs.Count == 0)
        {
            return EtaStopKind.Delivery;
        }

        var fromHub = hubs.Any(h => DistanceMetres(from.Value, h) <= HubRadiusMetres);
        var toHub = hubs.Any(h => DistanceMetres(to.Value, h) <= HubRadiusMetres);
        if (toHub && !fromHub)
        {
            return EtaStopKind.Pickup;
        }

        return !toHub && !fromHub ? EtaStopKind.Both : EtaStopKind.Delivery;
    }

    /// <summary>
    /// Physical stops in run order. A "both" job gives its pickup half then its
    /// delivery half, next to each other (as buildPlannedStops does on the client).
    /// A stop with no usable coordinate is left out; its job gets no estimate.
    /// </summary>
    public static List<EtaStop> BuildStops(IReadOnlyList<EtaJob> orderedJobs, IReadOnlyList<EtaPoint> hubs)
    {
        var stops = new List<EtaStop>();
        foreach (var j in orderedJobs)
        {
            var kind = Classify(j, hubs);
            if (kind is EtaStopKind.Pickup or EtaStopKind.Both && PickupPoint(j) is { } p)
            {
                stops.Add(new EtaStop(j.BulkJobId, true, p, MinutesForStop(true, j.PickupStopMinutes, j.DeliveryStopMinutes)));
            }

            if (kind is EtaStopKind.Delivery or EtaStopKind.Both && DeliveryPoint(j) is { } d)
            {
                stops.Add(new EtaStop(j.BulkJobId, false, d, MinutesForStop(false, j.PickupStopMinutes, j.DeliveryStopMinutes)));
            }
        }

        return stops;
    }

    // ------------------------------------------------------------------ arrival arithmetic

    /// <summary>
    /// R3: arrival[0] = start + leg[0]; departure[i] = arrival[i] + stopMinutes[i];
    /// arrival[i+1] = departure[i] + leg[i+1]. legSeconds[i] is the drive INTO stop i
    /// (leg 0 = run origin to the first stop), so it has one entry per stop.
    /// </summary>
    public static List<EtaStopTimes> Compute(DateTime start, IReadOnlyList<int> legSeconds, IReadOnlyList<EtaStop> stops)
    {
        if (legSeconds.Count != stops.Count)
        {
            throw new ArgumentException($"Expected {stops.Count} leg times, got {legSeconds.Count}.", nameof(legSeconds));
        }

        var result = new List<EtaStopTimes>(stops.Count);
        var clock = start;
        for (var i = 0; i < stops.Count; i++)
        {
            var arrival = clock.AddSeconds(Math.Max(0, legSeconds[i]));
            var departure = arrival.AddMinutes(stops[i].StopMinutes);
            result.Add(new EtaStopTimes(stops[i], arrival, departure));
            clock = departure;
        }

        return result;
    }

    /// <summary>Arrival rounded DOWN to the quarter hour (R4).</summary>
    public static DateTime Floor15(DateTime t)
        => new(t.Year, t.Month, t.Day, t.Hour, t.Minute / 15 * 15, 0, t.Kind);

    /// <summary>
    /// One estimate per job. The job's own stop is its delivery half (or its only
    /// stop for a pickup job), because the window is the customer's delivery window.
    /// </summary>
    public static List<JobEta> ToJobEtas(IEnumerable<EtaStopTimes> times, IReadOnlyDictionary<int, (int Early, int Late)> windowByJob)
    {
        var byJob = new Dictionary<int, EtaStopTimes>();
        foreach (var t in times)
        {
            // A later (delivery) half replaces the pickup half of the same job.
            if (!byJob.TryGetValue(t.Stop.BulkJobId, out var existing) || existing.Stop.IsPickupHalf)
            {
                byJob[t.Stop.BulkJobId] = t;
            }
        }

        return [.. byJob.Values.Select(t =>
        {
            var (early, late) = windowByJob.TryGetValue(t.Stop.BulkJobId, out var w)
                ? w
                : (FallbackWindowMinutes, FallbackWindowMinutes);
            var anchor = Floor15(t.Arrival);
            return new JobEta(t.Stop.BulkJobId, t.Arrival, t.Departure, anchor.AddMinutes(-early), anchor.AddMinutes(late));
        })];
    }

    /// <summary>
    /// R5 flag: the estimated window reaches outside the booked window. A booked
    /// window with zero or negative width (203 of 204 Cheetah jobs) is not a
    /// window and never flags. Same rule as lib/estWindow.ts on the client.
    /// </summary>
    public static bool IsOutsideBookedWindow(DateTime? estStart, DateTime? estEnd, DateTime? bookedStart, DateTime? bookedEnd)
    {
        if (estStart is null || estEnd is null || bookedStart is null || bookedEnd is null)
        {
            return false;
        }

        if (bookedEnd.Value <= bookedStart.Value)
        {
            return false;
        }

        return estStart.Value < bookedStart.Value || estEnd.Value > bookedEnd.Value;
    }

    // ------------------------------------------------------------------ time zone

    /// <summary>
    /// A naive tenant-local time as an offset time in the tenant's zone, for the
    /// HERE departureTime parameter. Unknown or empty zone ids give UTC.
    /// </summary>
    public static DateTimeOffset TenantLocalToOffset(DateTime local, string? timeZoneId)
    {
        var unspecified = DateTime.SpecifyKind(local, DateTimeKind.Unspecified);
        if (string.IsNullOrWhiteSpace(timeZoneId))
        {
            return new DateTimeOffset(unspecified, TimeSpan.Zero);
        }

        TimeZoneInfo tz;
        try
        {
            tz = TimeZoneInfo.FindSystemTimeZoneById(timeZoneId);
        }
        catch (Exception ex) when (ex is TimeZoneNotFoundException or InvalidTimeZoneException)
        {
            return new DateTimeOffset(unspecified, TimeSpan.Zero);
        }

        return new DateTimeOffset(unspecified, tz.GetUtcOffset(unspecified));
    }
}
