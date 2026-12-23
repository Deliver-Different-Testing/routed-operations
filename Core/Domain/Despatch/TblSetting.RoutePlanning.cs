// Route planning partial (card kevin-route-builder-gps-print-2026-12-18).
// Read by RunEtaService (Part 3). DefaultStopMinutes is added by DBMigrationV2
// 20261221100000_RoutePlanningColumns; the TrackingEta defaults already exist
// on every tenant (NZ staging and US seed checked 2026-12-18).
#nullable disable

namespace RoutedOperations.Core.Domain.Despatch;

public partial class TblSetting
{
    /// <summary>
    /// Tenant fallback stop minutes when neither the rate's extra charge
    /// (WaitTimeIncluded) nor the service (tucJobType pickup / delivery stop
    /// minutes) has a value. NULL or 0 = the app uses 5.
    /// TODO(RB-D1-setting): edited on Kerran's Settings form, not built here.
    /// </summary>
    public int? DefaultStopMinutes { get; set; }

    public int? TrackingEtaEarlyMinutesDefault { get; set; }

    public int? TrackingEtaLateMinutesDefault { get; set; }
}
