using RoutedOperations.Core.Application.Dtos.BulkImport.Bulk;
using RoutedOperations.Core.Domain.Despatch;
using VehicleSizeRow = RoutedOperations.Core.Domain.Despatch.VehicleSize;

namespace RoutedOperations.Tests.Services.BulkImport;

// UC-1171 on-demand: the vehicle a US wizard row is booked on comes from the
// tenant (BulkVehicleDefault), not the NZ size ids (2, or 3 for a heavy row).
// Cheetah's list: 1 Van, 2 Truck, 28 Sprinter (DefaultForBooking), 29 Car; the
// importing contact's DefaultJobSize is "1" (Van). NZ keeps EstimateVehicleSize.
public partial class BulkP2PJobPinTests
{
    private static Rig CheetahRig()
    {
        var rig = NewRig("US");
        rig.Seed.VehicleSizes.AddRange(
            new VehicleSizeRow { VehicleSizeId = 1, VehicleName = "Van" },
            new VehicleSizeRow { VehicleSizeId = 2, VehicleName = "Truck" },
            new VehicleSizeRow { VehicleSizeId = 28, VehicleName = "Sprinter", DefaultForBooking = true },
            new VehicleSizeRow { VehicleSizeId = 29, VehicleName = "Car" });
        rig.Seed.TucClientContacts.Find(ContactId)!.Active = true;
        rig.Seed.TblClientContacts.Add(new TblClientContact { ClientContactId = 1, ClientId = ClientId, ContactId = ContactId, DefaultJobSize = "1" });
        rig.Seed.SaveChanges();
        return rig;
    }

    private static Core.Application.Dtos.BulkImport.Bulk.BulkImportRequest HeavyUsRequest(string? vehicle = null)
    {
        var req = UsRequest();
        req.Jobs.Single().Weight = 500m;   // the old code sent 3 for this (> 400 per pallet)
        req.Jobs.Single().Vehicle = vehicle;
        return req;
    }

    [Fact]
    public async Task Us_500_lb_wizard_row_books_the_contacts_default_vehicle_not_3()
    {
        var rig = CheetahRig();

        var resp = await rig.Svc.Import(ContactId, HeavyUsRequest());

        Assert.True(resp.Success, string.Join(" | ", resp.Messages.Select(m => m.Message)));
        Assert.Equal(1, Assert.Single(CallsTo(rig.Procs, "DD_stpJob_InsertExceleratorAsync"))["vehicleSizeID"]);
    }

    [Fact]
    public async Task Us_wizard_row_naming_Truck_books_2()
    {
        var rig = CheetahRig();

        await rig.Svc.Import(ContactId, HeavyUsRequest("Truck"));

        Assert.Equal(2, Assert.Single(CallsTo(rig.Procs, "DD_stpJob_InsertExceleratorAsync"))["vehicleSizeID"]);
    }

    [Fact]
    public async Task Us_wizard_row_with_a_vehicle_the_tenant_does_not_have_is_not_booked()
    {
        var rig = CheetahRig();

        var resp = await rig.Svc.Import(ContactId, HeavyUsRequest("Plane"));

        Assert.Empty(CallsTo(rig.Procs, "DD_stpJob_InsertExceleratorAsync"));
        Assert.Contains("Vehicle 'Plane' is not one of this tenant's vehicle sizes.",
            string.Join(" | ", resp.Messages.Select(m => m.Message).Concat((resp.Jobs ?? []).Select(j => j.ErrorMessage))));
    }

    [Fact]
    public async Task Nz_500_kg_wizard_row_still_gets_EstimateVehicleSize_3()
    {
        // NZ is unchanged: no tenant vehicle lookup, the weight rule picks 3.
        var rig = NewRig("NZ");
        var req = NzRequest();
        req.Jobs.Single().Weight = 500m;

        await rig.Svc.Import(ContactId, req);

        Assert.Equal((short)3, Assert.Single(CallsTo(rig.Procs, "INT_stpJob_BulkInsertAsync"))["size"]);
    }

    // ---- UC-1171 staff import: US uses the same rule as the factory -------------
    //
    // Each staff row names its own client, so the list and contact default are read
    // per client. The importing contact (1) has DefaultJobSize "1" on client 5.

    private const int OtherClientId = 6;

    private static StaffImportRequest StaffVehicleRow(string? vehicle = null, int clientId = ClientId, string jobNumber = "S1")
    {
        var req = StaffRequestNoNotes();
        var row = req.Jobs.Single();
        row["ClientID"] = clientId;
        row["JobNumber"] = jobNumber;
        if (vehicle != null)
        {
            row["Vehicle"] = vehicle;
        }

        return req;
    }

    private static StaffImportRequest StaffFile(params StaffImportRequest[] rows) =>
        new() { Jobs = [.. rows.SelectMany(r => r.Jobs)] };

    private static int?[] StaffVehiclesBooked(Rig rig) =>
        [.. CallsTo(rig.Procs, "DD_stpJob_InsertExceleratorAsync").Select(c => (int?)c["vehicleSizeID"])];

    [Fact]
    public async Task Us_staff_row_with_no_Vehicle_cell_books_the_contacts_default_vehicle_not_2()
    {
        // The old code booked every US staff row on 2 (NZ "Flat Top", a Truck on Cheetah).
        var rig = CheetahRig();

        var resp = await rig.Svc.StaffImport(ContactId, StaffVehicleRow());

        Assert.Empty(resp.FailedJobs);
        Assert.Equal(new int?[] { 1 }, StaffVehiclesBooked(rig));
    }

    [Fact]
    public async Task Us_staff_row_with_no_contact_default_books_the_tenants_default_vehicle()
    {
        var rig = CheetahRig();
        rig.Seed.TblClientContacts.RemoveRange(rig.Seed.TblClientContacts);
        rig.Seed.SaveChanges();

        await rig.Svc.StaffImport(ContactId, StaffVehicleRow());

        Assert.Equal(new int?[] { 28 }, StaffVehiclesBooked(rig));
    }

    [Theory]
    [InlineData("Truck", 2)]
    [InlineData("car", 29)]
    [InlineData("28", 28)]
    public async Task Us_staff_row_books_the_vehicle_its_Vehicle_cell_names(string vehicle, int expected)
    {
        var rig = CheetahRig();

        await rig.Svc.StaffImport(ContactId, StaffVehicleRow(vehicle));

        Assert.Equal(new int?[] { expected }, StaffVehiclesBooked(rig));
    }

    [Fact]
    public async Task Us_staff_row_naming_a_vehicle_the_client_does_not_have_fails_and_the_rest_still_book()
    {
        var rig = CheetahRig();
        var req = StaffFile(StaffVehicleRow("Plane"), StaffVehicleRow(jobNumber: "S2"));

        var resp = await rig.Svc.StaffImport(ContactId, req);

        var failed = Assert.Single(resp.FailedJobs);
        Assert.Equal(1, failed.RowNumber);
        Assert.Equal("Vehicle 'Plane' is not one of this tenant's vehicle sizes.", failed.Error);
        var booked = Assert.Single(CallsTo(rig.Procs, "DD_stpJob_InsertExceleratorAsync"));
        Assert.Equal("S2", booked["jobNumber"]);
        Assert.Equal(1, booked["vehicleSizeID"]);
    }

    [Fact]
    public async Task Us_staff_rows_for_two_clients_each_book_that_clients_default()
    {
        // Client 6: the importer is not its contact; its only active contact defaults to
        // Car (29), and it has a vehicle of its own that client 5 must not see.
        var rig = CheetahRig();
        rig.Seed.TucClients.Add(new TucClient { UcclId = OtherClientId, UcclCode = "BETA", UcclName = "Beta", UcclActive = true, JobPrefix = "BE" });
        rig.Seed.TucClientContacts.Add(new TucClientContact { UcctId = 2, UcctFirstname = "Sam", UcctSurname = "Beta", UcctEmail = "sam@example.invalid", Active = true });
        rig.Seed.TblClientContacts.Add(new TblClientContact { ClientContactId = 2, ClientId = OtherClientId, ContactId = 2, DefaultJobSize = "29" });
        rig.Seed.VehicleSizes.Add(new VehicleSizeRow { VehicleSizeId = 40, VehicleName = "Beta Box", ClientId = OtherClientId });
        rig.Seed.SaveChanges();
        var req = StaffFile(
            StaffVehicleRow(),
            StaffVehicleRow(clientId: OtherClientId, jobNumber: "S2"),
            StaffVehicleRow("Beta Box", jobNumber: "S3"),
            StaffVehicleRow("Beta Box", OtherClientId, "S4"));

        var resp = await rig.Svc.StaffImport(ContactId, req);

        Assert.Equal(3, Assert.Single(resp.FailedJobs).RowNumber);
        Assert.Equal(new int?[] { 1, 29, 40 }, StaffVehiclesBooked(rig));
    }

    [Fact]
    public async Task Us_staff_row_on_a_tenant_with_no_vehicles_books_with_no_vehicle_as_the_factory_does()
    {
        var rig = NewRig("US");

        var resp = await rig.Svc.StaffImport(ContactId, StaffVehicleRow());

        Assert.Empty(resp.FailedJobs);
        Assert.Equal(new int?[] { null }, StaffVehiclesBooked(rig));
    }

    [Fact]
    public async Task Au_staff_row_still_reads_a_bare_Size_header_as_the_vehicle()
    {
        // AU staff is unchanged; only US drops "Size" (a package size on a US file).
        var rig = AuRig();
        var req = StaffRequestNoNotes();
        req.Jobs.Single()["Size"] = "Car";

        await rig.Svc.StaffImport(ContactId, req);

        Assert.Equal(new int?[] { 28 }, StaffVehiclesBooked(rig));
    }
}
