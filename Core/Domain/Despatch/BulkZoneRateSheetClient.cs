#nullable disable
namespace RoutedOperations.Core.Domain.Despatch;

/// <summary>
/// A client assigned to a rate sheet (migration 20261030150000). Mapped so
/// the postcode group delete can refuse a group whose sheet still has
/// clients; FK_BulkZoneRateSheetClient_Sheet would otherwise fail it.
/// </summary>
public partial class BulkZoneRateSheetClient
{
    public int ClientId { get; set; }

    public int PostcodeGroupId { get; set; }

    public int SheetId { get; set; }
}
