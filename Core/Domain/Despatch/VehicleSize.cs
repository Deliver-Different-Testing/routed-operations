#nullable disable
using System.ComponentModel.DataAnnotations.Schema;

namespace RoutedOperations.Core.Domain.Despatch;

/// <summary>
/// Vehicle preset with a cubic capacity ceiling. Feeds the Build Runs config
/// modal's Vehicle Capacity dropdown so operators can pick a known vehicle
/// instead of typing the m^3 value by hand.
/// </summary>
[Table("VehicleSize")]
public partial class VehicleSize
{
    [Column("VehicleSizeID")]
    public int VehicleSizeId { get; set; }
    public string VehicleName { get; set; }
    public decimal? CubicCapacity { get; set; }
    /// <summary>Null = every client; set = that client's own vehicle (booking VehicleSizeService.Get).</summary>
    [Column("ClientID")]
    public int? ClientId { get; set; }
    /// <summary>The tenant's default vehicle on the booking page.</summary>
    public bool DefaultForBooking { get; set; }
}
