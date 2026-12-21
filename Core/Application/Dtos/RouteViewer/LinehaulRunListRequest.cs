namespace RoutedOperations.Core.Application.Dtos.RouteViewer;

public class LinehaulRunListRequest
{
    public DateTime? RunDate { get; set; }
    public int? ClientId { get; set; }
    public string? ClientIds { get; set; }
    public string? FromRegionIds { get; set; }
    public string? RegionIds { get; set; }
    public string? SpeedIds { get; set; }

    /// <summary>Branch filter: comma-separated tblBranch ids. Ignored (sent as NULL) unless the tenant's
    /// RouteViewer.BranchFilter switch is on; narrowed to the caller's branches when they are branch-limited.</summary>
    public string? BranchIds { get; set; }
}

public class RegionOverviewRequest
{
    public DateTime? RunDate { get; set; }
    public string? ClientIds { get; set; }
    public string? SpeedIds { get; set; }

    /// <summary>Linehaul overview variant adds From/To region filters
    /// (unused by Home overview).</summary>
    public string? FromRegionIds { get; set; }
    public string? RegionIds { get; set; }

    /// <summary>Branch filter for the LINEHAUL overview only. The Home (run) overview never takes the
    /// Branch selection (decision Q2): it groups by branch instead when the switch is on.</summary>
    public string? BranchIds { get; set; }
}
