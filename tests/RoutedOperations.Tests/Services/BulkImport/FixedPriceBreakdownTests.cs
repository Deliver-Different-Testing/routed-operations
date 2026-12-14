using RoutedOperations.Core.Application.Services.BulkImport;

namespace RoutedOperations.Tests.Services.BulkImport;

public class FixedPriceBreakdownTests
{
    [Fact]
    public void Amount_only_is_one_line_with_the_driver_cost() =>
        Assert.Equal("Manually Rated=100.00~60.00", FixedPriceBreakdown.Build(100m, 0m, 60m, 0m));

    [Fact]
    public void Base_and_fuel_are_two_lines_split_by_CR() =>
        Assert.Equal("Manually Rated=100.00~60.00\rManually Rated Fuel=12.50~7.25", FixedPriceBreakdown.Build(100m, 12.5m, 60m, 7.25m));

    [Fact]
    public void Zero_fuel_has_no_fuel_line_and_driver_fuel_is_dropped() =>
        Assert.DoesNotContain("Fuel", FixedPriceBreakdown.Build(100m, 0m, 60m, 9m));

    [Fact]
    public void Cents_are_rounded_before_totalling_so_the_total_matches_the_lines()
    {
        var (price, error) = FixedPriceBreakdown.Resolve(20.00m, 10.004m, 10.004m);

        Assert.Null(error);
        Assert.Equal(new FixedPriceInput(20.00m, 10.00m, 10.00m), price);
    }

    [Fact]
    public void Amount_only_resolves_to_a_base_with_no_fuel()
    {
        var (price, error) = FixedPriceBreakdown.Resolve(100m, null, null);

        Assert.Null(error);
        Assert.Equal(new FixedPriceInput(100m, 100m, 0m), price);
    }

    [Fact]
    public void Base_and_fuel_make_the_total()
    {
        var (price, error) = FixedPriceBreakdown.Resolve(null, 100m, 12m);

        Assert.Null(error);
        Assert.Equal(new FixedPriceInput(112m, 100m, 12m), price);
    }

    [Fact]
    public void Amount_that_matches_base_plus_fuel_is_accepted() =>
        Assert.Equal(112m, FixedPriceBreakdown.Resolve(112m, 100m, 12m).Price!.Total);

    [Fact]
    public void Amount_that_differs_from_base_plus_fuel_is_refused()
    {
        var (price, error) = FixedPriceBreakdown.Resolve(150m, 100m, 12m);

        Assert.Null(price);
        Assert.Contains("does not equal", error);
    }

    [Theory]
    [InlineData(null)]
    [InlineData(0)]
    public void No_amount_is_not_a_fixed_price(int? amount)
    {
        var (price, error) = FixedPriceBreakdown.Resolve(amount, null, null);

        Assert.Null(price);
        Assert.Null(error);
    }
}
