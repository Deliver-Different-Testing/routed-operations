using Microsoft.EntityFrameworkCore;
using RoutedOperations.Core.Domain.Despatch;
using Serilog;

namespace RoutedOperations.Core.Application.Services.BulkImport;

/// <summary>One AU row's fixed price inputs plus what the driver rate lookup needs.</summary>
internal sealed record AuFixedPriceRow(
    int ClientId,
    int SpeedId,
    int VehicleSizeId,
    decimal? Amount,
    decimal? Base,
    decimal? Fuel,
    decimal? DriverPay,
    string? FromLatitude,
    string? FromLongitude,
    string? FromState,
    int? FromZip,
    string? ToLatitude,
    string? ToLongitude,
    string? ToState,
    int? ToZip,
    int Quantity,
    decimal PerItemWeight,
    decimal? Length,
    decimal? Width,
    decimal? Height,
    DateTime BookTime);

/// <summary>Price is null when the row has no fixed price (Error null) or was refused (Error set).</summary>
internal sealed record AuFixedPriceOutcome(FixedPriceInput? Price, string? Breakdown, string? Error);

public partial class BulkImportServiceV2
{
    private static readonly AuFixedPriceOutcome NoFixedPrice = new(null, null, null);

    /// <summary>
    /// AU only. Works out the fixed price and the breakdown text for a row before it
    /// is booked, so a row with no driver rate is refused and leaves no orphan job.
    /// </summary>
    private async Task<AuFixedPriceOutcome> ResolveAuFixedPriceAsync(AuFixedPriceRow row)
    {
        var (price, error) = FixedPriceBreakdown.Resolve(row.Amount, row.Base, row.Fuel);
        if (error != null)
        {
            return new AuFixedPriceOutcome(null, null, error);
        }

        if (price == null)
        {
            return NoFixedPrice;
        }

        if (row.DriverPay is < 0)
        {
            return new AuFixedPriceOutcome(null, null, "Driver Pay cannot be negative.");
        }

        var driverPay = row.DriverPay;
        var driverFuel = 0m;
        if (driverPay == null || price.Fuel > 0)
        {
            var request = await BuildAuDriverRateRequestAsync(row);
            if (request == null)
            {
                return new AuFixedPriceOutcome(null, null, "Couldn't find the distance for the driver rate. Try again, or add a Driver Pay column.");
            }

            var rates = await GetExceleratorRatesAsync(request);
            var rateRow = UsBulkRating.PickRateRow(rates, row.SpeedId);
            if (driverPay == null)
            {
                if (rateRow?.DriverPay is not > 0)
                {
                    var speedName = await Context.TucJobTypes
                        .Where(s => s.UcjtId == row.SpeedId)
                        .Select(s => s.UcjtName)
                        .FirstOrDefaultAsync();
                    return new AuFixedPriceOutcome(null, null,
                        $"No driver rate for {(string.IsNullOrWhiteSpace(speedName) ? $"speed {row.SpeedId}" : speedName)} (vehicle {row.VehicleSizeId}). Add a Driver Pay column or set up the rate.");
                }

                driverPay = rateRow.DriverPay;
            }

            driverFuel = price.Fuel > 0 ? rateRow?.DriverFuel ?? 0m : 0m;
        }

        return new AuFixedPriceOutcome(price, FixedPriceBreakdown.Build(price.Base, price.Fuel, driverPay.Value, driverFuel), null);
    }

    private async Task<ExceleratorRateRequest?> BuildAuDriverRateRequestAsync(AuFixedPriceRow row)
    {
        var job = new TblBulkJob
        {
            ClientId = row.ClientId,
            Speed = row.SpeedId,
            Size = row.VehicleSizeId,
            BookTime = row.BookTime,
            PickUpLatitude = row.FromLatitude,
            PickUpLongitude = row.FromLongitude,
            PickupAddressLine6 = row.FromState,
            PickupAddressLine7 = row.FromZip?.ToString(),
            FromPostCode = row.FromZip,
            DeliveryLatitude = row.ToLatitude,
            DeliveryLongitude = row.ToLongitude,
            DeliveryAddressLine6 = row.ToState,
            DeliveryAddressLine7 = row.ToZip?.ToString(),
            ToPostCode = row.ToZip,
            Qty = (short)Math.Clamp(row.Quantity, 1, short.MaxValue),
            Weight = row.PerItemWeight,
            Length = row.Length,
            Width = row.Width,
            Height = row.Height
        };

        var origin = UsBulkRating.PickOrigin(job, null);
        var from = UsBulkRating.LatLng(origin.Latitude, origin.Longitude);
        var to = UsBulkRating.LatLng(job.DeliveryLatitude, job.DeliveryLongitude);
        var km = 0;
        if (from != null && to != null)
        {
            var routed = await GetKmAsync(from, to);
            if (routed == null)
            {
                return null;
            }

            km = routed.Value;
        }

        return UsBulkRating.BuildRequest(
            job, origin, UsBulkRating.StatePassThrough(origin.State), UsBulkRating.StatePassThrough(row.ToState),
            km, zipOptional: true, metric: true)!;
    }

    /// <summary>
    /// Rewrites the job's breakdown through dbo.DD_InsertPricingBreakdown; the
    /// TR_PricingBreakdown_tucJob_Sync trigger then recomputes the job's charge, driver
    /// pay and fuel. Virtual so tests can stand in for the database.
    /// </summary>
    protected virtual async Task InsertPricingBreakdownAsync(int jobId, string pricingBreakdown) =>
        await Context.Database.ExecuteSqlInterpolatedAsync(
            $"EXEC [dbo].[DD_InsertPricingBreakdown] @JobID = {jobId}, @PrebookJobID = NULL, @PricingBreakdown = {pricingBreakdown}");

    /// <summary>Returns a warning when the breakdown could not be saved; the job stays booked and counted.</summary>
    private async Task<string?> ApplyAuFixedPriceBreakdownAsync(int jobId, string jobNumber, string breakdown)
    {
        try
        {
            await InsertPricingBreakdownAsync(jobId, breakdown);
            return null;
        }
        catch (Exception ex)
        {
            Log.Error(ex, "AU fixed price breakdown failed for job {JobNumber} (ID {JobId})", jobNumber, jobId);
            return $"Job {jobNumber} was booked, but its price breakdown didn't save, so its price, fuel and driver pay may be wrong. Check the job before importing it again. ({ex.Message})";
        }
    }
}
