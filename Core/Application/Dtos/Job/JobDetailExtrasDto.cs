namespace RoutedOperations.Core.Application.Dtos.Job;

/// <summary>
/// The "heavy" fields that used to ride on <see cref="BulkJobDto"/> in every
/// /api/jobs list response, now fetched lazily via GET /api/jobs/{id}/detail
/// only when the operator selects a job to open the JobDetail modal.
///
/// Dropping these from the list projection cut the /api/jobs payload
/// significantly for busy days (500+ jobs, ~50-100 bytes each = 25-50 KB
/// removed pre-compression). Notes can be several hundred chars per row
/// making the win bigger on tenants with heavy note usage.
/// </summary>
public class JobDetailExtrasDto
{
    public int BulkJobId { get; set; }
    public string? Notes { get; set; }
    public string? TrackingEmail { get; set; }
    public string? TrackingMobile { get; set; }
    public string? ProofOfDeliveryEmail { get; set; }
    public string? ProofOfDeliveryMobile { get; set; }
    // Part 3 stop minutes (spec R1 and R3), per half: the rate's extra-charge
    // WaitTimeIncluded (RO_stpBulkJobStopMinutes for this one job, one value
    // for both halves), else the service's tucJobType.PickupStopMinutes /
    // DeliveryStopMinutes, else tblSetting.DefaultStopMinutes, else 5. So the
    // two halves can differ when the service sets them differently. Fetched
    // here, not on the /api/jobs list, so a list reload never rates the whole day.
    public int PickupStopMinutes { get; set; }
    /// <summary>"rate", "service" or "default".</summary>
    public string PickupStopMinutesSource { get; set; } = "default";
    public int DeliveryStopMinutes { get; set; }
    /// <summary>"rate", "service" or "default".</summary>
    public string DeliveryStopMinutesSource { get; set; } = "default";
    /// <summary>Pieces DeliveryStopMinutes was multiplied by (per-piece service), else null.</summary>
    public int? DeliveryStopPieces { get; set; }
}
