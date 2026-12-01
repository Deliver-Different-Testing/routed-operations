using RoutedOperations.Core.Application.Services.BulkImport;
using RoutedOperations.Core.Domain.Despatch;

namespace RoutedOperations.Tests.Services.BulkImport;

// US spec M1/M3: the pure rating rules. Each test names the business rule it
// protects; flipping the rule turns the test red.
public class UsBulkRatingTests
{
    private const string PickupLat = "39.5287132";
    private const string PickupLng = "-119.8175988";
    private const string DropLat = "33.5873885";
    private const string DropLng = "-117.7268957";

    private static readonly UsRateOrigin Region = new("38.9", "-94.5", 64030, "Missouri");

    private static TblBulkJob Row(int speed = 421, string? pickupLat = PickupLat, string? pickupLng = PickupLng, string zip = "92656") => new()
    {
        JobNumber = "J1",
        ClientId = 1,
        Speed = speed,
        BookDate = new DateTime(2026, 12, 1),
        BookTime = new DateTime(2026, 12, 1, 9, 0, 0),
        PickUpLatitude = pickupLat,
        PickUpLongitude = pickupLng,
        PickupAddressLine6 = "Nevada",
        PickupAddressLine7 = "89501",
        DeliveryLatitude = DropLat,
        DeliveryLongitude = DropLng,
        DeliveryAddressLine6 = "CA",
        DeliveryAddressLine7 = zip,
        ToPostCode = int.TryParse(zip, out var z) ? z : 0,   // the factory's ParseNullableIntSafe ?? 0
        Qty = 2,
        Weight = 4m,
        Length = 50m,
        Width = 40m,
        Height = 30m,
        Size = 3,
    };

    private static ExceleratorRateRow Rate(int speed, decimal? rate) => new() { JobTypeID = speed, Rate = rate };

    private static readonly IReadOnlyDictionary<int, string> Speeds = new Dictionary<int, string> { [421] = "Same Day", [399] = "Van" };

    // ---- miles (mirrors WebAPI GetDistanceAsync(miles: true)) ----

    [Theory]
    [InlineData(0f, 1)]          // a route came back but it is under 1 km: the booking page bills 1 mile
    [InlineData(999f, 1)]
    [InlineData(1000f, 1)]       // 0.62 mi rounds to 1
    [InlineData(16093.44f, 10)]  // 10 mi exactly
    [InlineData(2414.016f, 2)]   // 1.5 mi rounds up
    [InlineData(2000f, 1)]       // 1.24 mi rounds down
    [InlineData(772485f, 480)]
    public void Miles_follow_the_booking_page_rule(float meters, int miles) =>
        Assert.Equal(miles, UsBulkRating.MilesFromCarMeters(meters));

    // ---- speed match ----

    [Fact]
    public void The_rate_is_the_one_for_the_rows_own_speed_not_the_first_row()
    {
        var rows = new[] { Rate(399, 1443.74m), Rate(421, 88.50m) };
        Assert.Equal(88.50m, UsBulkRating.PickRate(rows, 421));
    }

    [Fact]
    public void A_proc_result_without_the_rows_speed_is_no_rate()
    {
        // The old code fell back to FirstOrDefault, pricing a Same Day row at the Van price.
        var rows = new[] { Rate(399, 1443.74m) };
        Assert.Null(UsBulkRating.PickRate(rows, 421));
    }

    [Fact]
    public void A_zero_rate_is_no_rate() =>
        Assert.Null(UsBulkRating.PickRate(new[] { Rate(421, 0m) }, 421));

    // ---- origin / distance ----

    [Fact]
    public async Task Distance_is_measured_from_the_rows_pickup_point()
    {
        var asked = new List<(string From, string To)>();
        await UsBulkRating.RateAsync(new[] { Row() }, Region, Speeds, UsBulkRating.StateName,
            (f, t) => { asked.Add((f, t)); return Task.FromResult<int?>(480); },
            _ => Task.FromResult<IReadOnlyList<ExceleratorRateRow>>(new[] { Rate(421, 50m) }));

        Assert.Equal(("39.5287132,-119.8175988", "33.5873885,-117.7268957"), Assert.Single(asked));
    }

    [Fact]
    public async Task Without_a_pickup_point_distance_is_from_the_schedule_region_not_the_delivery_zip()
    {
        var asked = new List<string>();
        await UsBulkRating.RateAsync(new[] { Row(pickupLat: null, pickupLng: null) }, Region, Speeds, UsBulkRating.StateName,
            (f, _) => { asked.Add(f); return Task.FromResult<int?>(12); },
            _ => Task.FromResult<IReadOnlyList<ExceleratorRateRow>>(new[] { Rate(421, 50m) }));

        Assert.Equal("38.9,-94.5", Assert.Single(asked));
    }

    [Fact]
    public async Task No_distance_at_all_is_a_no_rate_row_with_a_reason_and_no_proc_call()
    {
        int procCalls = 0;
        var outcome = (await UsBulkRating.RateAsync(new[] { Row(pickupLat: null, pickupLng: null) }, null, Speeds, UsBulkRating.StateName,
            (_, _) => Task.FromResult<int?>(5),
            _ => { procCalls++; return Task.FromResult<IReadOnlyList<ExceleratorRateRow>>(Array.Empty<ExceleratorRateRow>()); })).Values.Single();

        Assert.Null(outcome.Rate);
        Assert.StartsWith("No rate for Same Day to 92656", outcome.Error);
        Assert.Contains("distance", outcome.Error);
        Assert.Equal(0, procCalls);
    }

    [Fact]
    public async Task No_route_from_HERE_is_a_no_rate_row()
    {
        var outcome = (await UsBulkRating.RateAsync(new[] { Row() }, Region, Speeds, UsBulkRating.StateName,
            (_, _) => Task.FromResult<int?>(null),
            _ => Task.FromResult<IReadOnlyList<ExceleratorRateRow>>(new[] { Rate(421, 50m) }))).Values.Single();

        Assert.Null(outcome.Rate);
        Assert.Contains("distance", outcome.Error);
    }

    // ---- proc inputs ----

    [Fact]
    public async Task Proc_inputs_mirror_the_booking_page()
    {
        ExceleratorRateRequest? sent = null;
        await UsBulkRating.RateAsync(new[] { Row() }, Region, Speeds, UsBulkRating.StateName,
            (_, _) => Task.FromResult<int?>(480),
            r => { sent = r; return Task.FromResult<IReadOnlyList<ExceleratorRateRow>>(new[] { Rate(421, 50m) }); });

        Assert.NotNull(sent);
        Assert.Equal(1, sent!.ClientId);
        Assert.Equal(89501, sent.FromZipCode);
        Assert.Equal("Nevada", sent.FromState);
        Assert.Equal(92656, sent.ToZipCode);
        Assert.Equal("California", sent.ToState);          // the row's "CA" sent as the full name, like HERE's state
        Assert.Equal(480m, sent.TotalDistance);
        Assert.Equal(8m, sent.TotalWeight);                 // weight x units
        Assert.Equal(2, sent.Quantity);
        Assert.Equal(69.48m, sent.Cubic);                   // 50 x 40 x 30 in x 0.000579 = 34.74 ft3 per unit x 2
        Assert.Equal("34.74,34.74", sent.CubicList);        // per-unit cubic once per unit, as WebAPI GetVolumeWeight
        Assert.Equal(new DateTime(2026, 12, 1, 9, 0, 0), sent.DateTime);  // schedule start on the book date
        Assert.Equal(3, sent.VehicleSizeId);                // the row's estimated Size
    }

    [Fact]
    public async Task Identical_calls_are_made_once_per_batch()
    {
        int miles = 0, proc = 0;
        var a = Row(); var b = Row(); b.JobNumber = "J2";
        var outcomes = await UsBulkRating.RateAsync(new[] { a, b }, Region, Speeds, UsBulkRating.StateName,
            (_, _) => { miles++; return Task.FromResult<int?>(480); },
            _ => { proc++; return Task.FromResult<IReadOnlyList<ExceleratorRateRow>>(new[] { Rate(421, 50m) }); });

        Assert.Equal(1, miles);
        Assert.Equal(1, proc);
        Assert.All(outcomes.Values, o => Assert.Equal(50m, o.Rate));
    }

    // F4: US dimensions are inches and the proc expects cubic feet, the same
    // figure the booking page sends (booking.model.ts calcCubic: toFixed(3) of
    // L x W x H x 0.000579). The old /1,000,000 (cm3 to m3) under-stated a US
    // carton about 579 times, which can pick a smaller vehicle or a cheaper rate.
    [Theory]
    [InlineData(50, 40, 30, 34.74)]    // 60000 in3
    [InlineData(10, 12, 15, 1.042)]    // 1800 in3 = 1.0422 ft3, kept to 3 places like toFixed(3)
    [InlineData(12, 12, 12, 1.001)]    // a 1 ft cube is 0.000579 x 1728 = 1.000512
    public void Unit_cubic_is_cubic_feet_like_the_booking_page(double l, double w, double h, double expected) =>
        Assert.Equal((decimal)expected, UsBulkRating.UnitCubic((decimal)l, (decimal)w, (decimal)h));

    [Theory]
    [InlineData(null, 10d, 10d)]
    [InlineData(0d, 10d, 10d)]
    public void Unit_cubic_is_zero_when_a_dimension_is_missing(double? l, double w, double h) =>
        Assert.Equal(0m, UsBulkRating.UnitCubic((decimal?)l, (decimal)w, (decimal)h));

    // F9: the proc's ZIP params are int. ZIP+4 or padded values used to fail
    // int.TryParse, which made the row "ZIP is missing" and unpriced.
    [Theory]
    [InlineData("64030-1234", 64030)]
    [InlineData(" 64030 ", 64030)]
    [InlineData("640301234", 64030)]
    [InlineData("64030", 64030)]
    [InlineData("0501", 501)]          // short value falls back to the plain parse, as before
    [InlineData("", null)]
    [InlineData(null, null)]
    [InlineData("ABCDE", null)]
    public void Zip_takes_the_first_five_digits(string? value, int? expected) =>
        Assert.Equal(expected, UsBulkRating.ParseZip(value));

    [Fact]
    public async Task Zip_plus_four_and_padded_zips_reach_the_proc_as_five_digits()
    {
        ExceleratorRateRequest? sent = null;
        var row = Row(zip: "92656-0001"); row.PickupAddressLine7 = " 89501 ";
        var outcomes = await UsBulkRating.RateAsync(new[] { row }, Region, Speeds, UsBulkRating.StateName,
            (_, _) => Task.FromResult<int?>(480),
            r => { sent = r; return Task.FromResult<IReadOnlyList<ExceleratorRateRow>>(new[] { Rate(421, 50m) }); });

        Assert.Equal(89501, sent!.FromZipCode);
        Assert.Equal(92656, sent.ToZipCode);
        Assert.Equal(50m, outcomes[row].Rate);
    }

    [Fact]
    public void State_codes_become_full_names_and_names_pass_through()
    {
        Assert.Equal("Missouri", UsBulkRating.StateName("MO"));
        Assert.Equal("Missouri", UsBulkRating.StateName("Missouri"));
        Assert.Null(UsBulkRating.StateName(" "));
    }
}
