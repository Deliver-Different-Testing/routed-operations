using RoutedOperations.Core.Application.Dtos.BulkImport.Bulk;
using RoutedOperations.Core.Application.Services.BulkImport;

namespace RoutedOperations.Tests.Services.BulkImport;

public partial class AuFixedPriceBookingTests
{
    // ---- Staff Import ----

    [Fact]
    public async Task Staff_amount_only_books_the_amount_and_one_breakdown_line_with_the_driver_cost()
    {
        var rig = NewRig("AU");
        rig.Svc.Rates.Add(DriverRate(60m, 5m));

        var resp = await rig.Svc.StaffImport(ContactId, StaffRequest(("Amount", 100)));

        Assert.Equal(1, resp.SuccessCount);
        Assert.Equal(100m, Assert.Single(ProcCalls(rig))["fixedAmount"]);
        Assert.Equal((JobId, "Manually Rated=100.00~60.00"), Assert.Single(rig.Svc.Breakdowns));
        var request = Assert.Single(rig.Svc.RateCalls);
        Assert.Equal(28, request.VehicleSizeId);
        Assert.Equal(12, request.TotalDistance);
        Assert.Equal("NSW", request.FromState);
    }

    [Fact]
    public async Task Staff_base_and_fuel_book_the_total_and_two_lines()
    {
        var rig = NewRig("AU");
        rig.Svc.Rates.Add(DriverRate(60m, 5m));

        await rig.Svc.StaffImport(ContactId, StaffRequest(("Base", 100), ("Fuel", 12)));

        Assert.Equal(112m, Assert.Single(ProcCalls(rig))["fixedAmount"]);
        Assert.Equal("Manually Rated=100.00~60.00\rManually Rated Fuel=12.00~5.00", Assert.Single(rig.Svc.Breakdowns).Text);
    }

    [Fact]
    public async Task Staff_driver_pay_column_overrides_the_rate_driver_pay()
    {
        var rig = NewRig("AU");
        rig.Svc.Rates.Add(DriverRate(60m, 5m));

        await rig.Svc.StaffImport(ContactId, StaffRequest(("Amount", 100), ("Driver Pay", 75)));

        Assert.Equal("Manually Rated=100.00~75.00", Assert.Single(rig.Svc.Breakdowns).Text);
    }

    [Fact]
    public async Task Staff_driver_pay_column_books_without_any_rate_row()
    {
        var rig = NewRig("AU");

        var resp = await rig.Svc.StaffImport(ContactId, StaffRequest(("Amount", 100), ("DriverPay", 75)));

        Assert.Equal(1, resp.SuccessCount);
        Assert.Equal("Manually Rated=100.00~75.00", Assert.Single(rig.Svc.Breakdowns).Text);
    }

    [Fact]
    public async Task Staff_row_with_no_driver_rate_is_refused_before_booking()
    {
        var rig = NewRig("AU");
        rig.Svc.Rates.Add(new ExceleratorRateRow { JobTypeID = 99, Rate = 10m, DriverPay = 8m });

        var resp = await rig.Svc.StaffImport(ContactId, StaffRequest(("Amount", 100)));

        Assert.Empty(ProcCalls(rig));
        Assert.Empty(rig.Svc.Breakdowns);
        Assert.Equal(0, resp.SuccessCount);
        var failed = Assert.Single(resp.FailedJobs).Error;
        Assert.Contains("No driver rate for Standard (vehicle 28)", failed);
        Assert.Contains("Driver Pay", failed);
    }

    [Fact]
    public async Task Staff_amount_that_disagrees_with_base_plus_fuel_is_refused_before_booking()
    {
        var rig = NewRig("AU");
        rig.Svc.Rates.Add(DriverRate(60m, 5m));

        var resp = await rig.Svc.StaffImport(ContactId, StaffRequest(("Amount", 150), ("Base", 100), ("Fuel", 12)));

        Assert.Empty(ProcCalls(rig));
        Assert.Contains("does not equal", Assert.Single(resp.FailedJobs).Error);
    }

    [Fact]
    public async Task Staff_breakdown_failure_keeps_the_job_counted_and_warns()
    {
        var rig = NewRig("AU");
        rig.Svc.Rates.Add(DriverRate(60m, 5m));
        rig.Svc.BreakdownFails = new InvalidOperationException("boom");

        var resp = await rig.Svc.StaffImport(ContactId, StaffRequest(("Amount", 100)));

        Assert.Equal(1, resp.SuccessCount);
        Assert.Empty(resp.FailedJobs);
        var warning = Assert.Single(resp.Messages, m => m.Message.Contains("price breakdown")).Message;
        Assert.Contains("S1", warning);
        Assert.Contains("boom", warning);
    }

    [Fact]
    public async Task Staff_row_is_refused_when_the_distance_for_the_driver_rate_cannot_be_found()
    {
        var rig = NewRig("AU");
        rig.Svc.Rates.Add(DriverRate(60m, 5m));
        rig.Svc.KmFails = true;

        var resp = await rig.Svc.StaffImport(ContactId, StaffRequest(("Amount", 100)));

        Assert.Empty(ProcCalls(rig));
        Assert.Contains("distance", Assert.Single(resp.FailedJobs).Error);
    }

    [Fact]
    public async Task Staff_au_row_with_no_fixed_price_is_left_to_the_proc()
    {
        var rig = NewRig("AU");

        var resp = await rig.Svc.StaffImport(ContactId, StaffRequest());

        Assert.Equal(1, resp.SuccessCount);
        Assert.Null(Assert.Single(ProcCalls(rig))["fixedAmount"]);
        Assert.Empty(rig.Svc.Breakdowns);
        Assert.Empty(rig.Svc.RateCalls);
    }

    [Theory]
    [InlineData("US")]
    [InlineData("NZ")]
    public async Task Staff_us_and_nz_rows_never_touch_the_breakdown(string country)
    {
        var rig = NewRig(country);

        await rig.Svc.StaffImport(ContactId, StaffRequest(("Amount", 100), ("Base", 90), ("Fuel", 10)));

        Assert.Empty(rig.Svc.Breakdowns);
        Assert.Empty(rig.Svc.RateCalls);
    }

    // ---- New Import wizard ----

    [Fact]
    public async Task Wizard_amount_only_books_the_amount_and_one_breakdown_line()
    {
        var rig = NewRig("AU");
        rig.Svc.Rates.Add(DriverRate(60m, 5m));

        var resp = await rig.Svc.Import(ContactId, WizardRequest(j => j.Amount = 100m));

        Assert.True(resp.Success, string.Join(" | ", resp.Messages.Select(m => m.Message)));
        Assert.Equal(100m, Assert.Single(ProcCalls(rig))["fixedAmount"]);
        Assert.Equal((JobId, "Manually Rated=100.00~60.00"), Assert.Single(rig.Svc.Breakdowns));
        Assert.Equal(28, Assert.Single(rig.Svc.RateCalls).VehicleSizeId);
    }

    [Fact]
    public async Task Wizard_base_and_fuel_book_the_total_and_two_lines()
    {
        var rig = NewRig("AU");
        rig.Svc.Rates.Add(DriverRate(60m, 5m));

        await rig.Svc.Import(ContactId, WizardRequest(j => { j.Base = 100m; j.Fuel = 12m; }));

        Assert.Equal(112m, Assert.Single(ProcCalls(rig))["fixedAmount"]);
        Assert.Equal("Manually Rated=100.00~60.00\rManually Rated Fuel=12.00~5.00", Assert.Single(rig.Svc.Breakdowns).Text);
    }

    [Fact]
    public async Task Wizard_driver_pay_overrides_the_rate_driver_pay()
    {
        var rig = NewRig("AU");
        rig.Svc.Rates.Add(DriverRate(60m, 5m));

        await rig.Svc.Import(ContactId, WizardRequest(j => { j.Amount = 100m; j.DriverPay = 75m; }));

        Assert.Equal("Manually Rated=100.00~75.00", Assert.Single(rig.Svc.Breakdowns).Text);
    }

    [Fact]
    public async Task Wizard_row_with_no_driver_rate_is_refused_and_not_booked()
    {
        var rig = NewRig("AU");

        var resp = await rig.Svc.Import(ContactId, WizardRequest(j => j.Amount = 100m));

        Assert.Empty(ProcCalls(rig));
        Assert.Empty(rig.Svc.Breakdowns);
        Assert.False(resp.Success);
        var refused = Assert.Single(resp.Jobs);
        Assert.True(refused.TruckRejected);
        Assert.Contains("No driver rate for Standard (vehicle 28)", refused.ErrorMessage);
    }

    [Fact]
    public async Task Wizard_breakdown_failure_keeps_the_job_counted_and_warns()
    {
        var rig = NewRig("AU");
        rig.Svc.Rates.Add(DriverRate(60m, 5m));
        rig.Svc.BreakdownFails = new InvalidOperationException("boom");

        var resp = await rig.Svc.Import(ContactId, WizardRequest(j => j.Amount = 100m));

        Assert.True(resp.Success);
        Assert.Empty(resp.Jobs ?? []);
        var warning = Assert.Single(resp.Messages, m => m.Message.Contains("price breakdown")).Message;
        Assert.Contains("W1", warning);
    }

    [Fact]
    public async Task Wizard_au_row_with_no_fixed_price_is_left_to_the_proc()
    {
        var rig = NewRig("AU");

        await rig.Svc.Import(ContactId, WizardRequest());

        Assert.Null(Assert.Single(ProcCalls(rig))["fixedAmount"]);
        Assert.Empty(rig.Svc.Breakdowns);
        Assert.Empty(rig.Svc.RateCalls);
    }

    [Fact]
    public async Task Wizard_us_row_with_an_amount_is_unchanged()
    {
        var rig = NewRig("US");

        await rig.Svc.Import(ContactId, WizardRequest(j => { j.Amount = 100m; j.Base = 90m; j.Fuel = 5m; }));

        Assert.Equal(100m, Assert.Single(ProcCalls(rig))["fixedAmount"]);
        Assert.Empty(rig.Svc.Breakdowns);
        Assert.Empty(rig.Svc.RateCalls);
    }
}
