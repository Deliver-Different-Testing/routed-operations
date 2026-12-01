using System.Net;
using System.Net.Http;
using System.Reflection;
using System.Text;
using Microsoft.AspNetCore.Http;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using RoutedOperations.Core.Application.Dtos.BulkImport.Bulk;
using RoutedOperations.Core.Application.Services.BulkImport;
using RoutedOperations.Core.Application.Services.Routing;
using RoutedOperations.Core.Domain;
using RoutedOperations.Core.Domain.Despatch;
using RoutedOperations.Core.Domain.Models;
using RoutedOperations.Infrastructure;

namespace RoutedOperations.Tests.Services.BulkImport;

// US spec M0/M1/M2/M3 at service level. The rating entry point is private and
// ends in SQL calls InMemory cannot run, so a subclass stands in for the three
// database / HERE calls (protected virtual seams) and the private methods are
// reached by reflection (this repo avoids InternalsVisibleTo).
public class BulkImportUsRatingServiceTests
{
    private const int SameDay = 421;
    private const int ScheduleId = 77;
    private const int RegionId = 5;

    private sealed class FakeHttpClientFactory(HttpMessageHandler handler) : IHttpClientFactory
    {
        public HttpClient CreateClient(string name) => new(handler, disposeHandler: false);
    }

    /// <summary>Answers every HERE call with one route whose sections are given (mode, metres).</summary>
    private sealed class HereRouteHandler(params (string Mode, float Meters)[] sections) : HttpMessageHandler
    {
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
        {
            var json = "{\"routes\":[{\"sections\":[" + string.Join(",", sections.Select(s =>
                $"{{\"summary\":{{\"length\":{s.Meters.ToString(System.Globalization.CultureInfo.InvariantCulture)}}},\"transport\":{{\"mode\":\"{s.Mode}\"}}}}")) + "]}]}";
            return Task.FromResult(new HttpResponseMessage(HttpStatusCode.OK) { Content = new StringContent(json, Encoding.UTF8, "application/json") });
        }
    }

    private sealed class Svc : BulkImportServiceV2
    {
        public Svc(DbContextOptions<DespatchContext> opts, IHttpContextAccessor accessor, HttpMessageHandler here)
            : base(BulkImportTestHarness.Factory(opts), new FakeHttpClientFactory(here), accessor,
                new AddressService(BulkImportTestHarness.Factory(opts), accessor,
                    new HereGeocodeService(new HttpClient(here), new AppSettings { HereMapsApiKey = string.Empty }),
                    BulkImportTestHarness.Cache(accessor), new BulkClientScope(accessor)),
                new BulkClientScope(accessor), Substitute.For<IBulkTruckPreflight>(), Substitute.For<IBulkTruckInserter>(), Substitute.For<IBulkP2PItemInserter>())
        { }

        public List<ExceleratorRateRow> ProcRows { get; set; } = new();
        public int? Miles { get; set; } = 480;
        public bool UseRealMiles { get; set; }
        public List<ExceleratorRateRequest> ProcCalls { get; } = new();
        public List<(string From, string To)> MilesCalls { get; } = new();
        public List<(int ClientId, int Speed)> KmCalls { get; } = new();
        public int? BookingStp { get; set; }

        protected override Task<IReadOnlyList<ExceleratorRateRow>> GetExceleratorRatesAsync(ExceleratorRateRequest r)
        {
            ProcCalls.Add(r);
            return Task.FromResult<IReadOnlyList<ExceleratorRateRow>>(ProcRows);
        }

        protected override Task<int?> GetUsMilesAsync(string fromLatLng, string toLatLng)
        {
            MilesCalls.Add((fromLatLng, toLatLng));
            return UseRealMiles ? base.GetUsMilesAsync(fromLatLng, toLatLng) : Task.FromResult(Miles);
        }

        protected override Task<List<UrgentRate>> GetKmRatesAsync(int clientId, int speed, DateTime bookDate, double kms)
        {
            KmCalls.Add((clientId, speed));
            return Task.FromResult(new List<UrgentRate> { new() { JobTypeID = speed, Rate = 25m } });
        }

        protected override Task<int?> GetBookingStpStaffIdAsync() => Task.FromResult(BookingStp);

        public int SpecialRateCalls { get; private set; }

        protected override decimal? GetAdditionalSpecialRate(TblBulkJob job)
        {
            SpecialRateCalls++;
            return null;
        }

        public Task<int?> RealMiles(string from, string to) => base.GetUsMilesAsync(from, to);
    }

    private static (Svc svc, DynamicDespatchDbContext seed) NewSvc(string country, HttpMessageHandler? here = null)
    {
        var opts = BulkImportTestHarness.NewOptions();
        var seed = BulkImportTestHarness.Context(opts);
        seed.TblBulkRunSchedules.Add(new TblBulkRunSchedule { BulkRunScheduleId = ScheduleId, Name = "Morning", Region = RegionId, StartTime = new TimeSpan(9, 0, 0) });
        seed.TblBulkRegions.Add(new TblBulkRegion { BulkRegionId = RegionId, PickupLatitude = 38.9m, PickupLongitude = -94.5m, AddressLine6 = "Missouri", AddressLine7 = "64030" });
        seed.TucJobTypes.Add(new TucJobType { UcjtId = SameDay, UcjtName = "Same Day", ZoneRated = false });
        seed.TucClients.Add(new TucClient { UcclId = 1 });
        seed.SaveChanges();
        return (new Svc(opts, BulkImportTestHarness.Accessor(country), here ?? new HereRouteHandler(("car", 5000f))), seed);
    }

    private static TblBulkJob Row(string number = "J1", int speed = SameDay) => new()
    {
        JobNumber = number,
        ClientId = 1,
        Speed = speed,
        BookDate = new DateTime(2026, 12, 1),
        BookTime = new DateTime(2026, 12, 1, 9, 0, 0),
        PickUpLatitude = "39.5287132",
        PickUpLongitude = "-119.8175988",
        PickupAddressLine6 = "Nevada",
        PickupAddressLine7 = "89501",
        DeliveryLatitude = "33.5873885",
        DeliveryLongitude = "-117.7268957",
        DeliveryAddressLine6 = "CA",
        DeliveryAddressLine7 = "92656",
        ToPostCode = 92656,
        FromSuburb = "Reno",
        ToSuburb = "Irvine",
        Qty = 1,
        Weight = 4m,
        Size = 1,
    };

    private static async Task<(List<TblBulkJob> zoneRated, List<TblBulkJob> kmRated, List<PendingBulkJobItem> pending)> Price(
        BulkImportServiceV2 svc, List<TblBulkJob> jobs, List<PendingBulkJobItem>? kmPending = null, int? scheduleId = ScheduleId)
    {
        var m = typeof(BulkImportServiceV2).GetMethod("PriceAndSplitJobsAndReturnKmRatedJobs", BindingFlags.Instance | BindingFlags.NonPublic)!;
        var task = (Task<(List<TblBulkJob>, List<TblBulkJob>, List<PendingBulkJobItem>)>)m.Invoke(svc, new object?[] { Guid.NewGuid(), jobs, scheduleId, kmPending })!;
        return await task;
    }

    private static List<BulkImportJobCreateDto> ResponseRows(BulkImportServiceV2 svc, IEnumerable<TblBulkJob> kmRated)
    {
        var f = typeof(BulkImportServiceV2).GetField("_usRateErrors", BindingFlags.Instance | BindingFlags.NonPublic)!;
        var errors = (Dictionary<TblBulkJob, string>)f.GetValue(svc)!;
        return kmRated.Select(j => new BulkImportJobCreateDto { JobNumber = j.JobNumber, Amount = j.Amount, ErrorMessage = errors.GetValueOrDefault(j) }).ToList();
    }

    // ---- M1 ----

    [Fact]
    public async Task US_row_is_priced_at_the_proc_rate_for_its_own_speed_and_goes_straight_to_insert()
    {
        var (svc, _) = NewSvc("US");
        svc.ProcRows = new() { new() { JobTypeID = 399, Rate = 1443.74m }, new() { JobTypeID = SameDay, Rate = 88.50m } };

        var (zoneRated, kmRated, pending) = await Price(svc, new() { Row() });

        var job = Assert.Single(zoneRated);
        Assert.Equal(88.50m, job.Amount);
        Assert.Empty(kmRated);
        Assert.Single(pending);           // SplitJobAndApplyAmount still adds the item row
        Assert.Single(svc.ProcCalls);
        Assert.Empty(svc.KmCalls);        // never NZ km-rated
    }

    [Fact]
    public async Task US_row_is_rated_even_when_its_speed_is_not_zone_rated_and_has_no_active_zone()
    {
        // No BulkZoneSchedule / ZoneZip rows are seeded and the speed is ZoneRated = false.
        // The old gate sent such a row to NZ km pricing.
        var (svc, _) = NewSvc("US");
        svc.ProcRows = new() { new() { JobTypeID = SameDay, Rate = 60m } };

        var (zoneRated, _, _) = await Price(svc, new() { Row() });

        Assert.Equal(60m, Assert.Single(zoneRated).Amount);
    }

    [Fact]
    public async Task US_distance_is_taken_from_the_row_pickup()
    {
        var (svc, _) = NewSvc("US");
        svc.ProcRows = new() { new() { JobTypeID = SameDay, Rate = 60m } };

        await Price(svc, new() { Row() });

        Assert.Equal(("39.5287132,-119.8175988", "33.5873885,-117.7268957"), Assert.Single(svc.MilesCalls));
        Assert.Equal(480m, Assert.Single(svc.ProcCalls).TotalDistance);
    }

    [Fact]
    public async Task US_row_without_pickup_point_measures_from_the_schedule_region()
    {
        var (svc, _) = NewSvc("US");
        svc.ProcRows = new() { new() { JobTypeID = SameDay, Rate = 60m } };
        var row = Row(); row.PickUpLatitude = null; row.PickUpLongitude = null;

        await Price(svc, new() { row });

        Assert.Equal("38.9,-94.5", Assert.Single(svc.MilesCalls).From);
    }

    [Fact]
    public async Task US_miles_count_car_sections_only()
    {
        // 16093.44 m by car + a ferry leg: the booking page counts only the car parts = 10 mi.
        var (svc, _) = NewSvc("US", new HereRouteHandler(("car", 8046.72f), ("ferry", 50000f), ("car", 8046.72f)));
        Assert.Equal(10, await svc.RealMiles("1,1", "2,2"));
    }

    [Fact]
    public async Task US_row_with_no_rate_goes_back_for_review_with_blank_amount_and_reason()
    {
        var (svc, _) = NewSvc("US");
        svc.ProcRows = new() { new() { JobTypeID = 399, Rate = 1443.74m } };   // a price exists, just not for Same Day

        var (zoneRated, kmRated, _) = await Price(svc, new() { Row() });

        Assert.Empty(zoneRated);
        var dto = Assert.Single(ResponseRows(svc, kmRated));
        Assert.Null(dto.Amount);
        Assert.Equal("No rate for Same Day to 92656", dto.ErrorMessage);
        Assert.Empty(svc.KmCalls);
    }

    [Fact]
    public async Task US_second_pass_re_rates_with_the_proc_not_km_rates()
    {
        // Non-staff second pass calls the same entry with kmPendingJobItems set.
        var (svc, _) = NewSvc("US");
        svc.ProcRows = new() { new() { JobTypeID = SameDay, Rate = 70m } };

        var (zoneRated, _, pending) = await Price(svc, new() { Row() }, kmPending: new List<PendingBulkJobItem>());

        Assert.Equal(70m, Assert.Single(zoneRated).Amount);
        Assert.Single(pending);
        Assert.Empty(svc.KmCalls);
    }

    [Fact]
    public async Task NZ_still_rates_non_zone_rows_with_km_rates_and_never_calls_the_US_proc()
    {
        var (svc, _) = NewSvc("NZ", new HereRouteHandler(("car", 12000f)));

        var (_, kmRated, _) = await Price(svc, new() { Row() });

        Assert.Equal((1, SameDay), Assert.Single(svc.KmCalls));
        Assert.Empty(svc.ProcCalls);
        Assert.Empty(svc.MilesCalls);
        Assert.Equal(25m, Assert.Single(kmRated).Amount);
    }

    // ---- F5: the NZ additional-item proc is not asked for US rows ----

    [Fact]
    public async Task US_multi_item_row_never_calls_the_NZ_additional_special_rate_proc()
    {
        // sp_BulkZoneRate_AdditionalSpecialRate has no US rate data; the US proc
        // already priced the whole quantity, so the row amount is the proc Rate.
        var (svc, _) = NewSvc("US");
        svc.ProcRows = new() { new() { JobTypeID = SameDay, Rate = 90m } };
        var row = Row(); row.Qty = 3;

        var (zoneRated, _, pending) = await Price(svc, new() { row });

        Assert.Equal(0, svc.SpecialRateCalls);
        Assert.Equal(90m, Assert.Single(zoneRated).Amount);
        Assert.Equal(3, pending.Count);       // one item row per unit still
    }

    [Fact]
    public async Task NZ_multi_item_row_still_asks_the_additional_special_rate_proc()
    {
        var (svc, _) = NewSvc("NZ", new HereRouteHandler(("car", 12000f)));
        var row = Row(); row.Qty = 2;

        await Price(svc, new() { row });

        Assert.Equal(1, svc.SpecialRateCalls);
    }

    // ---- F12: no schedule (on-demand path) ----

    [Fact]
    public async Task US_row_with_no_schedule_is_rated_from_its_own_pickup_and_keeps_no_schedule()
    {
        var (svc, _) = NewSvc("US");
        svc.ProcRows = new() { new() { JobTypeID = SameDay, Rate = 55m } };
        var single = Row("J1");
        var multi = Row("J2"); multi.Qty = 2;        // the split path that sets ScheduleId / ScheduleName

        var (zoneRated, _, _) = await Price(svc, new() { single, multi }, scheduleId: null);

        Assert.Equal(2, zoneRated.Count);
        Assert.All(zoneRated, j => Assert.Equal(55m, j.Amount));
        Assert.Null(multi.ScheduleId);
        Assert.Null(multi.ScheduleName);
        Assert.All(svc.MilesCalls, c => Assert.Equal("39.5287132,-119.8175988", c.From));
    }

    // ---- M0 ----

    [Theory]
    [InlineData(12, 34, 12)]      // the contact's own staff row wins
    [InlineData(null, 34, 34)]    // else Booking STP
    [InlineData(null, null, null)] // else no author, and that is allowed
    [InlineData(0, null, null)]
    public void Note_author_precedence(int? contactStaff, int? bookingStp, int? expected) =>
        Assert.Equal(expected, BulkImportServiceV2.PickNoteStaffId(contactStaff, bookingStp));

    [Fact]
    public async Task Notes_save_with_no_author_when_there_is_no_staff_row_at_all()
    {
        var (svc, seed) = NewSvc("US");
        seed.TucClientContacts.Add(new TucClientContact { UcctId = 900, StaffId = null });
        seed.TucNoteTypes.Add(new TucNoteType { NoteTypeId = 3, NoteTypeName = "Delivery Notes" });
        var job = Row(); job.Notes = "Leave at door"; job.ImportId = 11;
        seed.TblBulkJobs.Add(job);
        seed.SaveChanges();
        svc.BookingStp = null;

        var m = typeof(BulkImportServiceV2).GetMethod("InsertBulkJobDeliveryNotes", BindingFlags.Instance | BindingFlags.NonPublic)!;
        await (Task)m.Invoke(svc, new object[] { new List<TblBulkJob> { job }, 900 })!;

        seed.ChangeTracker.Clear();
        var note = Assert.Single(seed.TblBulkJobNotes);
        Assert.Equal("Leave at door", note.NoteText);
        Assert.Null(note.CreatedBy);
    }

    // ---- M2 ----

    private sealed class Thing { public int Id { get; set; } public string Name { get; set; } = ""; }

    private sealed class ThingContext(DbContextOptions<ThingContext> o) : DbContext(o)
    {
        public DbSet<Thing> Things => Set<Thing>();
    }

    [Fact]
    public async Task A_failure_after_rows_are_saved_rolls_every_write_back()
    {
        // The import transaction helper on a real relational provider (SQLite
        // in-memory), not the full import: the import's own SQL procs cannot run here.
        await using var conn = new SqliteConnection("DataSource=:memory:");
        await conn.OpenAsync(TestContext.Current.CancellationToken);
        var opts = new DbContextOptionsBuilder<ThingContext>().UseSqlite(conn).Options;
        await using (var setup = new ThingContext(opts)) await setup.Database.EnsureCreatedAsync(TestContext.Current.CancellationToken);

        await using var db = new ThingContext(opts);
        var ex = await Assert.ThrowsAsync<InvalidOperationException>(() =>
            BulkImportServiceV2.RunImportInOneTransactionAsync(db, async () =>
            {
                db.Things.Add(new Thing { Name = "batch" });
                await db.SaveChangesAsync();
                db.Things.Add(new Thing { Name = "job" });
                await db.SaveChangesAsync();
                throw new InvalidOperationException("notes insert failed");
            }));

        Assert.Empty(db.ChangeTracker.Entries());
        await using var check = new ThingContext(opts);
        Assert.Equal(0, await check.Things.CountAsync(TestContext.Current.CancellationToken));
        Assert.StartsWith("Import failed and was rolled back, no jobs were saved.", BulkImportServiceV2.ImportRolledBackMessage(ex));
    }

    [Fact]
    public async Task A_successful_import_commits()
    {
        await using var conn = new SqliteConnection("DataSource=:memory:");
        await conn.OpenAsync(TestContext.Current.CancellationToken);
        var opts = new DbContextOptionsBuilder<ThingContext>().UseSqlite(conn).Options;
        await using (var setup = new ThingContext(opts)) await setup.Database.EnsureCreatedAsync(TestContext.Current.CancellationToken);

        await using (var db = new ThingContext(opts))
            await BulkImportServiceV2.RunImportInOneTransactionAsync(db, async () =>
            {
                db.Things.Add(new Thing { Name = "batch" });
                await db.SaveChangesAsync();
            });

        await using var check = new ThingContext(opts);
        Assert.Equal(1, await check.Things.CountAsync(TestContext.Current.CancellationToken));
    }
}
