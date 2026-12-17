// US spec M1: rate every US routed Bulk Import row the way the booking page
// does (WebAPI JobRepository.GetUSRatesAsync -> DD_stpGetExceleratorRates).
//
// This file holds the pure parts (inputs, distance rule, speed pick, error
// text) and the per-batch loop. The DB and HERE calls are passed in, so the
// loop is unit-tested without a database; BulkImportRatingService wires the
// real calls in PriceExceleratorJobsAsync (US in miles, AU in km).

using System.Globalization;
using RoutedOperations.Core.Domain.Despatch;

namespace RoutedOperations.Core.Application.Services.BulkImport;

/// <summary>
/// One row of dbo.DD_stpGetExceleratorRates. Column names and types match the
/// proc's first result set (sys.dm_exec_describe_first_result_set_for_object),
/// read with Database.SqlQueryRaw, so no EF model entry is needed.
/// </summary>
public sealed class ExceleratorRateRow
{
    public int? JobTypeID { get; set; }
    public string? Name { get; set; }
    public string? Description { get; set; }
    public decimal? Rate { get; set; }
    public decimal? SaleRate { get; set; }
    public decimal? Fuel { get; set; }
    public decimal? DriverPay { get; set; }
    public decimal? DriverFuel { get; set; }
    public string? Availability { get; set; }
    public string? AvailabilityColour { get; set; }
    public DateTime? BookDate { get; set; }
    public int? Duration { get; set; }
    public string? Notes { get; set; }
    public string? PublicDescription { get; set; }
    public int? AccessorialChargeGroupID { get; set; }
}

/// <summary>
/// The varying inputs of one DD_stpGetExceleratorRates call. A record, so two
/// rows that would make the same call share one result (spec: cache
/// identical calls). The fixed inputs are sent by the caller as constants,
/// matching the booking page: TotalPallets / ExtraStopOffs / PickupWaitTime /
/// DeliveryWaitTime NULL, DangerousGoods 0, DryIceWeight 0, DimensionsType NULL.
/// </summary>
public sealed record ExceleratorRateRequest(
    int ClientId,
    int FromZipCode,
    string? FromState,
    decimal FromLat,
    decimal FromLong,
    int ToZipCode,
    string? ToState,
    decimal ToLat,
    decimal ToLong,
    decimal TotalDistance,
    decimal TotalWeight,
    int Quantity,
    decimal Cubic,
    DateTime DateTime,
    int VehicleSizeId,
    string CubicList);

/// <summary>Where a row is picked up from, for distance and the From* proc inputs.</summary>
public sealed record UsRateOrigin(string? Latitude, string? Longitude, int? ZipCode, string? State);

/// <summary>Result for one row: a Rate, or a reason it has none.</summary>
public sealed record UsRateOutcome(decimal? Rate, string? Error);

public static class UsBulkRating
{
    /// <summary>
    /// Mirrors WebAPI JobRepository.GetDistanceAsync(miles: true) for a route
    /// that came back: car-section metres under 1000 count as 1 mile, else
    /// Math.Round(metres / 1609.344) (default banker's rounding, as WebAPI).
    /// </summary>
    public static int MilesFromCarMeters(float totalCarMeters) =>
        totalCarMeters < 1000 ? 1 : (int)Math.Round(totalCarMeters / 1609.344);

    /// <summary>
    /// Mirrors WebAPI JobRepository.GetDistanceAsync(miles: false), used for
    /// NZ and AU: car-section metres under 1000 count as 1 km, else
    /// Math.Round(metres / 1000).
    /// </summary>
    public static int KmFromCarMeters(float totalCarMeters) =>
        totalCarMeters < 1000 ? 1 : (int)Math.Round(totalCarMeters / 1000.0);

    /// <summary>
    /// The rate for the row's own speed. Never FirstOrDefault over all speeds:
    /// another speed's price is not this row's price. A zero or missing Rate
    /// counts as no rate.
    /// </summary>
    public static decimal? PickRate(IEnumerable<ExceleratorRateRow> rows, int speedId) =>
        rows.FirstOrDefault(r => r.JobTypeID == speedId && r.Rate > 0)?.Rate;

    /// <summary>The proc row for the job's own speed, whatever its Rate (driver pay can exist without a sell rate).</summary>
    public static ExceleratorRateRow? PickRateRow(IEnumerable<ExceleratorRateRow> rows, int speedId) =>
        rows.FirstOrDefault(r => r.JobTypeID == speedId);

    /// <summary>
    /// "No rate for (speed) to (ZIP)", plus " on (vehicle)" when the vehicle is known (UC-1171), so a
    /// missing rate can be told apart from a vehicle the client has no rate for.
    /// </summary>
    public static string NoRateMessage(string speedName, string zip, string? vehicleName = null) =>
        string.IsNullOrWhiteSpace(vehicleName) ? $"No rate for {speedName} to {zip}" : $"No rate for {speedName} to {zip} on {vehicleName.Trim()}";

    /// <summary>The name of the row's vehicle (its Size) from <paramref name="vehicleNames"/>, or null.</summary>
    public static string? VehicleName(TblBulkJob job, IReadOnlyDictionary<int, string>? vehicleNames) =>
        job.Size is { } size && vehicleNames != null && vehicleNames.TryGetValue(size, out var name) && !string.IsNullOrWhiteSpace(name) ? name : null;

    public static string NoDistanceMessage(string speedName, string zip) =>
        $"{NoRateMessage(speedName, zip)}: the distance could not be worked out (pickup or delivery location missing).";

    /// <summary>
    /// Row pickup when it has a usable lat/lng, else the schedule region's
    /// from-address (spec M1). Never the delivery ZIP centroid. ZIP and state
    /// come from the row when it has them, else from the region.
    /// </summary>
    public static UsRateOrigin PickOrigin(TblBulkJob job, UsRateOrigin? region)
    {
        var rowZip = ParseZip(job.PickupAddressLine7) ?? (job.FromPostCode is > 0 ? job.FromPostCode : null);
        var rowState = string.IsNullOrWhiteSpace(job.PickupAddressLine6) ? null : job.PickupAddressLine6.Trim();
        var rowHasPoint = LatLng(job.PickUpLatitude, job.PickUpLongitude) != null;

        return new UsRateOrigin(
            rowHasPoint ? job.PickUpLatitude : region?.Latitude,
            rowHasPoint ? job.PickUpLongitude : region?.Longitude,
            rowZip ?? region?.ZipCode,
            rowState ?? region?.State);
    }

    /// <summary>"lat,lng" for HERE, or null when either part is blank, unparseable or 0.</summary>
    public static string? LatLng(string? lat, string? lng) =>
        ParseCoord(lat) is { } a && ParseCoord(lng) is { } o ? $"{a.ToString(CultureInfo.InvariantCulture)},{o.ToString(CultureInfo.InvariantCulture)}" : null;

    /// <summary>
    /// The proc inputs from the row, mirroring WebAPI GetExceleratorRatesAsync:
    /// Quantity = units, TotalWeight = weight x units, Cubic = per-unit cubic x
    /// units, CubicList = per-unit cubic once per unit joined with ",",
    /// DateTime = the row's BookTime (schedule start on the book date),
    /// VehicleSizeID = the row's Size (US: BulkVehicleDefault.Pick). Per-unit cubic is
    /// <see cref="UnitCubic"/>. Returns null when a ZIP is missing (the proc's
    /// ZIPs are int), unless <paramref name="zipOptional"/> (AU): the postcode
    /// only drives zone, congestion and polygon rates, so a row without one is
    /// still rated on distance with ZIP 0. <paramref name="metric"/> (AU) reads
    /// the dimensions as cm and sends cubic metres, see <see cref="UnitCubic"/>.
    /// </summary>
    public static ExceleratorRateRequest? BuildRequest(
        TblBulkJob job, UsRateOrigin origin, string? fromState, string? toState, int miles, bool zipOptional = false, bool metric = false)
    {
        var toZip = ParseZip(job.DeliveryAddressLine7) ?? (job.ToPostCode is > 0 ? job.ToPostCode : null);
        if (zipOptional)
        {
            toZip ??= 0;
            origin = origin with { ZipCode = origin.ZipCode ?? 0 };
        }
        if (origin.ZipCode is not { } fromZip || toZip is not { } toZipValue)
        {
            return null;
        }

        var qty = job.Qty is > 0 ? job.Qty.Value : 1;
        var unitCubic = UnitCubic(job.Length, job.Width, job.Height, metric);

        return new ExceleratorRateRequest(
            job.ClientId,
            fromZip,
            fromState,
            ParseCoord(origin.Latitude) ?? 0m,
            ParseCoord(origin.Longitude) ?? 0m,
            toZipValue,
            toState,
            ParseCoord(job.DeliveryLatitude) ?? 0m,
            ParseCoord(job.DeliveryLongitude) ?? 0m,
            miles,
            (job.Weight ?? 0m) * qty,
            qty,
            unitCubic * qty,
            job.BookTime,
            job.Size ?? 0,
            string.Join(",", Enumerable.Repeat(unitCubic.ToString(metric ? "0.####" : "0.###", CultureInfo.InvariantCulture), qty)));
    }

    /// <summary>
    /// Rates every row. Identical distance pairs and identical proc inputs are
    /// asked for once per batch. <paramref name="milesBetween"/> returns null
    /// when no route came back; <paramref name="stateName"/> turns a 2-letter
    /// code into the full name the booking page sends (it passes names through).
    /// </summary>
    public static async Task<Dictionary<TblBulkJob, UsRateOutcome>> RateAsync(
        IReadOnlyList<TblBulkJob> jobs,
        UsRateOrigin? regionOrigin,
        IReadOnlyDictionary<int, string> speedNames,
        Func<string?, string?> stateName,
        Func<string, string, Task<int?>> milesBetween,
        Func<ExceleratorRateRequest, Task<IReadOnlyList<ExceleratorRateRow>>> callRates,
        bool zipOptional = false,
        bool metric = false,
        IReadOnlyDictionary<int, string>? vehicleNames = null)
    {
        var outcomes = new Dictionary<TblBulkJob, UsRateOutcome>(ReferenceEqualityComparer.Instance);
        var milesCache = new Dictionary<(string, string), int?>();
        var rateCache = new Dictionary<ExceleratorRateRequest, IReadOnlyList<ExceleratorRateRow>>();

        foreach (var job in jobs)
        {
            var speedName = speedNames.TryGetValue(job.Speed, out var n) && !string.IsNullOrWhiteSpace(n) ? n : $"speed {job.Speed}";
            var zip = !string.IsNullOrWhiteSpace(job.DeliveryAddressLine7) ? job.DeliveryAddressLine7.Trim() : job.ToPostCode?.ToString() ?? "(no ZIP)";

            var origin = PickOrigin(job, regionOrigin);
            var from = LatLng(origin.Latitude, origin.Longitude);
            var to = LatLng(job.DeliveryLatitude, job.DeliveryLongitude);
            if (from == null || to == null)
            {
                outcomes[job] = new UsRateOutcome(null, NoDistanceMessage(speedName, zip));
                continue;
            }

            if (!milesCache.TryGetValue((from, to), out var miles))
            {
                miles = await milesBetween(from, to);
                milesCache[(from, to)] = miles;
            }
            if (miles is not { } m)
            {
                outcomes[job] = new UsRateOutcome(null, NoDistanceMessage(speedName, zip));
                continue;
            }

            var request = BuildRequest(job, origin, stateName(origin.State), stateName(job.DeliveryAddressLine6), m, zipOptional, metric);
            if (request == null)
            {
                outcomes[job] = new UsRateOutcome(null, $"{NoRateMessage(speedName, zip)}: the pickup or delivery ZIP is missing.");
                continue;
            }

            if (!rateCache.TryGetValue(request, out var rows))
            {
                rows = await callRates(request);
                rateCache[request] = rows;
            }

            var rate = PickRate(rows, job.Speed);
            outcomes[job] = rate.HasValue
                ? new UsRateOutcome(rate, null)
                : new UsRateOutcome(null, NoRateMessage(speedName, zip, VehicleName(job, vehicleNames)));
        }

        return outcomes;
    }

    /// <summary>
    /// The booking page sends HERE's full state name ("Missouri") as
    /// @FromState / @ToState; routed rows carry the 2-letter code on the
    /// delivery side ("MO"). The proc compares CongestionCharges.StateName to
    /// the raw value, so a code would miss. This is the USPS -> name list of
    /// dbo.FipsState (50 states + DC); it lives here because the app login
    /// (InternetUser) has no SELECT on FipsState. A value that is not a known
    /// code is passed through unchanged.
    /// </summary>
    public static string? StateName(string? stateOrCode)
    {
        if (string.IsNullOrWhiteSpace(stateOrCode))
        {
            return null;
        }

        var trimmed = stateOrCode.Trim();
        return StateNames.TryGetValue(trimmed, out var name) ? name : trimmed;
    }

    /// <summary>AU: state codes ("WA", "NT") are not US ones, so they go to the proc as typed.</summary>
    public static string? StatePassThrough(string? state) => string.IsNullOrWhiteSpace(state) ? null : state.Trim();

    private static readonly Dictionary<string, string> StateNames = new(StringComparer.OrdinalIgnoreCase)
    {
        ["AL"] = "Alabama", ["AK"] = "Alaska", ["AZ"] = "Arizona", ["AR"] = "Arkansas", ["CA"] = "California",
        ["CO"] = "Colorado", ["CT"] = "Connecticut", ["DE"] = "Delaware", ["DC"] = "District of Columbia",
        ["FL"] = "Florida", ["GA"] = "Georgia", ["HI"] = "Hawaii", ["ID"] = "Idaho", ["IL"] = "Illinois",
        ["IN"] = "Indiana", ["IA"] = "Iowa", ["KS"] = "Kansas", ["KY"] = "Kentucky", ["LA"] = "Louisiana",
        ["ME"] = "Maine", ["MD"] = "Maryland", ["MA"] = "Massachusetts", ["MI"] = "Michigan", ["MN"] = "Minnesota",
        ["MS"] = "Mississippi", ["MO"] = "Missouri", ["MT"] = "Montana", ["NE"] = "Nebraska", ["NV"] = "Nevada",
        ["NH"] = "New Hampshire", ["NJ"] = "New Jersey", ["NM"] = "New Mexico", ["NY"] = "New York",
        ["NC"] = "North Carolina", ["ND"] = "North Dakota", ["OH"] = "Ohio", ["OK"] = "Oklahoma", ["OR"] = "Oregon",
        ["PA"] = "Pennsylvania", ["RI"] = "Rhode Island", ["SC"] = "South Carolina", ["SD"] = "South Dakota",
        ["TN"] = "Tennessee", ["TX"] = "Texas", ["UT"] = "Utah", ["VT"] = "Vermont", ["VA"] = "Virginia",
        ["WA"] = "Washington", ["WV"] = "West Virginia", ["WI"] = "Wisconsin", ["WY"] = "Wyoming"
    };

    /// <summary>
    /// Cubic feet of one US item, exactly as the booking page sends it: booking
    /// ClientApp BookPage/booking.model.ts calcCubic is
    /// toFixed(3) of L x W x H x 0.000579 (inches to ft3, the US units label is
    /// in / lb / ft3), and WebAPI JobRepository.GetExceleratorRatesAsync passes
    /// that per-item figure through as Cubic (x units) and CubicList (once per
    /// unit). 0 when a dimension is missing or not positive (calcCubic null,
    /// lineCubic 0). Same factor as <see cref="P2PItemCalculator.UsCubicFactor"/>.
    /// With <paramref name="metric"/> (AU) the dimensions are cm and the figure is
    /// cubic metres, as WebAPI Package.ResolveCubicMetres: L x W x H / 1,000,000
    /// to 4 decimals, never below 0.0001 for a package that has dimensions.
    /// </summary>
    public static decimal UnitCubic(decimal? length, decimal? width, decimal? height, bool metric = false)
    {
        if (!(length > 0 && width > 0 && height > 0))
        {
            return 0m;
        }

        if (!metric)
        {
            return Math.Round(length.Value * width.Value * height.Value * P2PItemCalculator.UsCubicFactor, 3, MidpointRounding.AwayFromZero);
        }

        return Math.Max(0.0001m, Math.Round(length.Value * width.Value * height.Value * P2PItemCalculator.NzCubicFactor, 4, MidpointRounding.AwayFromZero));
    }

    /// <summary>
    /// The 5-digit ZIP the proc takes as int. Trims, and for ZIP+4
    /// ("64030-1234") or any value that starts with 5 digits keeps those 5.
    /// Anything else falls back to a plain int parse.
    /// </summary>
    public static int? ParseZip(string? value)
    {
        var trimmed = value?.Trim();
        if (trimmed is { Length: >= 5 } && trimmed.Take(5).All(char.IsAsciiDigit))
        {
            return int.Parse(trimmed.AsSpan(0, 5), NumberStyles.None, CultureInfo.InvariantCulture);
        }

        return ParseInt(trimmed);
    }

    private static int? ParseInt(string? value) =>
        int.TryParse(value?.Trim(), NumberStyles.Integer, CultureInfo.InvariantCulture, out var v) ? v : null;

    private static decimal? ParseCoord(string? value) =>
        decimal.TryParse(value?.Trim(), NumberStyles.Float, CultureInfo.InvariantCulture, out var v) && v != 0 ? v : null;
}
