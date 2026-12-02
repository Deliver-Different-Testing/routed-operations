using System.Reflection;
using RoutedOperations.Core.Application.Dtos.BulkImport.Bulk;
using RoutedOperations.Core.Application.Services.BulkImport;
using RoutedOperations.Core.Domain;
using RoutedOperations.Core.Domain.Despatch;

namespace RoutedOperations.Tests.Services.BulkImport;

/// <summary>
/// GetBulkHomeDeliveryPickupJob builds the "pickup for these home deliveries" draft the wizard
/// shows: either it tops up the quantity of a pickup the operator already started, or it derives
/// a fresh draft from the client address and the first job. Private, so reached by reflection.
/// </summary>
public class BulkImportHomeDeliveryPickupJobTests
{
    private static readonly DateTime BookDate = new(2030, 6, 12, 0, 0, 0, DateTimeKind.Local);

    private static async Task<PickupJobToCreateResponse> Run(BulkImportServiceV2 svc, object client, List<TblBulkJob> jobs, PickupJobRequest request)
    {
        var m = typeof(BulkImportServiceV2).GetMethod("GetBulkHomeDeliveryPickupJob", BindingFlags.Instance | BindingFlags.NonPublic)!;
        return await (Task<PickupJobToCreateResponse>)m.Invoke(svc, new[] { Guid.NewGuid(), client, TimeSpan.FromHours(10), jobs, request })!;
    }

    private static TucClient Client(int? suburbId = null) => new()
    {
        UcclId = 5, UcclAddress = "1 Client St", UcclSuburbId = suburbId, UcclPostCode = "1010", Latitude = -36.85m, Longitude = 174.76m
    };

    private static TblBulkJob Job(string contact, short qty, decimal weight, string note = null) => new()
    {
        ClientId = 5, Contact = contact, Qty = qty, Weight = weight, BookDate = BookDate, Notes = note,
        ClientRefa = "A-" + contact, ClientRefb = "B-" + contact, DeliverToContact = "To " + contact, DeliverToPhone = "021 555"
    };

    [Fact]
    public async Task ExistingPickupRequest_OnlyTopsUpTheQuantity_AndReturnsAnEmptyResponse()
    {
        var svc = BulkImportServiceV2CoreTests.NewSvc(out _, out _, countryCode: "NZ");
        var request = new PickupJobRequest { PickupJob = new PickupJobToCreateDto { Quantity = 2 } };

        var response = await Run(svc, Client(), new List<TblBulkJob> { Job("Ann", 3, 4m), Job("Bob", 2, 1m) }, request);

        Assert.Equal(7, request.PickupJob.Quantity);
        Assert.Null(response.PickupJob);
    }

    [Fact]
    public async Task NoRequest_BuildsTheDraftFromTheClientAddressAndTheFirstJob()
    {
        var svc = BulkImportServiceV2CoreTests.NewSvc(out var seed, out _, countryCode: "NZ");
        seed.TucSuburbs.Add(new TucSuburb { UcsuId = 12, UcsuName = "Ponsonby" });
        seed.SaveChanges();

        var response = await Run(svc, Client(suburbId: 12), new List<TblBulkJob> { Job("Ann", 3, 4m, "fragile"), Job("Bob", 2, 1m) }, null);

        var p = response.PickupJob;
        Assert.Equal("1 Client St", p.FromAddress);
        Assert.Equal("Ponsonby", p.FromSuburb);
        Assert.Equal(1010, p.FromPostCode);
        Assert.Equal("Ann", p.BookedBy);
        Assert.Equal("A-Ann", p.ReferenceA);
        Assert.Equal("fragile", p.ClientNotes);
        Assert.Equal("To Ann", p.ToContactName);
        Assert.Equal("PICKUP", p.Type);
        Assert.Equal(5, p.Quantity);       // summed over every job
        Assert.Equal("5", p.Weight);       // 4 + 1
        Assert.Equal(5, p.ClientID);
        Assert.Equal("-36.85", p.PickUpLatitude);
        Assert.Equal("174.76", p.PickUpLongitude);
        Assert.Equal(BookDate.AddHours(8), p.Time);   // 10:00 schedule start, 2 hours earlier
        Assert.Equal(3, response.NumberOfVehicles.Count);
        Assert.Equal(2, response.VehicleSizes.Count);
    }

    [Theory]
    [InlineData(null)]   // client has no suburb id
    [InlineData(999)]    // suburb id points at a missing row
    public async Task NoRequest_UnresolvableClientSuburb_LeavesFromSuburbNull(int? suburbId)
    {
        var svc = BulkImportServiceV2CoreTests.NewSvc(out _, out _, countryCode: "NZ");

        var response = await Run(svc, Client(suburbId), new List<TblBulkJob> { Job("Ann", 1, 2m) }, null);

        Assert.Null(response.PickupJob.FromSuburb);
        Assert.Equal("1 Client St", response.PickupJob.FromAddress);
    }

    [Fact]
    public async Task PickupRequestWithoutPickupJobAndNoJobs_ReturnsNull()
    {
        var svc = BulkImportServiceV2CoreTests.NewSvc(out _, out _, countryCode: "NZ");

        var response = await Run(svc, Client(), new List<TblBulkJob>(), new PickupJobRequest());

        Assert.Null(response);
    }
}
