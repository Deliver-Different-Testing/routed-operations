using RoutedOperations.Core.Application.Services.BulkImport;
using RoutedOperations.Core.Domain.Despatch;

namespace RoutedOperations.Tests.Services.BulkImport;

// UC-1171: the vehicle a US bulk row is rated and booked on. The rule is the
// booking page's (provisional D1, Steve to confirm): file Vehicle cell, then the
// contact's DefaultJobSize, then the tenant's DefaultForBooking, then the first
// vehicle by name. The list is Cheetah's: 1 Van, 2 Truck, 28 Sprinter (default), 29 Car.
// The hard-coded NZ ids this replaces sent 3 for a 500 lb row, a vehicle Cheetah
// does not have, so the rate proc returned nothing.
public class BulkVehicleDefaultTests
{
    private static readonly BulkVehicleSize[] Cheetah =
    [
        new(1, "Van", null, false),
        new(2, "Truck", null, false),
        new(28, "Sprinter", null, true),
        new(29, "Car", null, false),
    ];

    private static IReadOnlyList<BulkVehicleSize> Sizes => BulkVehicleDefault.ForClient(Cheetah, 86);

    // ---- step 1: the file's Vehicle cell ----

    [Theory]
    [InlineData("Truck", 2, "Truck")]
    [InlineData("truck ", 2, "Truck")]   // name match ignores case and spaces, as AU
    [InlineData("28", 28, "Sprinter")]   // an id works too
    public void A_vehicle_named_in_the_file_wins_over_every_default(string cell, int id, string name)
    {
        var pick = BulkVehicleDefault.Pick(Sizes, cell, contactDefaultJobSize: "1");

        Assert.Equal((id, name, (string?)null), (pick.VehicleSizeId, pick.VehicleName, pick.Error));
    }

    [Theory]
    [InlineData("Plane")]
    [InlineData("3")]   // NZ's Van id: not a Cheetah vehicle
    public void A_file_vehicle_the_client_does_not_have_refuses_the_row(string cell)
    {
        var pick = BulkVehicleDefault.Pick(Sizes, cell, contactDefaultJobSize: "1");

        Assert.True(pick.IsRefused);
        Assert.Null(pick.VehicleSizeId);
        Assert.Equal($"Vehicle '{cell}' is not one of this tenant's vehicle sizes.", pick.Error);
    }

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("   ")]
    public void A_blank_file_vehicle_falls_through_to_the_defaults(string? cell)
    {
        var pick = BulkVehicleDefault.Pick(Sizes, cell, contactDefaultJobSize: "1");

        Assert.Equal(1, pick.VehicleSizeId);
        Assert.False(pick.IsRefused);
    }

    // ---- step 2: the contact's DefaultJobSize ----

    [Fact]
    public void Without_a_file_vehicle_the_contact_default_wins_over_the_tenant_default()
    {
        // The booking page opens on the contact's vehicle (Van on 45 of 47 Cheetah contacts), not Sprinter.
        var pick = BulkVehicleDefault.Pick(Sizes, null, contactDefaultJobSize: "1");

        Assert.Equal((1, "Van"), (pick.VehicleSizeId, pick.VehicleName));
    }

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("3")]     // an id the tenant does not have
    [InlineData("Van")]   // not an id: the booking page matches DefaultJobSize on id only
    public void A_missing_or_unusable_contact_default_falls_through_to_the_tenant_default(string? contactDefault)
    {
        var pick = BulkVehicleDefault.Pick(Sizes, null, contactDefault);

        Assert.Equal((28, "Sprinter"), (pick.VehicleSizeId, pick.VehicleName));
    }

    // ---- steps 3 and 4 ----

    [Fact]
    public void With_no_tenant_default_the_first_vehicle_by_name_is_used()
    {
        var sizes = BulkVehicleDefault.ForClient(Cheetah.Select(v => v with { DefaultForBooking = false }), 86);

        var pick = BulkVehicleDefault.Pick(sizes, null, null);

        Assert.Equal((29, "Car"), (pick.VehicleSizeId, pick.VehicleName));   // Car < Sprinter < Truck < Van
    }

    [Fact]
    public void With_no_vehicles_at_all_nothing_is_picked_and_nothing_is_refused()
    {
        // Rated with no vehicle, the row comes back "No rate", as the booking page would show it.
        var pick = BulkVehicleDefault.Pick([], null, "1");

        Assert.Equal(((int?)null, (string?)null, false), (pick.VehicleSizeId, pick.VehicleName, pick.IsRefused));
    }

    // ---- the client's list (booking VehicleSizeService.Get) ----

    [Fact]
    public void Another_clients_own_vehicle_is_not_offered_and_this_clients_is()
    {
        var all = Cheetah.Append(new BulkVehicleSize(40, "Box Truck", 99, false)).Append(new BulkVehicleSize(41, "Liftgate", 86, false));

        var ids = BulkVehicleDefault.ForClient(all, 86).Select(v => v.Id).ToList();

        Assert.DoesNotContain(40, ids);
        Assert.Contains(41, ids);
        Assert.Equal("Vehicle 'Box Truck' is not one of this tenant's vehicle sizes.",
            BulkVehicleDefault.Pick(BulkVehicleDefault.ForClient(all, 86), "Box Truck", null).Error);
    }

    // ---- which contact (booking bookedUnder.ts defaultContact) ----

    [Fact]
    public void The_importing_contacts_own_default_is_used_when_they_belong_to_the_client() =>
        Assert.Equal("2", BulkVehicleDefault.ContactDefaultJobSize([new(10, "1"), new(900, "2")], importingContactId: 900));

    [Fact]
    public void A_client_with_one_contact_uses_that_contacts_default_for_anyone_importing() =>
        Assert.Equal("2", BulkVehicleDefault.ContactDefaultJobSize([new(10, "2")], importingContactId: 900));

    [Fact]
    public void A_client_with_several_contacts_none_of_them_the_importer_has_no_contact_default() =>
        Assert.Null(BulkVehicleDefault.ContactDefaultJobSize([new(10, "1"), new(11, "2")], importingContactId: 900));

    // ---- M2: the message names the vehicle ----

    [Fact]
    public void No_rate_names_the_vehicle_used() =>
        Assert.Equal("No rate for Home - White Glove to 66208 on Van", UsBulkRating.NoRateMessage("Home - White Glove", "66208", "Van"));

    [Fact]
    public void No_rate_without_a_known_vehicle_keeps_the_old_text() =>
        Assert.Equal("No rate for Home - White Glove to 66208", UsBulkRating.NoRateMessage("Home - White Glove", "66208"));

    [Fact]
    public async Task RateAsync_says_which_vehicle_had_no_rate()
    {
        var job = new TblBulkJob
        {
            JobNumber = "J1", ClientId = 86, Speed = 420, BookTime = new DateTime(2026, 12, 16, 7, 0, 0),
            PickUpLatitude = "38.8847", PickUpLongitude = "-94.5477", PickupAddressLine7 = "64030",
            DeliveryLatitude = "38.9999", DeliveryLongitude = "-94.6355", DeliveryAddressLine6 = "KS", DeliveryAddressLine7 = "66208",
            Qty = 1, Weight = 508m, Size = 29
        };
        var sent = new List<int>();

        var outcome = (await UsBulkRating.RateAsync([job], null, new Dictionary<int, string> { [420] = "Home - White Glove" }, UsBulkRating.StateName,
            (_, _) => Task.FromResult<int?>(13),
            r => { sent.Add(r.VehicleSizeId); return Task.FromResult<IReadOnlyList<ExceleratorRateRow>>([]); },
            vehicleNames: new Dictionary<int, string> { [29] = "Car" })).Values.Single();

        Assert.Equal(29, Assert.Single(sent));   // the row's vehicle is what the proc is asked about
        Assert.Equal("No rate for Home - White Glove to 66208 on Car", outcome.Error);
    }
}
