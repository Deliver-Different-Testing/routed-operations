using RoutedOperations.Core.Application.Dtos.BulkImport.Bulk;
using RoutedOperations.Core.Domain.Despatch;
using VehicleSizeRow = RoutedOperations.Core.Domain.Despatch.VehicleSize;
using RoutedOperations.Core.Domain;

namespace RoutedOperations.Tests.Services.BulkImport;

// UC-1171 routed US: the vehicle a row is rated and stored on comes from the
// tenant (BulkVehicleDefault), not the NZ size ids. Cheetah's list: 1 Van,
// 2 Truck, 28 Sprinter (DefaultForBooking), 29 Car; the importing contact's
// DefaultJobSize is "1" (Van), as on 45 of 47 Cheetah contacts.
public partial class BulkImportUsImportFlowTests
{
    private static void SeedCheetahVehicles(DynamicDespatchDbContext seed, string? contactDefault = "1")
    {
        seed.VehicleSizes.AddRange(
            new VehicleSizeRow { VehicleSizeId = 1, VehicleName = "Van" },
            new VehicleSizeRow { VehicleSizeId = 2, VehicleName = "Truck" },
            new VehicleSizeRow { VehicleSizeId = 28, VehicleName = "Sprinter", DefaultForBooking = true },
            new VehicleSizeRow { VehicleSizeId = 29, VehicleName = "Car" });
        seed.TblClientContacts.Add(new TblClientContact { ClientContactId = 1, ClientId = ClientId, ContactId = Contact, DefaultJobSize = contactDefault });
        seed.SaveChanges();
    }

    private static BulkImportJobCreateDto Heavy(string number, int zip, string? vehicle = null)
    {
        var row = Row(number, zip);
        row.Weight = 500;   // EstimateVehicleSize gives 3 for this, a vehicle Cheetah does not have
        row.Vehicle = vehicle;
        return row;
    }

    [Fact]
    public async Task A_500_lb_routed_row_is_rated_and_stored_on_the_contacts_default_vehicle_not_3()
    {
        var (svc, seed, _) = NewSvc(BulkImportTestHarness.NewOptionsForImport(), staff: false);
        SeedCheetahVehicles(seed);

        var resp = await svc.Import(Contact, Request(secondPass: false, Heavy("J1", RatedZip)));

        Assert.True(resp.Success, Messages(resp));
        seed.ChangeTracker.Clear();
        var booked = Assert.Single([.. seed.TblBulkJobs]);
        Assert.Equal((1, 50m), (booked.Size, booked.Amount));
        Assert.All(svc.RateCalls, r => Assert.Equal(1, r.VehicleSizeId));
        Assert.NotEmpty(svc.RateCalls);
    }

    [Fact]
    public async Task A_routed_row_naming_Truck_is_stored_on_2()
    {
        var (svc, seed, _) = NewSvc(BulkImportTestHarness.NewOptionsForImport(), staff: false);
        SeedCheetahVehicles(seed);

        var resp = await svc.Import(Contact, Request(secondPass: false, Heavy("J1", RatedZip, vehicle: "Truck")));

        Assert.True(resp.Success, Messages(resp));
        seed.ChangeTracker.Clear();
        Assert.Equal(2, Assert.Single([.. seed.TblBulkJobs]).Size);
    }

    [Fact]
    public async Task A_routed_import_with_a_vehicle_the_tenant_does_not_have_is_refused_and_books_nothing()
    {
        var (svc, seed, _) = NewSvc(BulkImportTestHarness.NewOptionsForImport(), staff: false);
        SeedCheetahVehicles(seed);

        var resp = await svc.Import(Contact, Request(secondPass: false, Heavy("J1", RatedZip), Heavy("J2", RatedZip, vehicle: "Plane")));

        Assert.False(resp.Success);
        Assert.Contains("Row 2: Vehicle 'Plane' is not one of this tenant's vehicle sizes.", Messages(resp));
        seed.ChangeTracker.Clear();
        Assert.Empty(seed.TblBulkJobs.ToList());
        Assert.Empty(svc.RateCalls);
    }

    [Fact]
    public async Task The_second_pass_keeps_the_vehicle_and_No_rate_names_it()
    {
        // M2: the operator sees which vehicle had no rate. The second pass is the
        // wizard resending ToReturnedJobDto rows; the vehicle must survive it.
        var (svc, seed, _) = NewSvc(BulkImportTestHarness.NewOptionsForImport(), staff: false);
        SeedCheetahVehicles(seed);

        var first = await svc.Import(Contact, Request(secondPass: false, Heavy("J1", RatedZip, vehicle: "Truck"), Heavy("J2", UnratedZip)));
        var resent = first.Jobs.Where(j => j.JobNumber == "J2").ToArray();
        Assert.Equal("1", Assert.Single(resent).Vehicle);

        var resp = await svc.Import(Contact, Request(secondPass: true, resent));

        Assert.Equal($"No rate for Speed to {UnratedZip} on Van", Assert.Single(resp.Jobs).ErrorMessage);
        Assert.All(svc.RateCalls.Where(r => r.ToZipCode == UnratedZip), r => Assert.Equal(1, r.VehicleSizeId));
    }

    // ---- Active contacts only (Kevin's ruling) ----
    // Through the real routed import, so LoadUsVehicleChoiceAsync's query is what decides.

    [Fact]
    public async Task The_importers_own_row_is_ignored_when_that_contact_is_inactive()
    {
        // The importer's row says Van (1). Counted, it would win; inactive, the client has no
        // usable contact and the row falls to the tenant default, Sprinter (28).
        var (svc, seed, _) = NewSvc(BulkImportTestHarness.NewOptionsForImport(), staff: true);
        SeedCheetahVehicles(seed, contactDefault: "1");
        seed.TucClientContacts.Single(c => c.UcctId == Contact).Active = false;
        seed.SaveChanges();

        var resp = await svc.Import(Contact, Request(secondPass: false, Heavy("J1", RatedZip)));

        Assert.True(resp.Success, Messages(resp));
        seed.ChangeTracker.Clear();
        Assert.Equal(28, Assert.Single([.. seed.TblBulkJobs]).Size);
    }

    [Fact]
    public async Task An_inactive_contact_does_not_stop_the_clients_one_active_contact_being_its_only_contact()
    {
        // The importer is not one of the client's contacts. Active 901 says Truck (2), inactive
        // 902 says Van (1). Counting both would mean "several, none mine" and Sprinter (28).
        var (svc, seed, _) = NewSvc(BulkImportTestHarness.NewOptionsForImport(), staff: true);
        seed.VehicleSizes.AddRange(
            new VehicleSizeRow { VehicleSizeId = 1, VehicleName = "Van" },
            new VehicleSizeRow { VehicleSizeId = 2, VehicleName = "Truck" },
            new VehicleSizeRow { VehicleSizeId = 28, VehicleName = "Sprinter", DefaultForBooking = true });
        seed.TucClientContacts.AddRange(
            new TucClientContact { UcctId = 901, UcctClientId = ClientId, Active = true },
            new TucClientContact { UcctId = 902, UcctClientId = ClientId, Active = false });
        seed.TblClientContacts.AddRange(
            new TblClientContact { ClientContactId = 1, ClientId = ClientId, ContactId = 901, DefaultJobSize = "2" },
            new TblClientContact { ClientContactId = 2, ClientId = ClientId, ContactId = 902, DefaultJobSize = "1" });
        seed.SaveChanges();

        var resp = await svc.Import(Contact, Request(secondPass: false, Heavy("J1", RatedZip)));

        Assert.True(resp.Success, Messages(resp));
        seed.ChangeTracker.Clear();
        Assert.Equal(2, Assert.Single([.. seed.TblBulkJobs]).Size);
    }

    // ---- AU guards: the routed Size line was rewritten for US; AU stays as it was ----
    // (the NZ guard is in BulkSuburbAliasesTests, on the NZ routed rig)

    // AU has no Origin Location step (that fallback is US only), so the row carries
    // its own pickup, the rig's existing route-from-client-site path.
    private static BulkImportRequest FromRowPickup(BulkImportJobCreateDto row)
    {
        row.FromAddress = "1 Depot Rd";
        row.FromLatitude = "38.9";
        row.FromLongitude = "-94.5";
        var req = Request(secondPass: false, row);
        req.RouteFromClientSite = true;
        return req;
    }

    [Fact]
    public async Task Au_routed_row_is_still_stored_on_the_vehicle_it_names()
    {
        var (svc, seed, _) = NewSvc(BulkImportTestHarness.NewOptionsForImport(), staff: false, country: "AU");
        SeedCheetahVehicles(seed);

        var resp = await svc.Import(Contact, FromRowPickup(Heavy("J1", RatedZip, vehicle: "Sprinter")));

        Assert.True(resp.Success, Messages(resp));
        seed.ChangeTracker.Clear();
        Assert.Equal(28, Assert.Single([.. seed.TblBulkJobs]).Size);
    }

    [Fact]
    public async Task Au_No_rate_text_does_not_name_the_vehicle()
    {
        // M2 is US only: with vehicles seeded, AU keeps the old text, no " on Van".
        var (svc, seed, _) = NewSvc(BulkImportTestHarness.NewOptionsForImport(), staff: false, country: "AU");
        SeedCheetahVehicles(seed);

        var resp = await svc.Import(Contact, FromRowPickup(Heavy("J1", UnratedZip, vehicle: "Van")));

        Assert.Equal($"No rate for Speed to {UnratedZip}", Assert.Single(resp.Jobs).ErrorMessage);
        Assert.All(svc.RateCalls, r => Assert.Equal(1, r.VehicleSizeId));
        Assert.NotEmpty(svc.RateCalls);
    }
}
