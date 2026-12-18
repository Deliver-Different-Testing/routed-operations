// Route planning partial (card kevin-route-builder-gps-print-2026-12-18).
// Existing columns read by RunEtaService for the estimated window width.
// Kept out of the EF Power Tools file so a regen does not drop them.
#nullable disable

namespace RoutedOperations.Core.Domain.Despatch;

public partial class TblClientAvailableSpeed
{
    public int? TrackingEtaEarlyMinutes { get; set; }

    public int? TrackingEtaLateMinutes { get; set; }
}
