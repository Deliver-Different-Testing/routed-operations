namespace RoutedOperations.Core.Application.Dtos.Job;

public class UpdateJobDetailRequest
{
    public int JobId { get; set; }
    public string Field { get; set; } = string.Empty;
    public string Value { get; set; } = string.Empty;
}

/// <summary>
/// Route Builder right-click "Treat as pickup / delivery / both / auto".
/// StopKind: null = auto (derive from coordinates), 1 = Delivery, 2 = Pickup, 3 = Both.
/// </summary>
public class UpdateStopKindRequest
{
    public byte? StopKind { get; set; }
}

/// <summary>Part 5 right-click / JobDetail "Mark on dock" (true) or "Mark not on dock" (false).</summary>
public class SetDockedRequest
{
    public bool Docked { get; set; }
}

/// <summary>
/// Part 5 "Confirmed with customer". Date = yyyy-MM-dd, or null to clear.
/// </summary>
public class SetCustomerConfirmedRequest
{
    public string? Date { get; set; }
}

public class UpdateGpsRequest
{
    public int JobId { get; set; }
    public string Address { get; set; } = string.Empty;
    public string Lat { get; set; } = string.Empty;
    public string Lng { get; set; } = string.Empty;
    public string PostCode { get; set; } = string.Empty;
}

public class VoidJobsRequest
{
    public List<int> JobIds { get; set; } = new();
    public bool IsVoid { get; set; }
    public DateTime RunDate { get; set; }
}

/// <summary>
/// Result of POST /api/jobs/bulk-move. Same JSON shape as the anonymous object
/// it replaces; named so the controller can skip the ETA recalc when nothing moved.
/// </summary>
public sealed record BulkUpdateRouteDateResult(
    int Success,
    int Failed,
    IReadOnlyList<object> Details,
    string Message,
    string RunName,
    string NewDate);

public class BulkUpdateRouteDateRequest
{
    public List<int> JobIds { get; set; } = new();
    public DateTime NewDate { get; set; }
    public string RunName { get; set; } = string.Empty;
}
