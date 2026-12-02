using System.Net;
using System.Reflection;
using System.Text;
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
/// Direct coverage of PriceAndSplitJobsAndReturnKmRatedJobs and SplitJobAndApplyAmount (private, reached by
/// reflection like the neighbouring rating tests). Every SQL-only rate lookup (km rates proc, zone-linehaul
/// function, excelerator function, surcharge and additional-item procs, NZ zone resolver) goes through a
/// protected virtual seam which TestSvc replaces; everything else (zone/schedule/surcharge reads) runs on InMemory.
/// Distances come from a fake HERE handler.
/// </summary>
public class BulkImportPricingTests
{
    private const int ClientId = 14821;
    private const int ZoneSpeed = 160;   // ZoneRated job type
    private const int KmSpeed = 5;       // not zone rated
    private const int ScheduleRowId = 7;
    private const int Depot = 3;
    private const int PostcodeGroup = 9;
    private const int InZonePostcode = 6011;
    private const int OutOfZonePostcode = 9999;
    private static readonly DateTime BookDay = new(2030, 6, 12, 0, 0, 0);

    private sealed class HereHandler : HttpMessageHandler
    {
        public int Calls;
        public string Json = "{\"routes\":[{\"sections\":[{\"summary\":{\"length\":12500,\"duration\":60},\"transport\":{\"mode\":\"car\"}}]}]}";
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            Interlocked.Increment(ref Calls);
            return Task.FromResult(new HttpResponseMessage(HttpStatusCode.OK)
            {
                Content = new StringContent(Json, Encoding.UTF8, "application/json")
            });
        }
    }

    private sealed class TestSvc : BulkImportServiceV2
    {
        public TestSvc(IDbContextFactory<DynamicDespatchDbContext> f, IHttpClientFactory h, IHttpContextAccessor a, AddressService addr)
            : base(f, h, a, addr, new BulkClientScope(a),
                Substitute.For<IBulkTruckPreflight>(), Substitute.For<IBulkTruckInserter>(), Substitute.For<IBulkP2PItemInserter>()) { }

        public HereHandler Here = new();
        public Func<TblBulkJob, bool> InZone = j => j.ToPostCode == InZonePostcode;
        public List<UrgentRate> KmRates = new();
        public List<(int ClientId, int Speed, double Kms)> KmCalls = new();
        public List<ZoneLinehaulRate> Linehaul = new();
        public List<int?> LinehaulZones = new();
        public List<UrgentRate> Excelerator = new();
        public List<(decimal Kms, decimal Weight, int Quantity, string FromState, string ToState)> ExceleratorCalls = new();
        public decimal? Surcharge;
        public List<(int? PostCode, decimal? Amount)> SurchargeCalls = new();
        public decimal? Special;

        protected override Task<Dictionary<TblBulkJob, List<ResolvedBulkZone>>> ResolveNzDeliveryZonesAsync(List<TblBulkJob> jobs)
        {
            var map = new Dictionary<TblBulkJob, List<ResolvedBulkZone>>(ReferenceEqualityComparer.Instance);
            foreach (var j in jobs)
                map[j] = InZone(j)
                    ? new List<ResolvedBulkZone> { new() { DepotId = Depot, PostcodeGroupId = PostcodeGroup, Zone = 1 } }
                    : new List<ResolvedBulkZone>();
            return Task.FromResult(map);
        }

        protected override Task<List<UrgentRate>> QueryKmRatesAsync(int clientId, int speed, DateTime bookDate, double kms)
        {
            KmCalls.Add((clientId, speed, kms));
            return Task.FromResult(KmRates);
        }

        protected override Task<List<ZoneLinehaulRate>> QueryZoneLinehaulRatesAsync(int? zone, int clientId, int? siteId, DateTime bookDate, int speedId, int? bulkRunScheduleId, int fromSuburbId, int toSuburbId, string ourRef, string clientReferenceA, string clientReferenceB, int? quantity, int? fromPostCode, int? toPostCode, string cubicList, string weightList, int? stockSizeId)
        {
            LinehaulZones.Add(zone);
            return Task.FromResult(Linehaul);
        }

        protected override Task<List<UrgentRate>> QueryExceleratorRatesAsync(int clientId, int fromZipCode, string fromState, int toZipCode, string toState, decimal kms, decimal totalWeight, int quantity, DateTime bookDate, int vehicleSizeId)
        {
            ExceleratorCalls.Add((kms, totalWeight, quantity, fromState, toState));
            return Task.FromResult(Excelerator);
        }

        protected override Task<List<ZoneRate>> QueryPostCodeSurchargeRatesAsync(int clientId, int? toPostCode, decimal? amount, DateTime bookDate)
        {
            SurchargeCalls.Add((toPostCode, amount));
            return Task.FromResult(Surcharge.HasValue ? new List<ZoneRate> { new() { Rate = Surcharge } } : new List<ZoneRate>());
        }

        protected override List<ZoneRate> QueryAdditionalSpecialRates(TblBulkJob job)
            => Special.HasValue ? new List<ZoneRate> { new() { Rate = Special } } : new List<ZoneRate>();
    }

    private static TestSvc NewSvc(string country, Action<DynamicDespatchDbContext> extraSeed = null)
    {
        var opts = BulkImportTestHarness.NewOptions();
        using (var seed = BulkImportTestHarness.Context(opts))
        {
            seed.TucClients.Add(new TucClient { UcclId = ClientId, UcclCode = "C", UcclName = "Client", UcclActive = true });
            seed.TucJobTypes.Add(new TucJobType { UcjtId = ZoneSpeed, UcjtName = "Zone", SystemName = "ZN", ZoneRated = true });
            seed.TucJobTypes.Add(new TucJobType { UcjtId = KmSpeed, UcjtName = "Km", SystemName = "KM", ZoneRated = false });
            seed.TblBulkRunSchedules.Add(new TblBulkRunSchedule
            {
                BulkRunScheduleId = ScheduleRowId, ScheduleId = 1, Name = "Sched", Region = Depot, PostcodeGroupId = PostcodeGroup
            });
            seed.BulkZoneSchedules.Add(new BulkZoneSchedule { Id = 1, Zone = 1, ScheduleId = ScheduleRowId, Active = true });
            extraSeed?.Invoke(seed);
            seed.SaveChanges();
        }
        var accessor = BulkImportTestHarness.Accessor(country);
        var factory = BulkImportTestHarness.Factory(opts);
        var handler = new HereHandler();
        var http = Substitute.For<IHttpClientFactory>();
        http.CreateClient(Arg.Any<string>()).Returns(_ => new HttpClient(handler, disposeHandler: false));
        var here = new HereGeocodeService(new HttpClient(), new AppSettings { HereMapsApiKey = string.Empty });
        var addr = new AddressService(factory, accessor, here, BulkImportTestHarness.Cache(accessor), new BulkClientScope(accessor));
        return new TestSvc(factory, http, accessor, addr) { Here = handler };
    }

    private static TblBulkJob Job(int speed, int postcode = InZonePostcode, int qty = 1, string number = null, decimal weight = 10m, bool latLng = false) => new()
    {
        ClientId = ClientId,
        Speed = speed,
        BookDate = BookDay,
        ToPostCode = postcode,
        FromPostCode = 6140,
        Qty = (short)(qty),
        JobNumber = number ?? $"J{speed}{postcode}{qty}",
        Length = 10m, Width = 10m, Height = 10m, Weight = weight,
        PickUpLatitude = latLng ? "-41.2" : null, PickUpLongitude = latLng ? "174.7" : null,
        DeliveryLatitude = "-41.3", DeliveryLongitude = "174.8"
    };

    private static async Task<(List<TblBulkJob> Zone, List<TblBulkJob> Km, List<PendingBulkJobItem> Items)> Price(
        BulkImportServiceV2 svc, List<TblBulkJob> jobs, int? scheduleId = ScheduleRowId, List<PendingBulkJobItem> kmItems = null)
    {
        var m = typeof(BulkImportServiceV2).GetMethod("PriceAndSplitJobsAndReturnKmRatedJobs", BindingFlags.Instance | BindingFlags.NonPublic)!;
        var task = (Task<(List<TblBulkJob>, List<TblBulkJob>, List<PendingBulkJobItem>)>)m.Invoke(svc, new object[] { Guid.NewGuid(), jobs, scheduleId, kmItems })!;
        var r = await task;
        return (r.Item1, r.Item2, r.Item3);
    }

    private static void Split(BulkImportServiceV2 svc, List<TblBulkJob> jobs, TblBulkJob job, decimal? amount,
        List<TblBulkJob> splitJobs = null, TblBulkRunSchedule schedule = null, ZoneLinehaulRate zoneRates = null, List<PendingBulkJobItem> items = null)
    {
        var m = typeof(BulkImportServiceV2).GetMethod("SplitJobAndApplyAmount", BindingFlags.Instance | BindingFlags.NonPublic)!;
        m.Invoke(svc, new object[] { jobs, job, amount, splitJobs, schedule, zoneRates, items });
    }

    // ---------------- zone pricing (NZ resolver) ----------------

    [Fact]
    public async Task Zone_job_takes_the_linehaul_function_zone_amount_and_is_not_km_rated()
    {
        var svc = NewSvc("NZ");
        svc.Linehaul = new() { new ZoneLinehaulRate { ZoneAmount = 25m, TotalAmount = 25m } };
        var job = Job(ZoneSpeed);

        var (zone, km, items) = await Price(svc, new() { job });

        Assert.Equal(25m, job.Amount);
        Assert.Same(job, Assert.Single(zone));
        Assert.Empty(km);
        Assert.Equal(1, Assert.Single(svc.LinehaulZones));
        Assert.Equal(3, job.SourceId);
        Assert.Equal("J160" + InZonePostcode + "1-1", Assert.Single(items).Barcode);
        Assert.Empty(svc.KmCalls);
    }

    [Fact]
    public async Task Identical_zone_jobs_share_one_rate_lookup_and_all_get_the_amount()
    {
        var svc = NewSvc("NZ");
        svc.Linehaul = new() { new ZoneLinehaulRate { ZoneAmount = 25m } };
        var a = Job(ZoneSpeed, number: "A");
        var b = Job(ZoneSpeed, number: "B");

        var (zone, _, _) = await Price(svc, new() { a, b });

        Assert.Single(svc.LinehaulZones);
        Assert.Equal(new[] { 25m, 25m }, new[] { a.Amount!.Value, b.Amount!.Value });
        Assert.Equal(2, zone.Count);
    }

    [Fact]
    public async Task Zone_job_with_no_linehaul_row_stays_zone_rated_with_null_amount()
    {
        var svc = NewSvc("NZ");
        var job = Job(ZoneSpeed);

        var (zone, km, _) = await Price(svc, new() { job });

        Assert.Null(job.Amount);
        Assert.Single(zone);
        Assert.Empty(km);
        Assert.Empty(svc.SurchargeCalls);
    }

    [Fact]
    public async Task Zone_multi_item_job_takes_the_function_total_as_the_parent_amount()
    {
        var svc = NewSvc("NZ");
        svc.Linehaul = new() { new ZoneLinehaulRate { ZoneAmount = 20m, TotalAmount = 44m } };
        var job = Job(ZoneSpeed, qty: 3);

        var (_, _, items) = await Price(svc, new() { job });

        Assert.Equal(44m, job.Amount);
        Assert.True(job.Multibox);
        Assert.Equal(new[] { 0, 1, 2 }, items.Select(i => i.ItemId).ToArray());
    }

    [Fact]
    public async Task Surcharge_postcode_replaces_the_amount_when_there_is_no_linehaul_row()
    {
        var svc = NewSvc("NZ", s => s.BulkZonePostcodeSurcharges.Add(
            new BulkZonePostcodeSurcharge { Id = 1, ClientId = ClientId, PostCode = InZonePostcode, Surcharge = 5m }));
        svc.Surcharge = 40m;
        var job = Job(ZoneSpeed);

        await Price(svc, new() { job });

        Assert.Equal(40m, job.Amount);
        Assert.Equal(InZonePostcode, Assert.Single(svc.SurchargeCalls).PostCode);
    }

    [Fact]
    public async Task Surcharge_lookup_returning_nothing_leaves_the_plain_amount()
    {
        var svc = NewSvc("NZ", s => s.BulkZonePostcodeSurcharges.Add(
            new BulkZonePostcodeSurcharge { Id = 1, ClientId = ClientId, PostCode = InZonePostcode, Surcharge = 5m }));
        svc.Surcharge = null;
        var job = Job(ZoneSpeed);

        await Price(svc, new() { job });

        Assert.Single(svc.SurchargeCalls);
        Assert.Null(job.Amount);
    }

    [Fact]
    public async Task Zone_speed_job_outside_the_active_zone_falls_back_to_km_rating()
    {
        var svc = NewSvc("NZ");
        svc.KmRates = new() { new UrgentRate { JobTypeID = ZoneSpeed, Rate = 18m } };
        var job = Job(ZoneSpeed, postcode: OutOfZonePostcode);

        var (zone, km, _) = await Price(svc, new() { job });

        Assert.Empty(zone);
        Assert.Same(job, Assert.Single(km));
        Assert.Equal(18m, job.Amount);
        Assert.Empty(svc.LinehaulZones);
    }

    [Fact]
    public async Task Zone_pricing_reads_distance_when_both_ends_have_coordinates()
    {
        var svc = NewSvc("NZ");
        svc.Linehaul = new() { new ZoneLinehaulRate { ZoneAmount = 25m } };

        await Price(svc, new() { Job(ZoneSpeed, latLng: true) });

        Assert.Equal(1, svc.Here.Calls);
    }

    // ---------------- zone pricing (US excelerator) ----------------

    private static void UsZoneSeed(DynamicDespatchDbContext s)
    {
        s.TblBulkRegions.Add(new TblBulkRegion { BulkRegionId = Depot, AddressLine6 = "WA" });
        s.ZoneNames.Add(new ZoneName { ZoneNameId = 1, LocationId = Depot });
        s.ZoneZips.Add(new ZoneZip { ZoneZipId = 1, ZoneNumber = 1, ZoneNameId = 1, Zip = InZonePostcode.ToString() });
    }

    [Fact]
    public async Task Us_zone_job_takes_the_excelerator_rate_for_its_speed_with_distance_weight_and_state()
    {
        var svc = NewSvc("US", UsZoneSeed);
        svc.Excelerator = new()
        {
            new UrgentRate { JobTypeID = 999, Rate = 99m },
            new UrgentRate { JobTypeID = ZoneSpeed, Rate = 55m }
        };
        var job = Job(ZoneSpeed, qty: 1, weight: 12m, latLng: true);

        var (zone, _, _) = await Price(svc, new() { job });

        Assert.Equal(55m, job.Amount);
        Assert.Single(zone);
        var call = Assert.Single(svc.ExceleratorCalls);
        Assert.Equal(12.5m, call.Kms);
        Assert.Equal(12m, call.Weight);
        Assert.Equal(1, call.Quantity);
        Assert.Equal("WA", call.ToState);
        Assert.Empty(svc.LinehaulZones);
    }

    [Fact]
    public async Task Us_zone_job_without_a_rate_for_its_speed_takes_the_first_excelerator_rate()
    {
        var svc = NewSvc("US", UsZoneSeed);
        svc.Excelerator = new() { new UrgentRate { JobTypeID = 999, Rate = 77m } };
        var job = Job(ZoneSpeed);

        await Price(svc, new() { job });

        Assert.Equal(77m, job.Amount);
    }

    [Fact]
    public async Task Us_zone_job_with_no_excelerator_rows_is_unpriced()
    {
        var svc = NewSvc("US", UsZoneSeed);
        var job = Job(ZoneSpeed);

        var (zone, _, _) = await Price(svc, new() { job });

        Assert.Null(job.Amount);
        Assert.Single(zone);
    }

    // ---------------- km pricing ----------------

    [Fact]
    public async Task Km_job_takes_the_rate_for_its_speed_and_asks_for_the_driven_distance()
    {
        var svc = NewSvc("NZ");
        svc.KmRates = new()
        {
            new UrgentRate { JobTypeID = 999, Rate = 99m },
            new UrgentRate { JobTypeID = KmSpeed, Rate = 21m }
        };
        var job = Job(KmSpeed);

        var (zone, km, items) = await Price(svc, new() { job });

        Assert.Empty(zone);
        Assert.Same(job, Assert.Single(km));
        Assert.Equal(21m, job.Amount);
        Assert.Equal((ClientId, KmSpeed, 12.5), Assert.Single(svc.KmCalls));
        Assert.Empty(items);
    }

    [Fact]
    public async Task Km_rate_row_keyed_schedule_plus_padded_speed_also_matches()
    {
        var svc = NewSvc("NZ");
        svc.KmRates = new() { new UrgentRate { JobTypeID = 7005, Rate = 33m } };
        var job = Job(KmSpeed);

        await Price(svc, new() { job });

        Assert.Equal(33m, job.Amount);
    }

    [Fact]
    public async Task Km_rate_of_zero_is_ignored()
    {
        var svc = NewSvc("NZ");
        svc.KmRates = new() { new UrgentRate { JobTypeID = KmSpeed, Rate = 0m } };
        var job = Job(KmSpeed);

        var (_, km, _) = await Price(svc, new() { job });

        Assert.Null(job.Amount);
        Assert.Single(km);
    }

    [Fact]
    public async Task Second_pass_km_items_are_saved_into_the_supplied_list()
    {
        var svc = NewSvc("NZ");
        svc.KmRates = new() { new UrgentRate { JobTypeID = KmSpeed, Rate = 21m } };
        var job = Job(KmSpeed, number: "K1");
        var kmItems = new List<PendingBulkJobItem>();

        var (_, _, items) = await Price(svc, new() { job }, kmItems: kmItems);

        Assert.Empty(items);
        var item = Assert.Single(kmItems);
        Assert.Equal("K1", item.ParentJobNumber);
        Assert.Equal("K1-1", item.Barcode);
    }

    [Fact]
    public async Task Km_jobs_with_different_weights_are_rated_in_separate_requests()
    {
        var svc = NewSvc("NZ");
        svc.KmRates = new() { new UrgentRate { JobTypeID = KmSpeed, Rate = 21m } };

        await Price(svc, new() { Job(KmSpeed, weight: 5m, number: "L"), Job(KmSpeed, weight: 50m, number: "H") });

        Assert.Equal(2, svc.KmCalls.Count);
    }

    [Fact]
    public async Task Km_multi_item_job_adds_the_special_rate_for_each_extra_item()
    {
        var svc = NewSvc("NZ");
        svc.KmRates = new() { new UrgentRate { JobTypeID = KmSpeed, Rate = 20m } };
        svc.Special = 4m;
        var job = Job(KmSpeed, qty: 3);

        await Price(svc, new() { job });

        Assert.Equal(28m, job.Amount);
        Assert.Equal(ScheduleRowId, job.ScheduleId);
        Assert.Equal("Sched", job.ScheduleName);
    }

    [Fact]
    public async Task Mixed_batch_splits_into_zone_and_km_rated_jobs()
    {
        var svc = NewSvc("NZ");
        svc.Linehaul = new() { new ZoneLinehaulRate { ZoneAmount = 25m } };
        svc.KmRates = new() { new UrgentRate { JobTypeID = KmSpeed, Rate = 21m } };
        var zoneJob = Job(ZoneSpeed);
        var kmJob = Job(KmSpeed);

        var (zone, km, _) = await Price(svc, new() { zoneJob, kmJob });

        Assert.Same(zoneJob, Assert.Single(zone));
        Assert.Same(kmJob, Assert.Single(km));
        Assert.Equal(25m, zoneJob.Amount);
        Assert.Equal(21m, kmJob.Amount);
    }

    // ---------------- SplitJobAndApplyAmount: single item ----------------

    [Fact]
    public void Single_item_keeps_the_amount_and_queues_one_item()
    {
        var svc = NewSvc("NZ");
        var job = new TblBulkJob { JobNumber = "S1", Qty = 1, Weight = 3m };
        var split = new List<TblBulkJob>();
        var items = new List<PendingBulkJobItem>();

        Split(svc, new() { job }, job, 12.5m, split, items: items);

        Assert.Equal(12.5m, job.Amount);
        Assert.Equal(3, job.SourceId);
        Assert.Same(job, Assert.Single(split));
        var item = Assert.Single(items);
        Assert.Equal(0, item.ItemId);
        Assert.Equal("S1-1", item.Barcode);
        Assert.Equal(3d, item.Weight);
    }

    [Fact]
    public void Non_positive_amount_is_treated_as_unpriced()
    {
        var svc = NewSvc("NZ");
        var job = new TblBulkJob { JobNumber = "S1", Qty = 1 };

        Split(svc, new() { job }, job, 0m);

        Assert.Null(job.Amount);
    }

    [Fact]
    public void Job_without_a_number_is_priced_and_never_flagged_multibox()
    {
        var svc = NewSvc("NZ");
        var job = new TblBulkJob { JobNumber = null, Qty = 1 };

        Split(svc, new() { job }, job, 10m);

        Assert.Equal(10m, job.Amount);
        Assert.Null(job.Multibox);
    }

    [Fact]
    public void Later_boxes_of_a_numbered_group_pay_eighty_percent_while_box_one_pays_in_full()
    {
        var svc = NewSvc("NZ");
        var box1 = new TblBulkJob { JobNumber = "ABC-1", Qty = 1 };
        var box2 = new TblBulkJob { JobNumber = "ABC-2", Qty = 1 };
        var jobs = new List<TblBulkJob> { box1, box2 };

        Split(svc, jobs, box1, 33.33m);
        Split(svc, jobs, box2, 33.33m);

        Assert.True(box1.Multibox);
        Assert.True(box2.Multibox);
        Assert.Equal(33.33m, box1.Amount);
        Assert.Equal(26.66m, box2.Amount);
    }

    [Fact]
    public void Later_box_pays_in_full_when_box_one_is_not_in_the_batch()
    {
        var svc = NewSvc("NZ");
        var box2 = new TblBulkJob { JobNumber = "ABC-2", Qty = 1 };
        var box3 = new TblBulkJob { JobNumber = "ABC-3", Qty = 1 };

        Split(svc, new() { box2, box3 }, box2, 10m);

        Assert.True(box2.Multibox);
        Assert.Equal(10m, box2.Amount);
    }

    [Fact]
    public void Hyphenated_number_with_no_siblings_is_not_multibox()
    {
        var svc = NewSvc("NZ");
        var job = new TblBulkJob { JobNumber = "ABC-2", Qty = 1 };

        Split(svc, new() { job }, job, 10m);

        Assert.Null(job.Multibox);
        Assert.Equal(10m, job.Amount);
    }

    // ---------------- SplitJobAndApplyAmount: multi item ----------------

    [Fact]
    public void Multi_item_with_a_special_rate_adds_it_for_each_extra_item_and_sets_schedule_fields()
    {
        var svc = NewSvc("NZ");
        svc.Special = 5m;
        var job = new TblBulkJob { JobNumber = "M1", Qty = 3, Weight = 2m, Notes = "n" };
        var split = new List<TblBulkJob>();
        var items = new List<PendingBulkJobItem>();
        var schedule = new TblBulkRunSchedule { BulkRunScheduleId = 7, Name = "Sched" };

        Split(svc, new() { job }, job, 10m, split, schedule, items: items);

        Assert.Equal(20m, job.Amount);
        Assert.True(job.Multibox);
        Assert.Equal("M1", job.Barcode);
        Assert.Equal(3, job.SourceId);
        Assert.Equal(7, job.ScheduleId);
        Assert.Equal("Sched", job.ScheduleName);
        Assert.Same(job, Assert.Single(split));
        Assert.Equal(new[] { "M1-1", "M1-2", "M1-3" }, items.Select(i => i.Barcode).ToArray());
        Assert.Equal(new[] { 0, 1, 2 }, items.Select(i => i.ItemId).ToArray());
    }

    [Fact]
    public void Multi_item_without_a_special_rate_uses_the_client_addon_percentage_rounded_away_from_zero()
    {
        var svc = NewSvc("NZ", s => s.TucClients.Local.Single(c => c.UcclId == ClientId).AddonPercentage = 0.7M);
        var job = new TblBulkJob { ClientId = ClientId, Speed = KmSpeed, JobNumber = "M2", Qty = 3 };

        Split(svc, new() { job }, job, 10.15m);

        // 10.15 + 2 * round(10.15 * 0.7 = 7.105) = 10.15 + 2 * 7.11
        Assert.Equal(24.37m, job.Amount);
    }

    [Fact]
    public void Multi_item_function_total_overrides_the_summed_items()
    {
        var svc = NewSvc("NZ");
        svc.Special = 5m;
        var job = new TblBulkJob { JobNumber = "M3", Qty = 2 };

        Split(svc, new() { job }, job, 10m, zoneRates: new ZoneLinehaulRate { TotalAmount = 99m });

        Assert.Equal(99m, job.Amount);
    }

    [Fact]
    public void Multi_item_with_no_amount_and_no_special_rate_stays_unpriced()
    {
        var svc = NewSvc("NZ");
        var job = new TblBulkJob { ClientId = ClientId, JobNumber = "M4", Qty = 3 };

        Split(svc, new() { job }, job, null);

        Assert.Null(job.Amount);
        Assert.True(job.Multibox);
    }

    [Fact]
    public void Multi_item_with_no_base_amount_but_a_special_rate_sums_only_the_extra_items()
    {
        var svc = NewSvc("NZ");
        svc.Special = 5m;
        var job = new TblBulkJob { JobNumber = "M5", Qty = 3 };

        Split(svc, new() { job }, job, null);

        Assert.Equal(10m, job.Amount);
    }
}
