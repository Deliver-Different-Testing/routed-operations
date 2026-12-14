using System.Globalization;

namespace RoutedOperations.Core.Application.Services.BulkImport;

/// <summary>What a fixed-price row asked for, once Amount / Base / Fuel are reconciled.</summary>
public sealed record FixedPriceInput(decimal Total, decimal Base, decimal Fuel);

public static class FixedPriceBreakdown
{
    public const string BaseName = "Manually Rated";
    public const string FuelName = "Manually Rated Fuel";

    /// <summary>
    /// Amount alone is the base with no fuel. Base and/or Fuel make the total
    /// Base + Fuel; an Amount that disagrees with it is refused. Null when the
    /// row has no fixed price.
    /// </summary>
    public static (FixedPriceInput? Price, string? Error) Resolve(decimal? amount, decimal? baseAmount, decimal? fuel)
    {
        amount = Cents(amount);
        baseAmount = Cents(baseAmount);
        fuel = Cents(fuel);

        if (baseAmount is < 0 || fuel is < 0 || amount is < 0)
        {
            return (null, "Amount, Base and Fuel cannot be negative.");
        }

        if (baseAmount is null && fuel is null)
        {
            return amount is > 0 ? (new FixedPriceInput(amount.Value, amount.Value, 0m), null) : (null, null);
        }

        var b = baseAmount ?? 0m;
        var f = fuel ?? 0m;
        var total = b + f;
        if (amount is > 0 && amount.Value != total)
        {
            return (null, $"Amount {Money(amount.Value)} does not equal Base {Money(b)} + Fuel {Money(f)} = {Money(total)}. Remove Amount or make them agree.");
        }

        return total > 0 ? (new FixedPriceInput(total, b, f), null) : (null, null);
    }

    /// <summary>
    /// The text dbo.DD_InsertPricingBreakdown takes: lines joined by CR, each
    /// "Name=charge~driverCost". The fuel line only when there is fuel.
    /// </summary>
    public static string Build(decimal baseAmount, decimal fuel, decimal driverPay, decimal driverFuel)
    {
        var text = $"{BaseName}={Money(baseAmount)}~{Money(driverPay)}";
        return fuel > 0 ? $"{text}\r{FuelName}={Money(fuel)}~{Money(driverFuel)}" : text;
    }

    private static decimal? Cents(decimal? value) => value is null ? null : Math.Round(value.Value, 2, MidpointRounding.AwayFromZero);

    private static string Money(decimal value) => value.ToString("0.00", CultureInfo.InvariantCulture);
}
