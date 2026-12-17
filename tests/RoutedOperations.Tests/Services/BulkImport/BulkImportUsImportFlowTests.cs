using Microsoft.AspNetCore.Http;
using Microsoft.EntityFrameworkCore;
using RoutedOperations.Core.Application.Dtos.BulkImport.Bulk;
using RoutedOperations.Core.Application.Services.BulkImport;
using RoutedOperations.Core.Application.Services.Routing;
using RoutedOperations.Core.Domain;
using RoutedOperations.Core.Domain.Despatch;
using RoutedOperations.Infrastructure;

namespace RoutedOperations.Tests.Services.BulkImport;

// The whole US routed Import, through the real factory insert blocks. The US
// proc, HERE miles and Booking STP lookup are the service's protected virtual
// seams; the job item proc is a stubbed IDespatchContextProcedures. The import
// runs on the On-demand origin path (no schedule, an Origin Location only).
//
// F1: a US row that still has no rate on the second pass is never booked; it
// comes back in response.Jobs with its reason (the wizard lists those as not
// imported). F2: a failure after the jobs are saved, on either pass, leaves no
// batch / job / note / item row behind and tells the operator in plain words.
public partial class BulkImportUsImportFlowTests
{
    private const int ClientId = 5;
    private const int SpeedId = 1;
    private const int Contact = 900;
    private const int OriginId = 3;
    private const int RatedZip = 92656;
    private const int UnratedZip = 10001;

    private sealed class Svc(IDbContextFactory<DynamicDespatchDbContext> factory, IHttpContextAccessor accessor)
        : BulkImportServiceV2(factory, new NoHttp(), accessor,
            new AddressService(factory, accessor,
                new HereGeocodeService(new HttpClient(new BulkImportServiceV2CoreTests.FakeHandler()), new AppSettings { HereMapsApiKey = string.Empty }),
                BulkImportTestHarness.Cache(accessor), new BulkClientScope(accessor)),
            new BulkClientScope(accessor), Substitute.For<IBulkTruckPreflight>(), Substitute.For<IBulkTruckInserter>(), Substitute.For<IBulkP2PItemInserter>())
    {
        /// <summary>Every request the US rate proc was asked (UC-1171 asserts the vehicle sent).</summary>
        public List<ExceleratorRateRequest> RateCalls { get; } = [];

        // Only RatedZip has a price for the speed; any other ZIP gets nothing.
        // UC-1171: and only on a vehicle the tenant rates (1 Van, 2 Truck, 28
        // Sprinter, or 0 = no vehicle when the tenant has none seeded). The NZ
        // id 3 the old code sent for a heavy row has no rate, as on Cheetah.
        protected override Task<IReadOnlyList<ExceleratorRateRow>> GetExceleratorRatesAsync(ExceleratorRateRequest r)
        {
            RateCalls.Add(r);
            return Task.FromResult<IReadOnlyList<ExceleratorRateRow>>(r.ToZipCode == RatedZip && r.VehicleSizeId is 0 or 1 or 2 or 28
                ? new[] { new ExceleratorRateRow { JobTypeID = SpeedId, Rate = 50m } }
                : Array.Empty<ExceleratorRateRow>());
        }

        protected override Task<int?> GetUsMilesAsync(string fromLatLng, string toLatLng) => Task.FromResult<int?>(480);

        // AU rates on km (the UC-1171 AU guards run this rig as AU).
        protected override Task<int?> GetKmAsync(string fromLatLng, string toLatLng) => Task.FromResult<int?>(480);

        protected override Task<int?> GetBookingStpStaffIdAsync() => Task.FromResult<int?>(null);

        /// <summary>
        /// Set on SQLite only. SQLite cannot translate LoadImportClient's
        /// correlated Speed / Schedule sub-selects (SQL APPLY), so the client
        /// the import acts for is supplied here with the same shape.
        /// Everything after it, including both insert blocks, is the real code.
        /// </summary>
        public bool SuppliesClient { get; init; }

        /// <summary>The supplied client's saved site address (SQLite only).</summary>
        public string? ClientSiteAddress { get; init; }

        protected override Task<dynamic?> LoadImportClient(int contactId, BulkImportRequest request) =>
            SuppliesClient
                ? Task.FromResult<dynamic?>(new ImportClient
                {
                    Speed = new ImportSpeed { UcjtId = request.SpeedId },
                    UcclAddress = ClientSiteAddress,
                    UcclPostCode = ClientSiteAddress == null ? null : "91505",
                    Latitude = ClientSiteAddress == null ? null : 34.2m,
                    Longitude = ClientSiteAddress == null ? null : -118.36m
                })
                : base.LoadImportClient(contactId, request);
    }

    // Public so the factory's dynamic binder can read them (anonymous types are internal).
    public sealed class ImportSpeed
    {
        public int UcjtId { get; init; }
        public string SystemName { get; init; } = "Sys";
        public bool? ZoneRated { get; init; } = false;
    }

    public sealed class ImportClient
    {
        public int Id { get; init; } = ClientId;
        public string Code { get; init; } = "C";
        public string JobPrefix { get; init; } = "P";
        public string? UcclAddress { get; init; }
        public int? UcclSuburbId { get; init; }
        public string? UcclSuburbName { get; init; }
        public string? UcclPostCode { get; init; }
        public decimal? Latitude { get; init; }
        public decimal? Longitude { get; init; }
        public ImportSpeed? Speed { get; init; }
        public object? Schedule { get; init; }
        public bool CreatBulkHomeDeliveryPickupJob { get; init; }
        public bool ContentsUnknownForBulkJobs { get; init; }
    }

    private sealed class NoHttp : IHttpClientFactory
    {
        public HttpClient CreateClient(string name) => new(new BulkImportServiceV2CoreTests.FakeHandler());
    }

    /// <summary>
    /// The job item proc. With <c>fail</c> set it first writes a real item row
    /// through the same context (so the rollback has to undo an item too), then
    /// throws, the way a failing NET_stpBulkJobItems_Insert would.
    /// </summary>
    private sealed class ProcsContext : DynamicDespatchDbContext
    {
        public ProcsContext(DbContextOptions options, List<int?> itemCalls, bool fail) : base(options)
        {
            var procs = Substitute.For<IDespatchContextProcedures>();
            procs.NET_stpBulkJobItems_InsertAsync(null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, CancellationToken.None)
                .ReturnsForAnyArgs(async ci =>
                {
                    itemCalls.Add(ci.ArgAt<int?>(0));
                    if (!fail)
                    {
                        return 0;
                    }

                    TblBulkJobItems.Add(new TblBulkJobItems { JobId = ci.ArgAt<int?>(0), Items = 1 });
                    await SaveChangesAsync();
                    throw new InvalidOperationException("NET_stpBulkJobItems_Insert failed");
                });
            Procedures = procs;
        }

        public override IDespatchContextProcedures Procedures { get; set; }
    }

    private static (Svc svc, DynamicDespatchDbContext seed, List<int?> itemCalls) NewSvc(
        DbContextOptions<DespatchContext> options, bool staff, bool failItems = false, string? clientSiteAddress = null, string country = "US")
    {
        var itemCalls = new List<int?>();
        var factory = Substitute.For<IDbContextFactory<DynamicDespatchDbContext>>();
        factory.CreateDbContext().Returns(_ => new ProcsContext(options, itemCalls, failItems));
        factory.CreateDbContextAsync(Arg.Any<CancellationToken>())
            .Returns(_ => Task.FromResult<DynamicDespatchDbContext>(new ProcsContext(options, itemCalls, failItems)));
        var accessor = BulkImportTestHarness.Accessor(country, staff ? "4" : "1", "UTC");

        var seed = BulkImportTestHarness.Context(options);
        BulkImportServiceV2JobFactoryTests.SeedMinimalClient(seed, ClientId, SpeedId);
        seed.TucClientContacts.Add(new TucClientContact { UcctId = Contact, UcctClientId = ClientId, Active = true, StaffId = null });
        seed.TblBulkRegions.Add(new TblBulkRegion
        {
            BulkRegionId = OriginId, Name = "Depot", FromCompany = "Depot", FromAddress = "1 Depot Rd", Active = true,
            PickupLatitude = 38.9m, PickupLongitude = -94.5m, AddressLine6 = "MO", AddressLine7 = "64030"
        });
        seed.TucNoteTypes.Add(new TucNoteType { NoteTypeId = 3, NoteTypeName = "Delivery Notes" });
        seed.SaveChanges();
        return (new Svc(factory, accessor)
        {
            SuppliesClient = options.Extensions.Any(e => e.GetType().Name.StartsWith("Sqlite")),
            ClientSiteAddress = clientSiteAddress
        }, seed, itemCalls);
    }

    private static BulkImportJobCreateDto Row(string number, int zip, decimal? amount = null) => new()
    {
        JobNumber = number,
        ToContact = "C",
        ToAddress = "1 Main St",
        ToCity = "Irvine",
        ToState = "CA",
        ToZipCode = zip.ToString(),
        ToLatitude = "33.5873885",
        ToLongitude = "-117.7268957",
        Quantity = 1,
        Weight = 4,
        Notes = "Leave at door",
        Amount = amount
    };

    private static BulkImportRequest Request(bool secondPass, params BulkImportJobCreateDto[] rows) => new()
    {
        ClientId = ClientId,
        SpeedId = SpeedId,
        ScheduleId = null,
        OriginLocationId = OriginId,
        isKmRatedJobs = secondPass,
        BookDate = DateTime.Today.AddDays(10),
        JobType = "routed",
        Jobs = [.. rows]
    };

    private static string Messages(BulkImportResponse r) => string.Join(" | ", r.Messages.Select(m => m.Message));

    // ---- F1 ----

    [Fact]
    public async Task Non_staff_second_pass_books_the_rated_row_and_returns_the_unrated_row_with_its_reason()
    {
        var (svc, seed, itemCalls) = NewSvc(BulkImportTestHarness.NewOptionsForImport(), staff: false);

        var resp = await svc.Import(Contact, Request(secondPass: true, Row("J1", RatedZip), Row("J2", UnratedZip)));

        Assert.True(resp.Success, Messages(resp));
        seed.ChangeTracker.Clear();
        var booked = Assert.Single([.. seed.TblBulkJobs]);
        Assert.Equal(("J1", 50m), (booked.JobNumber, booked.Amount));
        var returned = Assert.Single(resp.Jobs);
        Assert.Equal("J2", returned.JobNumber);
        Assert.Null(returned.Amount);
        Assert.Equal($"No rate for Speed to {UnratedZip}", returned.ErrorMessage);
        Assert.Equal(new int?[] { booked.BulkJobId }, itemCalls);          // no item row for the unbooked J2
        Assert.Single([.. seed.TblBulkJobNotes]);
    }

    [Fact]
    public async Task Staff_second_pass_never_books_a_US_row_sent_with_no_amount()
    {
        // Staff amounts are applied as sent (no re-rate), so "Toggle all" on an
        // unpriced row would otherwise book it at NULL.
        var (svc, seed, _) = NewSvc(BulkImportTestHarness.NewOptionsForImport(), staff: true);

        var resp = await svc.Import(Contact, Request(secondPass: true, Row("J1", UnratedZip, amount: 40m), Row("J2", UnratedZip)));

        Assert.True(resp.Success, Messages(resp));
        seed.ChangeTracker.Clear();
        var booked = Assert.Single([.. seed.TblBulkJobs]);
        Assert.Equal(("J1", 40m), (booked.JobNumber, booked.Amount));   // a staff-typed amount is still honoured
        Assert.Equal($"No rate for Speed to {UnratedZip}", Assert.Single(resp.Jobs).ErrorMessage);
    }

    [Fact]
    public async Task Second_pass_with_only_unrated_rows_books_nothing_and_opens_no_batch()
    {
        var (svc, seed, itemCalls) = NewSvc(BulkImportTestHarness.NewOptionsForImport(), staff: false);

        var resp = await svc.Import(Contact, Request(secondPass: true, Row("J2", UnratedZip)));

        Assert.True(resp.Success, Messages(resp));
        seed.ChangeTracker.Clear();
        Assert.Empty(seed.TblBulkJobs.ToList());
        Assert.Empty(seed.BulkImportBatches.ToList());
        Assert.Empty(itemCalls);
        Assert.Equal("J2", Assert.Single(resp.Jobs).JobNumber);
    }

    // NZ is unchanged: the NZ staff second pass still books a row sent with no
    // amount (BulkSuburbAliasesTests.Routed_import_books_the_remembered_suburb
    // books exactly such a row and asserts it is saved).

    // ---- F2 ----

    // SQLite (a real relational provider with real transactions), not InMemory,
    // which has no transactions. CockpitTestHarness.NewSqliteOptions builds the
    // full DespatchContext schema.
    [Theory]
    [InlineData(false)]   // first pass: zone-rated insert block
    [InlineData(true)]    // km-rated second pass insert block
    public async Task A_failure_after_the_jobs_are_saved_rolls_the_whole_import_back(bool secondPass)
    {
        var (options, keeper) = CockpitTestHarness.NewSqliteOptions();
        await using var conn = keeper;
        var (svc, _, itemCalls) = NewSvc(options, staff: false, failItems: true);

        var resp = await svc.Import(Contact, Request(secondPass, Row("J1", RatedZip)));

        Assert.NotEmpty(itemCalls);                                 // the failure really fired after jobs + notes
        Assert.False(resp.Success);
        Assert.StartsWith("Import failed and was rolled back, no jobs were saved.", Messages(resp));
        await using var check = new DynamicDespatchDbContext(options);
        Assert.Equal(0, await check.TblBulkJobs.CountAsync(TestContext.Current.CancellationToken));
        Assert.Equal(0, await check.TblBulkJobNotes.CountAsync(TestContext.Current.CancellationToken));
        Assert.Equal(0, await check.TblBulkJobItems.CountAsync(TestContext.Current.CancellationToken));
        Assert.Equal(0, await check.BulkImportBatches.CountAsync(TestContext.Current.CancellationToken));
    }

    [Fact]
    public async Task The_same_import_commits_on_SQLite_when_nothing_fails()
    {
        // Control for the rollback test: without it a seed or setup gap that
        // stopped the import before the insert block would also leave 0 rows.
        var (options, keeper) = CockpitTestHarness.NewSqliteOptions();
        await using var conn = keeper;
        var (svc, _, _) = NewSvc(options, staff: false);

        var resp = await svc.Import(Contact, Request(secondPass: false, Row("J1", RatedZip)));

        Assert.True(resp.Success, Messages(resp));
        await using var check = new DynamicDespatchDbContext(options);
        Assert.Equal(1, await check.TblBulkJobs.CountAsync(TestContext.Current.CancellationToken));
        Assert.Equal(1, await check.TblBulkJobNotes.CountAsync(TestContext.Current.CancellationToken));
        Assert.Equal(1, await check.BulkImportBatches.CountAsync(TestContext.Current.CancellationToken));
    }

    // ---- Origin: "Route starts from client site" (Steve's brief item 5, legacy BulkImportHyper) ----

    [Fact]
    public async Task Route_from_client_site_uses_the_uploaded_From_address_not_the_clients_saved_site()
    {
        // Ticked means the uploaded From columns are the origin. The client's
        // saved site address must not replace them, and the Origin Location
        // (step 3) must not win over them (step 2).
        var (options, keeper) = CockpitTestHarness.NewSqliteOptions();
        await using var conn = keeper;
        var (svc, _, _) = NewSvc(options, staff: false, clientSiteAddress: "2800 North Clybourn Avenue");
        var row = Row("J1", RatedZip);
        row.FromAddress = "2425 Alamo Ave SE";
        row.FromCity = "Albuquerque";
        row.FromState = "NM";
        row.FromZipCode = "87106";
        row.FromLatitude = "35.06";
        row.FromLongitude = "-106.62";
        var req = Request(secondPass: false, row);
        req.RouteFromClientSite = true;

        var resp = await svc.Import(Contact, req);

        Assert.True(resp.Success, Messages(resp));
        await using var check = new DynamicDespatchDbContext(options);
        var job = await check.TblBulkJobs.SingleAsync(TestContext.Current.CancellationToken);
        Assert.Equal("2425 Alamo Ave SE", job.FromAddress);
        Assert.Equal("87106", job.PickupAddressLine7);
    }

    [Fact]
    public async Task Without_route_from_client_site_a_row_with_no_From_starts_at_the_Origin_Location()
    {
        // Unticked: no From columns are mapped, so the origin is the chosen
        // Origin Location, never the client's saved site.
        var (options, keeper) = CockpitTestHarness.NewSqliteOptions();
        await using var conn = keeper;
        var (svc, _, _) = NewSvc(options, staff: false, clientSiteAddress: "2800 North Clybourn Avenue");

        var resp = await svc.Import(Contact, Request(secondPass: false, Row("J1", RatedZip)));

        Assert.True(resp.Success, Messages(resp));
        await using var check = new DynamicDespatchDbContext(options);
        var job = await check.TblBulkJobs.SingleAsync(TestContext.Current.CancellationToken);
        Assert.Equal("1 Depot Rd", job.FromAddress);
        Assert.Equal("64030", job.PickupAddressLine7);
    }

    [Fact]
    public async Task Route_from_client_site_with_a_blank_From_is_not_filled_from_the_clients_saved_site()
    {
        // The one factory behaviour the checkbox fix changed: ticked + blank
        // From used to be backfilled with the client's saved site address.
        // Now the blank From is left alone (the validator and the wizard
        // reject it before this point), so the resolver falls through to the
        // Origin Location instead of the client site.
        var (options, keeper) = CockpitTestHarness.NewSqliteOptions();
        await using var conn = keeper;
        var (svc, _, _) = NewSvc(options, staff: false, clientSiteAddress: "2800 North Clybourn Avenue");
        var req = Request(secondPass: false, Row("J1", RatedZip));
        req.RouteFromClientSite = true;

        var resp = await svc.Import(Contact, req);

        Assert.True(resp.Success, Messages(resp));
        await using var check = new DynamicDespatchDbContext(options);
        var job = await check.TblBulkJobs.SingleAsync(TestContext.Current.CancellationToken);
        Assert.NotEqual("2800 North Clybourn Avenue", job.FromAddress);
        Assert.Equal("1 Depot Rd", job.FromAddress);
    }

    // ---- Client code longer than 5 (Cheetah, 16 Dec 2026) ----

    [Fact]
    public async Task Client_code_longer_than_the_bulk_job_column_is_refused_before_anything_is_saved()
    {
        var (svc, seed, _) = NewSvc(BulkImportTestHarness.NewOptionsForImport(), staff: false);
        var client = seed.TucClients.Single(c => c.UcclId == ClientId);
        client.UcclCode = new string('X', TblBulkJob.ClientCodeMaxLength + 1);
        seed.SaveChanges();

        var resp = await svc.Import(Contact, Request(secondPass: true, Row("J1", RatedZip)));

        Assert.False(resp.Success);
        Assert.Contains("longer than 50 characters", Messages(resp));
        seed.ChangeTracker.Clear();
        Assert.Empty(seed.TblBulkJobs);
    }

    [Fact]
    public void Client_code_of_exactly_50_characters_is_not_refused_and_51_is()
    {
        Assert.Null(BulkImportServiceV2.ClientCodeTooLongRefusal(null));
        Assert.Null(BulkImportServiceV2.ClientCodeTooLongRefusal(new string('X', TblBulkJob.ClientCodeMaxLength)));
        Assert.NotNull(BulkImportServiceV2.ClientCodeTooLongRefusal(new string('X', TblBulkJob.ClientCodeMaxLength + 1)));
    }

    [Fact]
    public void Bulk_job_client_code_is_mapped_as_50_characters()
    {
        using var db = BulkImportTestHarness.Context(BulkImportTestHarness.NewOptions());
        var property = db.Model.FindEntityType(typeof(TblBulkJob))!.FindProperty(nameof(TblBulkJob.ClientCode))!;
        Assert.Equal(50, property.GetMaxLength());
    }
}
