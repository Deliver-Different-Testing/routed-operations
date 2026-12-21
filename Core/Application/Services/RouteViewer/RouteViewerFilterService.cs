// Route Viewer filter-dropdown service. The 5 lookup SPs the Home
// module hits on initial page load + when the date filter changes:
// ClientList, SpeedList, RegionList, SuburbList, TopUpList.
//
// SECURITY NOTE (T.2): the three filter SPs (RVW_stpBulkClients /
// RVW_stpBulkSpeeds / RVW_stpBulkRegions) are NOT NpAgentId-scoped -
// NP users see the full catalogue across tenants using their portal.
// This is a documented Section Z stakeholder decision (dropdown
// catalogues are metadata; less severe than the T.1 event-visibility
// leak but still crosses NP scope). Route Viewer preserves legacy
// behaviour pending Kevin/George decision on whether to filter.
using Microsoft.EntityFrameworkCore;
using RoutedOperations.Core.Application.Dtos.RouteViewer;
using DeliverDifferent.AccessControl;
using RoutedOperations.Core.Application.Services.Np;
using RoutedOperations.Core.Application.Services.Branches;
using RoutedOperations.Core.Domain;

namespace RoutedOperations.Core.Application.Services.RouteViewer;

public class RouteViewerFilterService(
    IDbContextFactory<DynamicDespatchDbContext> contextFactory,
    INpScopeResolver scopeResolver,
    IBranchScopeGuard branchGuard,
    IHttpContextAccessor httpContextAccessor,
    ILogger<RouteViewerFilterService> logger,
    // Optional so callers built without it (tests) behave as the Branch filter switch being OFF.
    IBranchFilterNormaliser? branchFilter = null) : BaseService(contextFactory)
{
    /// <summary>
    /// GET /api/runviewer/filters/clients - client dropdown for the
    /// filter panel + client-scope switcher. Passes the caller's own
    /// ContactID claim to the SP, which handles the tenant / external /
    /// multi-account branching internally.
    ///
    /// The contact used to come from the query string, so any caller could
    /// pass another contact (or none) and get that contact's client list.
    /// It is now the session's ContactID claim only (Routed Ops switches
    /// spec section 4: never take scope from the request).
    /// </summary>
    public async Task<List<LookupDto>> GetClientListAsync(DateTime? runDate)
    {
        // Tenant SP (2 params, verified 2026-08-07): RunDate, ContactID.
        // No MultipleClients param on the SP itself; caller uses the
        // result-set count client-side to derive multi-account state.
        // Result columns: ClientID, ClientCode -> map to LookupDto.
        var user = httpContextAccessor.HttpContext?.User;
        int? contactId = int.TryParse(user?.FindFirst("ContactID")?.Value, out var cid) ? cid : null;

        // Fail closed: what the SP does with a NULL contact is its business
        // for staff, but a non-staff caller with no contact gets nothing.
        if (contactId is null && (user is null || !CallerLane.IsStaff(user)))
        {
            return [];
        }

        logger.LogInformation("GetClientListAsync date={Date} contact={Contact}", runDate, contactId);

        var raw = await Context.Database.SqlQueryRaw<RawClientRow>(
            @"EXEC dbo.RVW_stpBulkClients @RunDate = @RunDate, @ContactID = @ContactID",
            SpParam.Of("@RunDate", runDate),
            SpParam.Of("@ContactID", contactId))
            .ToListAsync();

        // Branches B2: branch-limited staff pick only clients in their branches (and the house accounts).
        return await branchGuard.FilterClientRowsAsync(
            [.. raw.Select(r => new LookupDto { id = r.ClientID, label = r.ClientCode })], c => c.id);
    }

    /// <summary>GET /api/runviewer/filters/speeds - service-level
    /// dropdown scoped to the current date. SP returns SpeedId, Name.
    /// </summary>
    public async Task<List<LookupDto>> GetSpeedListAsync(DateTime? runDate)
    {
        var raw = await Context.Database.SqlQueryRaw<RawSpeedRow>(
            @"EXEC dbo.RVW_stpBulkSpeeds @RunDate = @RunDate",
            SpParam.Of("@RunDate", runDate))
            .ToListAsync();

        return [.. raw.Select(r => new LookupDto { id = r.SpeedId, label = r.Name })];
    }

    /// <summary>GET /api/runviewer/filters/regions - region dropdown.
    /// SP returns siteID, Name, Active. Active is carried through as
    /// `active` so the frontend "Active regions only" box can hide
    /// inactive regions (Steve 2026-11-27, Cheetah Phoenix / Las Vegas).</summary>
    /// <remarks>branchIds (card kevin-route-runs-region-filter-2026-12-19): with the tenant switch on and
    /// branches selected, only depots of those branches plus depots with no branch (decision Q4: a NULL-branch
    /// depot shows under every branch). The proc returns BranchId from 20261221160100 onward.</remarks>
    public async Task<List<RegionLookupDto>> GetRegionListAsync(DateTime? runDate, string? branchIds = null)
    {
        var branches = branchFilter is null ? BranchFilter.None : await branchFilter.NormaliseAsync(branchIds);
        if (branches.NoRows) return [];

        var raw = await Context.Database.SqlQueryRaw<RawRegionRow>(
            @"EXEC dbo.RVW_stpBulkRegions @RunDate = @RunDate",
            SpParam.Of("@RunDate", runDate))
            .ToListAsync();

        var set = BranchFilterNormaliser.Parse(branches.Branches);
        return [.. raw
            .Where(r => DepotInBranches(r.BranchId, set))
            .Select(r => ToRegionLookup(r.siteID, r.Name, r.Active))];
    }

    /// <summary>Depot kept for a Branch selection: no selection, a depot with no branch, or a selected branch.</summary>
    public static bool DepotInBranches(int? depotBranchId, IReadOnlyCollection<int> selected) =>
        selected.Count == 0 || depotBranchId is null || selected.Contains(depotBranchId.Value);

    /// <summary>
    /// GET /api/runviewer/filters/branches - Branch dropdown. Enabled = the tenant's RouteViewer.BranchFilter
    /// switch. Rows = active tblBranch rows by name; a branch-limited caller gets only their own branches.
    /// Disabled = no rows (the screen hides the control).
    /// </summary>
    public async Task<(bool Enabled, List<LookupDto> Rows)> GetBranchListAsync()
    {
        if (branchFilter is null || !await branchFilter.IsEnabledAsync()) return (false, []);
        // Network partners are never branch limited and never see the control, so they get no branch names either.
        var user = httpContextAccessor.HttpContext?.User;
        if (user is not null && CallerLane.IsNetworkPartner(user)) return (false, []);

        var query = Context.TblBranches.AsNoTracking().Where(b => b.Active);
        if (branchGuard.IsRestricted)
        {
            var claim = branchGuard.BranchIds;
            query = query.Where(b => claim.Contains(b.BranchId));
        }
        var rows = await query
            .OrderBy(b => b.Name)
            .Select(b => new LookupDto { id = b.BranchId, label = b.Name })
            .ToListAsync();
        return (true, rows);
    }

    /// <summary>Maps one RVW_stpBulkRegions row to the region dropdown DTO.
    /// Public static so the Active mapping is unit-testable without the SP
    /// (this repo avoids InternalsVisibleTo).</summary>
    public static RegionLookupDto ToRegionLookup(int siteId, string? name, bool active) =>
        new() { id = siteId, label = name, active = active };

    // Per-SP raw result rows. Property names MUST match SP result-set
    // column names (case-insensitive) so EF's SqlQueryRaw row-mapper
    // binds correctly. Extra columns SP returns are ignored.
    private class RawClientRow { public int ClientID { get; set; } public string? ClientCode { get; set; } }
    private class RawSpeedRow  { public int SpeedId { get; set; }  public string? Name { get; set; } }
    private class RawRegionRow { public int siteID { get; set; }   public string? Name { get; set; } public bool Active { get; set; } public int? BranchId { get; set; } }
    private class RawTopUpRow  { public int TopUpServiceID { get; set; } public string? TopUpServiceName { get; set; } }

    /// <summary>GET /api/runviewer/filters/suburbs - full suburb list
    /// for the GPS-form Select2 picker (Print Manager) and the
    /// address-fuzzy-match backing store. EF read over the tucSuburb
    /// entity (no SP - the target already has the entity registered
    /// on the base DespatchContext).</summary>
    public async Task<List<SuburbLookupDto>> GetSuburbListAsync()
    {
        return await Context.TucSuburbs
            .Select(s => new SuburbLookupDto
            {
                id = s.UcsuId,
                label = s.UcsuName,
                alias = s.GoogleSuburbAlias
            })
            .ToListAsync();
    }

    /// <summary>GET /api/runviewer/filters/topup-services - TopUp
    /// service dropdown for the Book Top Up dialog.</summary>
    public async Task<List<LookupDto>> GetTopUpListAsync()
    {
        var raw = await Context.Database.SqlQueryRaw<RawTopUpRow>(
            @"EXEC dbo.RVW_stpTopUpServices")
            .ToListAsync();

        return [.. raw.Select(r => new LookupDto { id = r.TopUpServiceID, label = r.TopUpServiceName })];
    }
}
