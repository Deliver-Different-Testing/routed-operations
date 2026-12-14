namespace RoutedOperations.Core.Application.Services.BulkImport;

public sealed record BulkVehicle(int Id, string? Name);

public sealed record BulkVehicleResult(int? VehicleSizeId, string? Error)
{
    public bool IsMatch => VehicleSizeId.HasValue;
}

/// <summary>
/// Reads a file's Vehicle cell against the tenant's vehicle sizes: id first, then name.
/// Used outside NZ, where the NZ dimension estimate gives the wrong vehicle.
/// </summary>
public static class BulkVehicleResolver
{
    public static BulkVehicleResult Resolve(IReadOnlyList<BulkVehicle> sizes, string? value)
    {
        var v = value?.Trim();
        if (string.IsNullOrEmpty(v))
        {
            return new(null, "Vehicle is required. Enter a vehicle name or id from your vehicle sizes.");
        }

        var match = int.TryParse(v, out var id)
            ? sizes.FirstOrDefault(s => s.Id == id)
            : sizes.FirstOrDefault(s => string.Equals(s.Name?.Trim(), v, StringComparison.OrdinalIgnoreCase));

        return match is null
            ? new(null, $"Vehicle '{v}' isn't in your vehicle sizes. Enter a vehicle name or id from the list.")
            : new(match.Id, null);
    }
}
