#nullable disable
namespace RoutedOperations.Core.Domain.Despatch;

/// <summary>
/// A dimension band: cubic and weight from/to, and the rate per cubic unit.
/// Belongs to a rule set (SetId, spec 11.2) or, on the older rows, directly to
/// a client.
///
/// Pricing works per item: a client band that matches the item is used, and
/// when none of the client's bands matches, the default bands apply
/// (fncT_BulkZoneRate_WithLinehaul and the *_stpBulkScheduleJob_Insert procs).
/// </summary>
public partial class BulkZonePackageRate
{
    public int Id { get; set; }
    public DateTime Created { get; set; }
    public decimal CubicRate { get; set; }
    public decimal? FromCubic { get; set; }
    public decimal? ToCubic { get; set; }
    public int? ClientId { get; set; }
    public string Name { get; set; }
    public decimal? FromWeight { get; set; }
    public decimal? ToWeight { get; set; }
    public int? SetId { get; set; }
}
