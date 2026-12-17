namespace RoutedOperations.Core.Application.Services.BulkImport;

/// <summary>One of the tenant's VehicleSize rows, as the US bulk import picks from them.</summary>
public sealed record BulkVehicleSize(int Id, string? Name, int? ClientId, bool DefaultForBooking);

/// <summary>A client's tblClientContact row: the contact and its DefaultJobSize text.</summary>
public sealed record BulkClientContactDefault(int ContactId, string? DefaultJobSize);

/// <summary>The vehicle a US row is rated and booked on, or why the row is refused.</summary>
public sealed record BulkVehiclePick(int? VehicleSizeId, string? VehicleName, string? Error)
{
    public bool IsRefused => Error != null;
}

/// <summary>
/// The vehicle size for a US bulk import row (UC-1171). Replaces the hard-coded
/// NZ ids (EstimateVehicleSize, and 3 / 2 on the on-demand path), which are not
/// the vehicles a US tenant has. NZ and AU do not use this.
/// </summary>
// TODO(D1): provisional, booking-page order; Steve to confirm
public static class BulkVehicleDefault
{
    /// <summary>
    /// The vehicles the client may book, in the booking page's order: the
    /// tenant-wide rows and the client's own (booking VehicleSizeService.Get,
    /// ClientId == clientId || ClientId == null, ordered by name).
    /// </summary>
    public static IReadOnlyList<BulkVehicleSize> ForClient(IEnumerable<BulkVehicleSize> all, int clientId) =>
        [.. all.Where(v => v.ClientId == null || v.ClientId == clientId)
            .OrderBy(v => v.Name ?? string.Empty, StringComparer.OrdinalIgnoreCase)
            .ThenBy(v => v.Id)];

    /// <summary>
    /// The DefaultJobSize of the contact the booking page would book under
    /// (booking ClientApp bookedUnder.ts defaultContact): the importing contact's
    /// row for this client, else the client's only active contact. Null when the
    /// client has several active contacts and none is the importing one.
    /// <paramref name="clientContacts"/> holds the active contacts only; the
    /// caller filters on tucClientContact.Active.
    /// </summary>
    public static string? ContactDefaultJobSize(IReadOnlyList<BulkClientContactDefault> clientContacts, int importingContactId)
    {
        var mine = clientContacts.FirstOrDefault(c => c.ContactId == importingContactId);
        if (mine != null)
        {
            return mine.DefaultJobSize;
        }

        return clientContacts.Count == 1 ? clientContacts[0].DefaultJobSize : null;
    }

    /// <summary>
    /// First hit wins:
    /// 1. the file's Vehicle cell, when non-blank (id first, then name); a cell
    ///    that matches no vehicle refuses the row;
    /// 2. the contact's DefaultJobSize, when it is the id of one of these vehicles;
    /// 3. the vehicle marked DefaultForBooking;
    /// 4. the first vehicle by name.
    /// <paramref name="sizes"/> is the client's list from <see cref="ForClient"/>.
    /// With no vehicles at all there is nothing to pick: no id and no error, so
    /// the row is rated without a vehicle and comes back "No rate", as the
    /// booking page would show it.
    /// </summary>
    public static BulkVehiclePick Pick(IReadOnlyList<BulkVehicleSize> sizes, string? fileVehicle, string? contactDefaultJobSize)
    {
        if (!string.IsNullOrWhiteSpace(fileVehicle))
        {
            var resolved = BulkVehicleResolver.Resolve([.. sizes.Select(s => new BulkVehicle(s.Id, s.Name))], fileVehicle);
            return resolved.IsMatch
                ? Picked(sizes.First(s => s.Id == resolved.VehicleSizeId))
                : new BulkVehiclePick(null, null, resolved.Error);
        }

        if (int.TryParse(contactDefaultJobSize?.Trim(), out var contactVehicleId) && sizes.FirstOrDefault(s => s.Id == contactVehicleId) is { } contactVehicle)
        {
            return Picked(contactVehicle);
        }

        var chosen = sizes.FirstOrDefault(s => s.DefaultForBooking) ?? sizes.FirstOrDefault();
        return chosen == null ? new BulkVehiclePick(null, null, null) : Picked(chosen);
    }

    private static BulkVehiclePick Picked(BulkVehicleSize v) => new(v.Id, v.Name, null);
}
