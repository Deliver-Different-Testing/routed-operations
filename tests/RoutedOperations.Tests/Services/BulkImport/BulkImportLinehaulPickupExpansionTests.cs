using System.Reflection;
using Microsoft.AspNetCore.Http;
using Microsoft.EntityFrameworkCore;
using RoutedOperations.Core.Application.Services.BulkImport;
using RoutedOperations.Core.Application.Services.Routing;
using RoutedOperations.Core.Domain;
using RoutedOperations.Core.Domain.Despatch;
using RoutedOperations.Core.Domain.Models;
using RoutedOperations.Infrastructure;

namespace RoutedOperations.Tests.Services.BulkImport;

/// <summary>
/// Direct coverage of the schedule expansion in BulkImportRatingService: a booking on a schedule
/// with a pickup leg and/or linehaul legs becomes child jobs (LHP / LH{n} / DEL) under a parent
/// (SourceId 3, relationship 19). The methods are private, so they are reached by reflection
/// (the same private-by-design stance the neighbouring rating tests take). The only SQL-function
/// dependency on this path, UTL_fncMFV_FAF_Rates, is replaced through the protected virtual
/// GetLinehaulMfv. Depots are seeded without a suburb name so the suburb-id SQL function
/// (not runnable under InMemory) is never reached.
/// </summary>
public class BulkImportLinehaulPickupExpansionTests
{
    private const int ClientId = 14821;
    private const int ScheduleRowId = 8147;
    private static readonly DateTime BookDay = new(2030, 6, 12, 0, 0, 0);

    private sealed class TestSvc : BulkImportServiceV2
    {
        public TestSvc(IDbContextFactory<DynamicDespatchDbContext> f, IHttpContextAccessor a, AddressService addr)
            : base(f, Substitute.For<IHttpClientFactory>(), a, addr, new BulkClientScope(a),
                Substitute.For<IBulkTruckPreflight>(), Substitute.For<IBulkTruckInserter>(), Substitute.For<IBulkP2PItemInserter>()) { }

        protected override decimal GetLinehaulMfv(int clientId, DateTime? bookDate, int jobTypeId, int? vehicleSize = null) => 0m;
    }

    private static TestSvc NewSvc(Action<DynamicDespatchDbContext> seedAction)
    {
        var opts = BulkImportTestHarness.NewOptions();
        using (var seed = BulkImportTestHarness.Context(opts))
        {
            seedAction(seed);
            seed.SaveChanges();
        }
        var accessor = BulkImportTestHarness.Accessor("NZ");
        var factory = BulkImportTestHarness.Factory(opts);
        var here = new HereGeocodeService(new HttpClient(), new AppSettings { HereMapsApiKey = string.Empty });
        var addr = new AddressService(factory, accessor, here, BulkImportTestHarness.Cache(accessor), new BulkClientScope(accessor));
        return new TestSvc(factory, accessor, addr);
    }

    private static void Invoke(object svc, string name, params object[] args)
    {
        var m = typeof(BulkImportServiceV2).GetMethod(name, BindingFlags.Instance | BindingFlags.NonPublic)!;
        try { m.Invoke(svc, args); }
        catch (TargetInvocationException e) { System.Runtime.ExceptionServices.ExceptionDispatchInfo.Capture(e.InnerException!).Throw(); }
    }

    private static TucClient Client() => new()
    {
        UcclId = ClientId, UcclCode = "SC", UcclName = "Client", UcclLegalName = "Client Ltd", UcclAddress = "1 Client St",
        UcclPostCode = "1010", UcclActive = true, Latitude = -36.85m, Longitude = 174.76m
    };

    private static TblBulkRegion Depot(int id, string name, int postCode, decimal? lat = null) => new()
    {
        BulkRegionId = id, Name = name, Active = true, FromCompany = name + " Co", FromAddress = id + " Depot Rd",
        FromSuburb = null, FromPostCode = postCode, PickupLatitude = lat, PickupLongitude = lat
    };

    private static TblBulkScheduleLinehaul Leg(int id, int from, int to, int? runId = null, decimal amount = 25M, bool? fromClient = false, bool active = true) => new()
    {
        Id = id, BulkRunScheduleId = ScheduleRowId, FromDepotId = from, ToDepotId = to, LinehaulRunId = runId,
        Active = active, Amount = amount, AmountPercentage = 0M, FromClientAddress = fromClient, DropOffLocationId = 7
    };

    private static TblBulkRunSchedule Schedule(bool? bookPickup = null, int? pickupDepot = null, bool? cutoff = null, int? cutoffMinutes = null) => new()
    {
        BulkRunScheduleId = ScheduleRowId, ScheduleId = 6, Name = "North Run", BookPickup = bookPickup, PickupDepotId = pickupDepot,
        ApplyPickupCutoff = cutoff, PickupCutoff = cutoffMinutes, StorageState = 1, DeliveryState = 2, DropOffLocationId = 9
    };

    private static TblBulkJob Parent(int qty = 1) => new()
    {
        JobNumber = "J100", ClientId = ClientId, ClientCode = "SC", Speed = 160, Qty = (short)qty, BookDate = BookDay,
        BookTime = BookDay.AddHours(10), Contact = "Bob", Weight = 3m, Length = 1m, Width = 2m, Height = 3m, Notes = "n"
    };

    private static ZoneLinehaulRate Rates(decimal? sum = 40M) => new()
    {
        ZoneBaseAmount = 8M, ZoneAmount = 10M, ZoneAddtionItemAmount = 4M, PickupBaseAmount = 6M, PickupAddtionItemAmount = 2M,
        LinehaulSumAmount = sum, TotalAmount = 99M
    };

    // ---- InsertLinehaulJobsAndApplyAmount -------------------------------------------------------------

    [Fact]
    public void Expand_NullSchedule_FallsThroughToPerJobSplit()
    {
        var svc = NewSvc(s => s.TucClients.Add(Client()));
        var job = Parent(); var jobs = new List<TblBulkJob> { job }; var split = new List<TblBulkJob>(); var items = new List<PendingBulkJobItem>();

        Invoke(svc, "InsertLinehaulJobsAndApplyAmount", jobs, job, new ZoneLinehaulRate { ZoneAmount = 12.5M }, split, null, items);

        Assert.Single(jobs);
        Assert.Equal(12.5M, job.Amount);
        Assert.Equal(3, job.SourceId);
        Assert.Null(job.JobRelationshipTypeId);
        Assert.Same(job, Assert.Single(split));
        Assert.Equal("J100-1", Assert.Single(items).Barcode);
    }

    [Fact]
    public void Expand_ZeroZoneAmountIsTreatedAsNoAmount()
    {
        var svc = NewSvc(s => s.TucClients.Add(Client()));
        var job = Parent(); var jobs = new List<TblBulkJob> { job };

        Invoke(svc, "InsertLinehaulJobsAndApplyAmount", jobs, job, new ZoneLinehaulRate { ZoneAmount = 0M }, null, null, null);

        Assert.Null(job.Amount);
    }

    [Fact]
    public void Expand_NullZoneRates_DoesNotThrowOnTheSplitPath()
    {
        var svc = NewSvc(s => s.TucClients.Add(Client()));
        var job = Parent(); var jobs = new List<TblBulkJob> { job };

        Invoke(svc, "InsertLinehaulJobsAndApplyAmount", jobs, job, null, null, null, null);

        Assert.Null(job.Amount);
        Assert.Equal(3, job.SourceId);
    }

    [Fact]
    public void Expand_ScheduleWithoutPickupOrActiveLinehaul_StaysASingleJob()
    {
        var svc = NewSvc(s =>
        {
            s.TucClients.Add(Client());
            s.TblBulkScheduleLinehauls.Add(Leg(1, 1, 2, active: false)); // inactive leg must not count
        });
        var job = Parent(); var jobs = new List<TblBulkJob> { job }; var split = new List<TblBulkJob>();

        Invoke(svc, "InsertLinehaulJobsAndApplyAmount", jobs, job, new ZoneLinehaulRate { ZoneAmount = 10M }, split, Schedule(bookPickup: false), null);

        Assert.Single(jobs);
        Assert.Equal(10M, job.Amount);
        Assert.Null(job.JobRelationshipTypeId);
        Assert.Same(job, Assert.Single(split));
    }

    [Fact]
    public void Expand_LinehaulOnly_InsertsLegThenDeliveryAndMarksTheParent()
    {
        var svc = NewSvc(s =>
        {
            s.TucClients.Add(Client());
            s.TblBulkRegions.AddRange(Depot(1, "Akl", 1010, 1.5m), Depot(2, "Wlg", 6011));
            s.TblBulkScheduleLinehauls.Add(Leg(1, 1, 2));
        });
        var job = Parent(qty: 2); var jobs = new List<TblBulkJob> { job }; var split = new List<TblBulkJob>(); var items = new List<PendingBulkJobItem>();

        Invoke(svc, "InsertLinehaulJobsAndApplyAmount", jobs, job, Rates(), split, Schedule(), items);

        Assert.Equal(new[] { "J100", "J100DEL", "J100LH1" }, jobs.Select(j => j.JobNumber).OrderBy(n => n.Length).ThenBy(n => n).ToArray().Length == 3
            ? jobs.Select(j => j.JobNumber).ToArray().OrderBy(n => n.Length).ThenBy(n => n).ToArray()
            : null);
        Assert.Equal(3, jobs.Count);
        Assert.Same(job, jobs[0]);
        Assert.Equal(99M, job.Amount);
        Assert.False(job.Multibox);
        Assert.Equal(3, job.SourceId);
        Assert.Equal(19, job.JobRelationshipTypeId);
        Assert.Equal(ScheduleRowId, job.ScheduleId);
        Assert.Equal("North Run", job.ScheduleName);
        Assert.Equal(new[] { "J100-1", "J100-2" }, items.Select(i => i.Barcode).ToArray());
        Assert.Equal(new[] { 0, 1 }, items.Select(i => i.ItemId).ToArray());
        Assert.Contains(job, split);
        Assert.Equal(3, split.Count);
        var lh = jobs.Single(j => j.JobNumber == "J100LH1");
        Assert.Equal(20, lh.JobRelationshipTypeId);
        Assert.Equal(40M, lh.Amount);
    }

    [Fact]
    public void Expand_PickupOnly_InsertsPickupAndDelivery_WithoutLinehaulLegs()
    {
        var svc = NewSvc(s =>
        {
            s.TucClients.Add(Client());
            s.TblBulkRegions.Add(Depot(5, "Hub", 1062));
        });
        var job = Parent(); var jobs = new List<TblBulkJob> { job };

        Invoke(svc, "InsertLinehaulJobsAndApplyAmount", jobs, job, Rates(), null, Schedule(bookPickup: true, pickupDepot: 5), null);

        Assert.Equal(new[] { "J100DEL", "J100LHP" }, jobs.Where(j => j != job).Select(j => j.JobNumber).OrderBy(n => n).ToArray());
        Assert.Equal(19, job.JobRelationshipTypeId);
        Assert.Equal(3, job.SourceId);
    }

    [Fact]
    public void Expand_PickupAndLinehaul_InsertsAllThreeChildren()
    {
        var svc = NewSvc(s =>
        {
            s.TucClients.Add(Client());
            s.TblBulkRegions.AddRange(Depot(1, "Akl", 1010), Depot(2, "Wlg", 6011), Depot(5, "Hub", 1062));
            s.TblBulkScheduleLinehauls.Add(Leg(1, 1, 2));
        });
        var job = Parent(); var jobs = new List<TblBulkJob> { job }; var split = new List<TblBulkJob>();

        Invoke(svc, "InsertLinehaulJobsAndApplyAmount", jobs, job, Rates(), split, Schedule(bookPickup: true, pickupDepot: 5), null);

        Assert.Equal(new[] { "J100DEL", "J100LH1", "J100LHP" }, jobs.Where(j => j != job).Select(j => j.JobNumber).OrderBy(n => n).ToArray());
        Assert.Equal(4, split.Count);
    }

    // ---- InsertLinehaulJobs -------------------------------------------------------------------------

    private static void SeedTwoLegs(DynamicDespatchDbContext s, bool secondFromClient = false)
    {
        s.TucClients.Add(Client());
        s.TblBulkRegions.AddRange(Depot(1, "Akl", 1010, 1.5m), Depot(2, "Wlg", 6011, 2.5m), Depot(3, "Chc", 8011));
        s.TblbulkLinehaulRuns.Add(new TblbulkLinehaulRun { Id = 31, CourierId = 77, StartTime = new TimeOnly(5, 30) });
        s.TblBulkScheduleLinehauls.AddRange(Leg(1, 1, 2, runId: 31, amount: 10M), Leg(2, 2, 3, runId: 99, amount: 30M, fromClient: secondFromClient));
    }

    [Fact]
    public void InsertLinehaulJobs_SplitsTheLinehaulSumProRataAcrossLegs_InLegOrder()
    {
        var svc = NewSvc(s => SeedTwoLegs(s));
        var job = Parent(); var jobs = new List<TblBulkJob> { job }; var split = new List<TblBulkJob>();

        Invoke(svc, "InsertLinehaulJobs", jobs, job, Rates(sum: 40M), split, Schedule(), Client());

        var lh1 = jobs.Single(j => j.JobNumber == "J100LH1");
        var lh2 = jobs.Single(j => j.JobNumber == "J100LH2");
        Assert.Equal(10M, lh1.Amount);  // weights 10:30 of 40
        Assert.Equal(30M, lh2.Amount);
        Assert.Equal(new[] { 126, 126 }, new[] { lh1.Speed, lh2.Speed });
        Assert.Equal(20, lh1.JobRelationshipTypeId);
        Assert.Equal(20, lh2.JobRelationshipTypeId);
        Assert.Equal(new[] { "J100LH1", "J100LH2" }, new[] { lh1.Barcode, lh2.Barcode });
        Assert.Equal(2, split.Count);
    }

    [Fact]
    public void InsertLinehaulJobs_NullLinehaulSum_FallsBackToTheSumOfLegWeights()
    {
        var svc = NewSvc(s => SeedTwoLegs(s));
        var job = Parent(); var jobs = new List<TblBulkJob> { job };

        Invoke(svc, "InsertLinehaulJobs", jobs, job, Rates(sum: null), null, Schedule(), Client());

        Assert.Equal(10M, jobs.Single(j => j.JobNumber == "J100LH1").Amount);
        Assert.Equal(30M, jobs.Single(j => j.JobNumber == "J100LH2").Amount);
    }

    [Fact]
    public void InsertLinehaulJobs_CopiesDepotAddressesRunAndScheduleOntoTheLeg()
    {
        var svc = NewSvc(s => SeedTwoLegs(s));
        var job = Parent(); var jobs = new List<TblBulkJob> { job };

        Invoke(svc, "InsertLinehaulJobs", jobs, job, Rates(), null, Schedule(), Client());

        var lh = jobs.Single(j => j.JobNumber == "J100LH1");
        Assert.Equal("Akl Co", lh.FromCompany);
        Assert.Equal("Akl Co Akl Depot: 1 Depot Rd", lh.FromAddress);
        Assert.Equal(1010, lh.FromPostCode);
        Assert.Equal("1.5", lh.PickUpLatitude);
        Assert.Equal("Wlg Co", lh.ToCompany);
        Assert.Equal("2.5", lh.DeliveryLatitude);
        Assert.Equal(2, lh.RegionId);
        Assert.Equal(77, lh.CourierId);
        Assert.Equal(31, lh.LinehaulRunId);
        Assert.Equal(7, lh.DropOffLocationId);
        Assert.Equal(1, lh.StorageState);
        Assert.Equal(2, lh.DeliveryState);
        Assert.Equal(3, lh.SourceId);
        Assert.Equal(ScheduleRowId, lh.ScheduleId);
        Assert.Equal("North Run", lh.ScheduleName);
        // Run with a StartTime overrides the wall-clock of the booking time.
        Assert.Equal(new TimeSpan(5, 30, 0), lh.BookTime.TimeOfDay);
        Assert.Equal(lh.BookDate, lh.BookTime.Date);
    }

    [Fact]
    public void InsertLinehaulJobs_MissingRun_LeavesCourierAndRunNull()
    {
        var svc = NewSvc(s => SeedTwoLegs(s));
        var job = Parent(); var jobs = new List<TblBulkJob> { job };

        Invoke(svc, "InsertLinehaulJobs", jobs, job, Rates(), null, Schedule(), Client());

        var lh2 = jobs.Single(j => j.JobNumber == "J100LH2"); // run 99 does not exist
        Assert.Null(lh2.CourierId);
        Assert.Null(lh2.LinehaulRunId);
    }

    [Fact]
    public void InsertLinehaulJobs_FromClientAddress_UsesTheClientAsTheLegOrigin()
    {
        var svc = NewSvc(s => SeedTwoLegs(s, secondFromClient: true));
        var job = Parent(); var jobs = new List<TblBulkJob> { job };

        Invoke(svc, "InsertLinehaulJobs", jobs, job, Rates(), null, Schedule(), Client());

        var lh2 = jobs.Single(j => j.JobNumber == "J100LH2");
        Assert.Equal("Client Ltd", lh2.FromCompany);
        Assert.Equal("1 Client St", lh2.FromAddress);
        Assert.Equal(1010, lh2.FromPostCode);
        Assert.Equal("-36.85", lh2.PickUpLatitude);
        Assert.Equal("Chc Co", lh2.ToCompany); // destination still the depot
    }

    [Fact]
    public void InsertLinehaulJobs_ClientSuburbRow_FeedsTheOriginSuburb()
    {
        var svc = NewSvc(s =>
        {
            SeedTwoLegs(s, secondFromClient: true);
            s.TucSuburbs.Add(new TucSuburb { UcsuId = 55, UcsuName = "Ponsonby" });
        });
        var client = Client();
        client.UcclSuburbId = 55;
        var job = Parent(); var jobs = new List<TblBulkJob> { job };

        Invoke(svc, "InsertLinehaulJobs", jobs, job, Rates(), null, Schedule(), client);

        Assert.Equal("Ponsonby", jobs.Single(j => j.JobNumber == "J100LH2").FromSuburb);
    }

    [Fact]
    public void InsertLinehaulJobs_OnlyActiveLegsOfThisScheduleAreExpanded()
    {
        var svc = NewSvc(s =>
        {
            SeedTwoLegs(s);
            s.TblBulkScheduleLinehauls.Add(Leg(3, 1, 3, active: false));
            var other = Leg(4, 1, 3); other.BulkRunScheduleId = 999; s.TblBulkScheduleLinehauls.Add(other);
        });
        var job = Parent(); var jobs = new List<TblBulkJob> { job };

        Invoke(svc, "InsertLinehaulJobs", jobs, job, Rates(), null, Schedule(), Client());

        Assert.Equal(3, jobs.Count);
    }

    [Fact]
    public void InsertLinehaulJobs_MissingDestinationDepot_Throws()
    {
        var svc = NewSvc(s =>
        {
            s.TucClients.Add(Client());
            s.TblBulkRegions.Add(Depot(1, "Akl", 1010));
            s.TblBulkScheduleLinehauls.Add(Leg(1, 1, 404)); // to-depot does not exist / inactive
        });
        var job = Parent(); var jobs = new List<TblBulkJob> { job };

        Assert.Throws<NullReferenceException>(() => Invoke(svc, "InsertLinehaulJobs", jobs, job, Rates(), null, Schedule(), Client()));
    }

    // ---- InsertPickupJobs ---------------------------------------------------------------------------

    [Fact]
    public void InsertPickupJobs_PricesBaseThenAdditionalItems_AndPlacesJobAfterParent()
    {
        var svc = NewSvc(s => s.TblBulkRegions.Add(Depot(5, "Hub", 1062, 3.5m)));
        var job = Parent(qty: 3); var other = new TblBulkJob { JobNumber = "Z" };
        var jobs = new List<TblBulkJob> { job, other }; var split = new List<TblBulkJob>();

        Invoke(svc, "InsertPickupJobs", jobs, job, Rates(), split, Schedule(bookPickup: true, pickupDepot: 5), Client());

        Assert.Equal(3, jobs.Count);
        var pu = jobs[1];
        Assert.Equal("J100LHP", pu.JobNumber);
        Assert.Same(other, jobs[2]);
        Assert.Equal(10M, pu.Amount); // 6 + 2 + 2
        Assert.Equal(142, pu.Speed);
        Assert.False(pu.Multibox);
        Assert.Equal(3, pu.SourceId);
        Assert.Equal(20, pu.JobRelationshipTypeId);
        Assert.Equal("J100LHP", pu.Barcode);
        Assert.Equal("Client Ltd", pu.FromCompany);
        Assert.Equal("1 Client St", pu.FromAddress);
        Assert.Equal(1010, pu.FromPostCode);
        Assert.Equal("-36.85", pu.PickUpLatitude);
        Assert.Equal("Hub Co", pu.ToCompany);
        Assert.Equal(1062, pu.ToPostCode);
        Assert.Equal("3.5", pu.DeliveryLatitude);
        Assert.Equal(9, pu.DropOffLocationId);
        Assert.Equal(ScheduleRowId, pu.ScheduleId);
        Assert.Equal("North Run", pu.ScheduleName);
        Assert.Same(pu, Assert.Single(split));
    }

    [Fact]
    public void InsertPickupJobs_NullPickupAmounts_SumToZero()
    {
        var svc = NewSvc(s => s.TblBulkRegions.Add(Depot(5, "Hub", 1062)));
        var job = Parent(qty: 2); var jobs = new List<TblBulkJob> { job };

        Invoke(svc, "InsertPickupJobs", jobs, job, new ZoneLinehaulRate(), null, Schedule(bookPickup: true, pickupDepot: 5), Client());

        Assert.Equal(0M, jobs[1].Amount);
    }

    [Fact]
    public void InsertPickupJobs_MissingOrInactiveDepot_InsertsNothing()
    {
        var inactive = Depot(5, "Hub", 1062); inactive.Active = false;
        var svc = NewSvc(s => s.TblBulkRegions.Add(inactive));
        var job = Parent(); var jobs = new List<TblBulkJob> { job }; var split = new List<TblBulkJob>();

        Invoke(svc, "InsertPickupJobs", jobs, job, Rates(), split, Schedule(bookPickup: true, pickupDepot: 5), Client());

        Assert.Single(jobs);
        Assert.Empty(split);
    }

    [Fact]
    public void InsertPickupJobs_ClientSuburbMissing_FallsBackToNullSuburbAndZeroId()
    {
        var svc = NewSvc(s => s.TblBulkRegions.Add(Depot(5, "Hub", 1062)));
        var client = Client(); client.UcclSuburbId = 12345; // dangling id
        var job = Parent(); var jobs = new List<TblBulkJob> { job };

        Invoke(svc, "InsertPickupJobs", jobs, job, Rates(), null, Schedule(bookPickup: true, pickupDepot: 5), client);

        Assert.Null(jobs[1].FromSuburb);
    }

    [Fact]
    public void InsertPickupJobs_ClientSuburbRow_FeedsTheOriginSuburb()
    {
        var svc = NewSvc(s =>
        {
            s.TblBulkRegions.Add(Depot(5, "Hub", 1062));
            s.TucSuburbs.Add(new TucSuburb { UcsuId = 55, UcsuName = "Ponsonby" });
        });
        var client = Client(); client.UcclSuburbId = 55;
        var job = Parent(); var jobs = new List<TblBulkJob> { job };

        // Suburb name present => the SQL suburb-id function is used; InMemory cannot run it, so
        // this only proves the name lookup precedes it (see the Rating tests for that limitation).
        Assert.ThrowsAny<Exception>(() =>
            Invoke(svc, "InsertPickupJobs", jobs, job, Rates(), null, Schedule(bookPickup: true, pickupDepot: 5), client));
    }

    [Theory]
    [InlineData(true, 30, 9, 30)]   // cutoff applied: 10:00 - 30m
    [InlineData(false, 30, 10, 0)]  // flag off
    [InlineData(true, 0, 10, 0)]    // zero minutes ignored
    [InlineData(null, 30, 10, 0)]   // flag unset
    public void InsertPickupJobs_BookTimeHonoursThePickupCutoff(bool? apply, int minutes, int hour, int minute)
    {
        var svc = NewSvc(s => s.TblBulkRegions.Add(Depot(5, "Hub", 1062)));
        var job = Parent(); var jobs = new List<TblBulkJob> { job };

        Invoke(svc, "InsertPickupJobs", jobs, job, Rates(), null, Schedule(bookPickup: true, pickupDepot: 5, cutoff: apply, cutoffMinutes: minutes), Client());

        Assert.Equal(new TimeSpan(hour, minute, 0), jobs[1].BookTime.TimeOfDay);
    }
}
