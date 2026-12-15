using RoutedOperations.Core.Application.Services.BulkImport;

namespace RoutedOperations.Tests.Services.BulkImport;

public class BulkVehicleResolverTests
{
    private static readonly IReadOnlyList<BulkVehicle> Sizes =
    [
        new(1, "Hi-Ace"), new(2, "Flat Top"), new(28, "Car"), new(29, "Pushbike"),
    ];

    [Theory]
    [InlineData("28", 28)]
    [InlineData(" 29 ", 29)]
    [InlineData("car", 28)]
    [InlineData("PUSHBIKE", 29)]
    [InlineData(" Flat Top ", 2)]
    public void Matches_an_id_or_a_name_ignoring_case_and_padding(string value, int expected)
    {
        var result = BulkVehicleResolver.Resolve(Sizes, value);

        Assert.True(result.IsMatch);
        Assert.Equal(expected, result.VehicleSizeId);
    }

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("   ")]
    public void A_blank_vehicle_is_refused_and_says_one_is_needed(string? value)
    {
        var result = BulkVehicleResolver.Resolve(Sizes, value);

        Assert.False(result.IsMatch);
        Assert.Contains("Vehicle is required", result.Error);
    }

    [Theory]
    [InlineData("Plane")]
    [InlineData("99")]
    public void An_unknown_vehicle_is_refused_and_named(string value)
    {
        var result = BulkVehicleResolver.Resolve(Sizes, value);

        Assert.False(result.IsMatch);
        Assert.Contains($"'{value}'", result.Error);
    }

    [Fact]
    public void A_numeric_value_is_an_id_even_when_a_name_is_numeric()
    {
        IReadOnlyList<BulkVehicle> sizes = [new(5, "28"), new(28, "Car")];

        Assert.Equal(28, BulkVehicleResolver.Resolve(sizes, "28").VehicleSizeId);
    }
}
