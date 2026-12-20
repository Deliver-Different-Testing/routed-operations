// Route planning partial (card kevin-route-builder-gps-print-2026-12-18).
// Columns added by DBMigrationV2 20261221100000_RoutePlanningColumns. Only
// StopKind (Part 4), the Docked* / CustomerConfirmed* columns (Part 5) and
// the Est* columns (Part 3, written by RunEtaService) are mapped.
#nullable disable

using System.ComponentModel.DataAnnotations.Schema;

namespace RoutedOperations.Core.Domain.Despatch;

public partial class TblBulkJob
{
    /// <summary>
    /// Explicit stop kind. NULL = derive from coordinates on the client
    /// (lib/stopKind.ts). 1 = Delivery, 2 = Pickup, 3 = Both.
    /// </summary>
    [Column("StopKind")]
    public byte? StopKind { get; set; }

    /// <summary>Part 5 manual "Mark on dock". NULL = not marked.</summary>
    [Column("DockedManualAt")]
    public DateTime? DockedManualAt { get; set; }

    [Column("DockedManualBy")]
    public string DockedManualBy { get; set; }

    /// <summary>
    /// Part 5 date agreed with the customer. NULL = unconfirmed.
    /// Copied to dbo.tblJobRoutePlan at push live (20261221100400). A re-push
    /// refreshes it only for a live, unassigned, not-void UT/EH-speed job on
    /// the same date; any other re-push fails, so for normal jobs it is a
    /// push-time snapshot and later changes here are not carried across.
    /// </summary>
    [Column("CustomerConfirmedDate", TypeName = "date")]
    public DateTime? CustomerConfirmedDate { get; set; }

    [Column("CustomerConfirmedAt")]
    public DateTime? CustomerConfirmedAt { get; set; }

    [Column("CustomerConfirmedBy")]
    public string CustomerConfirmedBy { get; set; }

    // Part 3 estimated stop times, tenant local like DeliveryWindowStart.
    // Written by RunEtaService on the saved run order; cleared when the job
    // leaves its run. Never copied over DeliveryWindowStart/End.
    /// <summary>Existing column, read for the default run start (R2).</summary>
    [Column("PickupReadyDateTime")]
    public DateTime? PickupReadyDateTime { get; set; }

    [Column("EstArrival")]
    public DateTime? EstArrival { get; set; }

    [Column("EstDeparture")]
    public DateTime? EstDeparture { get; set; }

    [Column("EstWindowStart")]
    public DateTime? EstWindowStart { get; set; }

    [Column("EstWindowEnd")]
    public DateTime? EstWindowEnd { get; set; }

    /// <summary>When the Est* values were last computed (UTC).</summary>
    [Column("EstCalculatedUtc", TypeName = "datetime2(0)")]
    public DateTime? EstCalculatedUtc { get; set; }
}
