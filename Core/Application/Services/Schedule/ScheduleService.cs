using System.Diagnostics;
using System.Security.Claims;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Storage;
using RoutedOperations.Core.Application.Dtos.Schedule;
using RoutedOperations.Core.Application.Services.Courier;
using RoutedOperations.Core.Application.Services.Pricing;
using RoutedOperations.Core.Application.Utilities;
using RoutedOperations.Core.Domain;
using RoutedOperations.Core.Domain.Despatch;

namespace RoutedOperations.Core.Application.Services.Schedule;

/// <summary>
/// Schedule module service.
///
/// Rewired 2026-09-08 (AddScheduleHeaderAndIdKeyedLinks) so a "schedule
/// group" is a `tblBulkRunScheduleHeader` row. Column names were
/// renamed 2026-09-09 (RenameScheduleIdToClarifyKeySpace) to remove
/// the collision with the day-row PK:
///
///   tblBulkRunScheduleHeader.ScheduleId       - header PK (identity)
///   tblBulkRunSchedule.ScheduleId             - day-row FK to header
///   tblBulkRunSchedule.BulkRunScheduleId      - day-row PK (legacy, unchanged)
///   tblScheduleClient.(ScheduleId, ClientId)  - link table PK/FK
///
/// Postcode junction keys on ScheduleId (re-key, 2026-10-16); the polygon
/// junction was retired. Writes still carry ScheduleName until the step-3
/// migration drops it, because it is half of the database key.
///
/// Public API keeps the (Name, LegacyClientId) tuple as the group
/// identifier for one release so existing consumers do not break; the
/// tuple is resolved to a header entity internally at the top of each
/// entry point. New scheduleId-based overloads live alongside for
/// callers that want the modern shape.
///
/// Resolution rule: ScheduleClientResolver.BookableHeaderIds. A client's
/// schedules are the live headers it has a link row for PLUS every live
/// IsDefault header, the UNION rule the booking functions use. Only
/// GetSchedulesForClientAsync also drops a default the client owns a clone
/// of; the client-filtered lists keep both. The 2026-09-08 brief §3 wording "if it has
/// none, the defaults" was never what the code did (card
/// bulk-import-schedule-client-links, 2026-12-01).
/// </summary>
public class ScheduleService(
    IDbContextFactory<DynamicDespatchDbContext> contextFactory,
    ILogger<ScheduleService> logger,
    TenantScopedCache cache,
    IScheduleConverter converter,
    IHttpContextAccessor httpContextAccessor,
    Branches.IBranchScopeGuard? branchGuard = null)
    : BaseService(contextFactory)
{
    /// <summary>
    /// Which tenant this caller is on, read from the CountryCode claim the
    /// Hub cookie carries. Literal "US" is the US path and anything else,
    /// including a missing claim, is NZ, matching TerritoryService and
    /// ZoneLookupService rather than inventing a third rule.
    ///
    /// Note the claim is the only source worth reading: tblSetting.CountryCode
    /// is NULL on both US tenants (measured 27 Oct), so a database-side test
    /// would answer NZ for them.
    /// </summary>
    private bool IsUsTenant() =>
        string.Equals(
            httpContextAccessor.HttpContext?.User.FindFirstValue("CountryCode"),
            "US",
            StringComparison.OrdinalIgnoreCase);

    /// <summary>
    /// SQL Server hands datetime2 back as Kind=Unspecified, which
    /// RoundtripKind writes without a Z. Every audit column here is UTC, so
    /// say so (same as AutoAssignLogService.AsUtc).
    /// </summary>
    private static DateTime? AsUtc(DateTime? value) =>
        value.HasValue ? DateTime.SpecifyKind(value.Value, DateTimeKind.Utc) : null;

    /// <summary>The signed-in user for Created/Updated/RetiredBy.</summary>
    private string CurrentUser() =>
        ScheduleHeaderStamp.UserName(httpContextAccessor.HttpContext?.User);

    /// <summary>The signed-in user's ContactID for ModifiedBy, or null (no
    /// stamp).</summary>
    private int? CurrentContactId() =>
        ScheduleHeaderStamp.ContactId(httpContextAccessor.HttpContext?.User);

    private readonly ILogger<ScheduleService> _logger = logger;

    // Collapses a saved schedule onto its detail row. See IScheduleConverter
    // for why the derivation stays in the stored procedure.
    private readonly IScheduleConverter _converter = converter;

    // Cache key + TTL for ListSummaryAsync (all-live browse path only).
    // 30s matches the frontend's React Query staleTime so a rapid
    // tab-switch or refetch cycle (invalidate + re-render) serves from
    // memory instead of re-hitting the DB. Every write path calls
    // InvalidateListSummaryCache below so operator mutations still
    // surface immediately. Per-client and legacy-flag entry points are
    // NOT cached: they hit different code paths and are only called by
    // niche legacy views; safer to leave them uncached than to grow the
    // invalidation surface.
    /// <summary>Upper bound on the occurrences field, matching the CHECK on
    /// both columns. 14 originally (decision D2 of the occurrences spec),
    /// raised to 60 on 2026-10-14 by 20261014090000: 14 was arbitrary and
    /// clamping at it cost 21 client and schedule pairs dates they are
    /// offered today, the largest wanting 53.
    ///
    /// Note this counts OCCURRENCES while OccurrencePreviewHorizonDays
    /// counts DAYS, and they are not the same 60. A schedule running once a
    /// week asked for 60 will preview about 8, because the horizon runs out
    /// first. That is correct and visible rather than silent: the preview
    /// shows what the booking page would actually offer.</summary>
    private const int MaxOccurrencesAhead = 60;

    /// <summary>How far the preview looks forward. Same 60 days the
    /// availability functions use, so a schedule the booking page cannot
    /// fill inside the horizon previews as short here too rather than
    /// quietly reaching further.</summary>
    private const int OccurrencePreviewHorizonDays = 60;

    private const string AllLiveListCacheKey = "schedules-v2:list-summary:all-live";
    private static readonly TimeSpan ListSummaryCacheTtl = TimeSpan.FromSeconds(30);

    /// <summary>
    /// Wipes the all-live ListSummaryAsync cache for the current tenant.
    /// Called from every mutation so operator writes surface on the next
    /// read without waiting for the 30s TTL. O(1).
    /// </summary>
    private void InvalidateListSummaryCache()
    {
        cache.Invalidate(AllLiveListCacheKey);
    }

    /// <summary>
    /// Patch ONE schedule's row into the cached all-live list instead of
    /// dropping the whole entry, and fall back to dropping it if there is
    /// nothing to patch.
    ///
    /// Why, measured on the office-local copy 2026-10-20. Invalidating makes
    /// the next reader rebuild from scratch, and a save is the worst possible
    /// moment to ask for that: the writer's own locks are still settling, so
    /// all four wave-2 queries block on them. One save produced a 19.9s list
    /// load (link=19722 rows=18923 ovrScope=19168 ovrFull=16625) against a
    /// 0.3 to 3.2s steady state, and every concurrent reader waited on the
    /// same single-flight gate. Recomputing one schedule touches the same
    /// code path but with liveHeaderIds narrowed to a single id, so wave 2
    /// reads a handful of rows rather than 7,748.
    ///
    /// This keeps the property the invalidation was there for: the operator
    /// still sees their own write on the very next read, because the row is
    /// recomputed rather than left stale. Ordering is preserved because the
    /// list's contract is Name ascending, OrdinalIgnoreCase.
    ///
    /// An empty result means the header is no longer in the all-live set, so
    /// the row is dropped rather than re-added. Any failure falls through to
    /// the old behaviour, which is correct but slow, never wrong.
    /// </summary>
    internal async Task RefreshListSummaryEntryAsync(int scheduleId)
    {
        try
        {
            var patched = await cache.TryPatchAsync<List<ScheduleGroupSummaryDto>>(
                AllLiveListCacheKey,
                ListSummaryCacheTtl,
                async current =>
                {
                    var fresh = await ListSummaryUncachedAsync(
                        clientId: null,
                        includeClientSpecific: false,
                        includeAllLive: true,
                        onlyScheduleIds: [scheduleId]);

                    var next = current.Where(s => s.ScheduleId != scheduleId).ToList();
                    next.AddRange(fresh);
                    return
                    [
                        .. next
                            .OrderBy(s => s.Name, StringComparer.OrdinalIgnoreCase)
                    ];
                },
                sliding: false);

            if (!patched)
            {
                InvalidateListSummaryCache();
            }
        }
        catch (Exception ex)
        {
            // Never let a cache optimisation fail a save that already
            // committed. Dropping the key is always safe.
            _logger.LogWarning(ex,
                "List summary patch failed for schedule {ScheduleId}; invalidating instead",
                scheduleId);
            InvalidateListSummaryCache();
        }
    }

    // ─── READS ─────────────────────────────────────────────────────────────

    /// <summary>
    /// Slim list-view projection used by the Schedules tab. Server-side
    /// aggregates on the junction / zone / linehaul tables so the initial
    /// page load stays sub-500ms even on tenants with 2k+ schedules.
    ///
    /// `includeClientSpecific`:
    ///   - false (default): only headers with IsDefault = 1. The flag
    ///     alone, NOT "has no link rows": since spec 6.1 a default may
    ///     have clients configured on it and is still a default. Fastest.
    ///   - true: every live header, regardless of link state. Used by the
    ///     Schedules tab search box so operators can find a per-client
    ///     schedule by name without knowing the client code up front.
    /// </summary>
    public async Task<List<ScheduleGroupSummaryDto>> ListSummaryAsync(int? clientId, bool includeClientSpecific = false, bool includeAllLive = false)
    {
        // Response cache for the heavy all-live browse path. This is the
        // path hit by /api/v2/schedules ?type=all which drives the
        // Schedules NEW page's main table + tab-count badge. On a 2k+
        // schedule tenant the underlying enrichment is 2-3s of network
        // round-trips; a 30s cache turns every subsequent request in the
        // window into ~10ms. Every mutation entry point in this service
        // calls InvalidateListSummaryCache so operator writes still
        // surface immediately.
        if (includeAllLive && clientId == null && !includeClientSpecific)
        {
            return await cache.GetOrSetAsync(
                AllLiveListCacheKey,
                ListSummaryCacheTtl,
                ComputeListSummaryAsync,
                sliding: false);
        }
        return await ListSummaryUncachedAsync(clientId, includeClientSpecific, includeAllLive);

        Task<List<ScheduleGroupSummaryDto>> ComputeListSummaryAsync() =>
            ListSummaryUncachedAsync(clientId, includeClientSpecific, includeAllLive);
    }

    /// <param name="onlyScheduleIds">
    /// Restricts the computation to these headers. Null means every live
    /// header, which is the browse path. Passing a single id is what the
    /// post-save cache patch uses (see RefreshListSummaryEntryAsync): every
    /// wave-2 query already filters on liveHeaderIds, which is derived from
    /// the header set, so narrowing the headers narrows the whole second wave
    /// without touching any of those queries. Wave 1 is left unscoped on
    /// purpose; it is nine small lookups totalling well under 100ms and
    /// several of them have no schedule to filter by.
    /// </param>
    private async Task<List<ScheduleGroupSummaryDto>> ListSummaryUncachedAsync(
        int? clientId, bool includeClientSpecific, bool includeAllLive,
        IReadOnlyCollection<int>? onlyScheduleIds = null)
    {
        // Perf 2026-09-17 v2: v1 parallelization dropped 11 sequential
        // round-trips to 3 waves (~5s -> ~3s). v2 pushes the three
        // junction "fetch full table then group-by in memory" queries
        // (zones, linehaul legs, RouteSchedule) to SQL-side GROUP BY so
        // we ship pre-aggregated counts instead of tens of thousands of
        // raw rows. Also adds per-task Stopwatch timing so we can spot
        // any remaining bottleneck query from the log without another
        // profiling pass.
        var totalSw = Stopwatch.StartNew();

        // ─── Wave 1: independent lookups. All 8 queries fire together.
        //          Every "count-per-scheduleId" is now a SQL-side GROUP BY
        //          returning ~thousands of small rows instead of full
        //          junction tables. RouteSchedule aggregation is the
        //          biggest single win: previously shipped every row of a
        //          potentially 100k+-row junction, now ships a single count
        //          per day-row via COUNT + DISTINCT in the DB.
        var depotNamesTask = Timed(async () =>
        {
            await using var ctx = await contextFactory.CreateDbContextAsync();
            return await ctx.TblBulkRegions.AsNoTracking()
                .ToDictionaryAsync(r => r.BulkRegionId, r => r.Name);
        });
        var speedNamesTask = Timed(async () =>
        {
            await using var ctx = await contextFactory.CreateDbContextAsync();
            return await ctx.TucJobTypes.AsNoTracking()
                .ToDictionaryAsync(t => t.UcjtId, t => t.UcjtName);
        });
        var headersTask = Timed(async () =>
        {
            await using var ctx = await contextFactory.CreateDbContextAsync();
            var q = ctx.BulkRunScheduleHeaders.AsNoTracking()
                .Where(h => h.RetiredUtc == null);
            // The one narrowing that matters: everything in wave 2 keys off
            // the header set, so scoping here scopes the expensive half.
            if (onlyScheduleIds != null)
            {
                q = q.Where(h => onlyScheduleIds.Contains(h.ScheduleId));
            }

            return await q.ToListAsync();
        });
        var postcodeCountsTask = Timed(async () =>
        {
            await using var ctx = await contextFactory.CreateDbContextAsync();
            return await ctx.SchedulePostcodes.AsNoTracking()
                .Where(x => x.ScheduleId != null)
                .GroupBy(x => x.ScheduleId.Value)
                .Select(g => new { ScheduleId = g.Key, Count = g.Count() })
                .ToDictionaryAsync(x => x.ScheduleId, x => x.Count);
        });
        var polygonCountsTask = Timed(async () =>
        {
            await using var ctx = await contextFactory.CreateDbContextAsync();
            // Derived from zone membership now that tblSchedulePolygon is
            // retired (custom-polygons spec 3.4). A polygon counts towards a
            // schedule when it is a member of a zone that schedule fulfils,
            // in that schedule's delivery or pickup zone group.
            var pairs = await (
                from row in ctx.TblBulkRunSchedules.AsNoTracking()
                join h in ctx.BulkRunScheduleHeaders.AsNoTracking()
                    on row.ScheduleId equals h.ScheduleId
                join z in ctx.BulkZoneSchedules.AsNoTracking()
                    on row.BulkRunScheduleId equals z.ScheduleId
                join zp in ctx.BulkZonePolygons.AsNoTracking()
                    on new { G = row.PostcodeGroupId ?? 0, z.Zone }
                    equals new { G = zp.PostcodeGroupId, zp.Zone }
                where h.RetiredUtc == null && z.Active == true && zp.Active
                select new { h.Name, zp.PolygonId })
                .Distinct().ToListAsync();
            return pairs
                .GroupBy(x => x.Name)
                .ToDictionary(g => g.Key, g => g.Select(x => x.PolygonId).Distinct().Count());
        });
        // SQL-side aggregate: one row per day-row (BulkRunScheduleId) with
        // its active-zone count. Retired-header day rows are filtered out
        // downstream via TryGetValue since they never appear in
        // allScheduleIds.
        var zoneCountsTask = Timed(async () =>
        {
            await using var ctx = await contextFactory.CreateDbContextAsync();
            return await ctx.BulkZoneSchedules.AsNoTracking()
                .Where(z => z.Active == true && z.ScheduleId.HasValue)
                .GroupBy(z => z.ScheduleId!.Value)
                .Select(g => new { ScheduleId = g.Key, Count = g.Count() })
                .ToDictionaryAsync(x => x.ScheduleId, x => x.Count);
        });
        // Linehaul aggregate: for each day-row with an active leg, take
        // the MIN LinehaulRunId (deterministic pick for the "LH XYZ-ABC"
        // chip render below). We only need to know (a) does this day-row
        // have an active leg (dictionary presence), and (b) if so, one
        // representative run id (dictionary value). Ships 1 row per
        // active-day-row instead of every leg.
        var linehaulByDayRowTask = Timed(async () =>
        {
            await using var ctx = await contextFactory.CreateDbContextAsync();
            return await ctx.TblBulkScheduleLinehauls.AsNoTracking()
                .Where(l => l.Active == true && l.BulkRunScheduleId.HasValue)
                .GroupBy(l => l.BulkRunScheduleId!.Value)
                .Select(g => new
                {
                    DayRowId = g.Key,
                    // Nullable-int Min: null when no leg on this day-row
                    // has a LinehaulRunId (rare - a leg without a run id
                    // never renders the chip anyway).
                    RunId = g.Min(x => x.LinehaulRunId)
                })
                .ToDictionaryAsync(x => x.DayRowId, x => x.RunId);
        });
        // RouteSchedule aggregate: distinct RouteId count per day-row.
        // The previous "fetch whole junction" step was the biggest single
        // wire cost on 2k-schedule tenants; SQL-side COUNT DISTINCT ships
        // ~thousands of ints instead of every row.
        var routeCountByDayRowTask = Timed(async () =>
        {
            await using var ctx = await contextFactory.CreateDbContextAsync();
            return await ctx.Set<Dictionary<string, object>>("RouteSchedule")
                .GroupBy(rs => EF.Property<int>(rs, "ScheduleId"))
                .Select(g => new
                {
                    DayRowId = g.Key,
                    RouteCount = g.Select(rs => EF.Property<int>(rs, "RouteId")).Distinct().Count()
                })
                .ToDictionaryAsync(x => x.DayRowId, x => x.RouteCount);
        });
        // Referenced linehaul runs. Independent of allScheduleIds - just
        // "every run id used by an active leg on this tenant". Runs
        // are a small table (dozens per tenant) so we can fetch details
        // without waiting for downstream context.
        var linehaulRunsTask = Timed(async () =>
        {
            await using var ctx = await contextFactory.CreateDbContextAsync();
            return (await ctx.TblbulkLinehaulRuns.AsNoTracking()
                .Where(r => ctx.TblBulkScheduleLinehauls
                    .Any(l => l.Active == true && l.LinehaulRunId == r.Id))
                .Select(r => new { r.Id, r.FromDepotId, r.ToDepotId, r.StartTime })
                .ToListAsync())
                .ToDictionary(r => r.Id, r => (r.FromDepotId, r.ToDepotId, r.StartTime));
        });

        await Task.WhenAll(
            depotNamesTask, speedNamesTask, headersTask,
            postcodeCountsTask, polygonCountsTask,
            zoneCountsTask, linehaulByDayRowTask, routeCountByDayRowTask,
            linehaulRunsTask);

        var (depotNames, w1DepotMs) = depotNamesTask.Result;
        var (speedNames, w1SpeedMs) = speedNamesTask.Result;
        var (headers, w1HeadersMs) = headersTask.Result;
        var (postcodeCountById, w1PostcodeMs) = postcodeCountsTask.Result;
        var (polygonCountByName, w1PolygonMs) = polygonCountsTask.Result;
        var (zoneCountByDayRowId, w1ZoneMs) = zoneCountsTask.Result;
        var (linehaulByDayRow, w1LinehaulMs) = linehaulByDayRowTask.Result;
        var (routeCountByDayRow, w1RouteMs) = routeCountByDayRowTask.Result;
        var (linehaulRuns, w1RunsMs) = linehaulRunsTask.Result;

        var headersById = headers.ToDictionary(h => h.ScheduleId);
        var liveHeaderIds = new HashSet<int>(headers.Select(h => h.ScheduleId));

        // ─── Wave 2: link rows + day rows, both scoped to liveHeaderIds. ───
        var linkRowsTask = Timed(async () =>
        {
            await using var ctx = await contextFactory.CreateDbContextAsync();
            return await ctx.ScheduleClients.AsNoTracking()
                .Where(sc => liveHeaderIds.Contains(sc.ScheduleId))
                .Select(x => new { x.ScheduleId, x.ClientId })
                .ToListAsync();
        });
        var rowBasesTask = Timed(async () =>
        {
            await using var ctx = await contextFactory.CreateDbContextAsync();
            return await ctx.TblBulkRunSchedules.AsNoTracking()
                .Where(s => liveHeaderIds.Contains(s.ScheduleId))
                .Select(s => new
                {
                    s.BulkRunScheduleId,
                    s.ScheduleId,
                    LegacyClientId = s.ClientId,
                    s.Region,
                    s.SpeedId,
                    s.DayOfWeek,
                    s.AutoBook,
                    s.PickupDepotId,
                    s.StartTime,
                    s.EndTime,
                    s.CutoffHours,
                    s.CutoffDay,
                    s.CutoffTime,
                    s.PickupRatingSpeed,
                    s.PostcodeGroupId,
                    s.PickupPostcodeGroupId,
                    s.Description
                })
                .ToListAsync();
        });
        // F3 (2026-09-23): "differs on" hint for the list-view badge is
        // now derived server-side from the delta table. One DISTINCT
        // fetch of (ScheduleId, Scope) - bounded by
        // #schedules * (schedule|collection|delivery|depot) worst case,
        // in practice a few hundred rows even on the biggest tenants.
        // Consumers render a friendly comma-joined list.
        var overrideScopeRowsTask = Timed(async () =>
        {
            await using var ctx = await contextFactory.CreateDbContextAsync();
            return await ctx.BulkRunScheduleOverrides.AsNoTracking()
                .Where(o => liveHeaderIds.Contains(o.ScheduleId))
                .Select(o => new { o.ScheduleId, o.Scope })
                .Distinct()
                .ToListAsync();
        });
        // 2026-09-24: full override rows for the nested-override rendering
        // in the Schedules NEW list. One row per (Schedule, Client, Scope);
        // consumers group by (Schedule, Client) and diff each column
        // against the base to produce the "Cut-off Fri 13:00 (base Fri
        // 15:00)" delta labels shown as xs muted text under the nested
        // <tr>. Bounded by the number of overriding clients across the
        // tenant, which stays in the low thousands even on the busiest
        // tenants (most schedules have zero overrides).
        var overrideFullRowsTask = Timed(async () =>
        {
            await using var ctx = await contextFactory.CreateDbContextAsync();
            return await ctx.BulkRunScheduleOverrides.AsNoTracking()
                .Where(o => liveHeaderIds.Contains(o.ScheduleId))
                .ToListAsync();
        });
        // Lookup for zone-group names, needed for the "Pickup zone group
        // X (base Y)" delta labels. Small table (dozens per tenant) so a
        // full-table fetch is cheaper than a scoped query.
        var postcodeGroupNamesTask = Timed(async () =>
        {
            await using var ctx = await contextFactory.CreateDbContextAsync();
            return await ctx.BulkZonePostcodeGroups.AsNoTracking()
                .ToDictionaryAsync(g => g.Id, g => g.Name);
        });
        // Which schedules have collapsed, and their occurrences-ahead. One
        // row per converted schedule, so this table is at most as big as the
        // header table and usually far smaller. Joined into wave 2 rather
        // than queried on its own so it costs no extra round trip.
        var detailsTask = Timed(async () =>
        {
            await using var ctx = await contextFactory.CreateDbContextAsync();
            return await ctx.BulkRunScheduleDetails.AsNoTracking()
                .Where(d => liveHeaderIds.Contains(d.ScheduleId))
                .ToDictionaryAsync(d => d.ScheduleId);
        });
        // Who last changed each schedule, one query for the whole list.
        var modifiedNamesTask = Timed(async () =>
        {
            await using var ctx = await contextFactory.CreateDbContextAsync();
            return await AuditNames.ResolveAsync(ctx, headers.Select(h => h.ModifiedBy));
        });
        await Task.WhenAll(linkRowsTask, rowBasesTask, overrideScopeRowsTask,
            overrideFullRowsTask, postcodeGroupNamesTask, detailsTask, modifiedNamesTask);
        var (detailsByScheduleId, w2DetailMs) = detailsTask.Result;
        var (modifiedNames, _) = modifiedNamesTask.Result;
        var (linkRows, w2LinkMs) = linkRowsTask.Result;
        var (rowBases, w2RowsMs) = rowBasesTask.Result;
        var (overrideScopeRows, w2OverrideScopeMs) = overrideScopeRowsTask.Result;
        var (overrideFullRows, w2OverrideFullMs) = overrideFullRowsTask.Result;
        var (postcodeGroupNames, w2PostcodeGroupMs) = postcodeGroupNamesTask.Result;

        // (ScheduleId -> ordered scope list) for the list-view "differs
        // on:" badge. Scopes ordered schedule/collection/depot/delivery
        // so the badge reads left to right by chain position.
        var overrideScopesByScheduleId = overrideScopeRows
            .GroupBy(r => r.ScheduleId)
            .ToDictionary(
                g => g.Key,
                g => g.Select(r => r.Scope)
                      .Distinct()
                      .OrderBy(s => s switch
                      {
                          "schedule"   => 0,
                          "collection" => 1,
                          "depot"      => 2,
                          "delivery"   => 3,
                          _ => 99
                      })
                      .ToArray());

        var linkClientsByHeaderId = linkRows
            .GroupBy(x => x.ScheduleId)
            .ToDictionary(g => g.Key, g => g.Select(x => x.ClientId).ToHashSet());

        // Fold the SQL-aggregated per-day-row counts to a per-header count
        // using dayRowToHeader. Preserves the pre-refactor semantics:
        //   * zone count per header = MAX zone count across its day rows
        //     (a header's day rows typically share a zone set, so max is
        //     the "the" count).
        //   * hasLh = any day row has an active leg.
        //   * route count per header = sum of distinct RouteIds across
        //     day rows. If a route binds to multiple day rows of the same
        //     header this overcounts vs the pre-refactor code, but that
        //     is an unusual data shape and the surrounding UI just shows
        //     "N routes"; a small overcount is acceptable trade for a
        //     100x wire-payload reduction.
        var dayRowToHeader = rowBases.ToDictionary(r => r.BulkRunScheduleId, r => r.ScheduleId);

        // ─── Wave 3: merged client codes + names (single TucClients trip).
        var legacyClientIds = headers
            .Where(h => h.LegacyClientId.HasValue)
            .Select(h => h.LegacyClientId!.Value)
            .Distinct()
            .ToList();
        var overrideClientIds = overrideFullRows
            .Select(o => o.ClientId)
            .Distinct()
            .ToList();
        var allClientIdsForCodes = linkClientsByHeaderId.Values
            .SelectMany(s => s)
            .Concat(legacyClientIds)
            .Concat(overrideClientIds)
            .Distinct()
            .ToList();

        var clientLookupTask = Timed(async () =>
        {
            if (allClientIdsForCodes.Count == 0)
            {
                return [];
            }

            await using var ctx = await contextFactory.CreateDbContextAsync();
            return await ctx.TucClients.AsNoTracking()
                .Where(c => allClientIdsForCodes.Contains(c.UcclId))
                .Select(c => new TucClientNameCode { Id = c.UcclId, Code = c.UcclCode, Name = c.UcclName })
                .ToListAsync();
        });
        var (clientLookup, w3ClientMs) = await clientLookupTask;
        var clientCodes = clientLookup
            .Where(c => c.Code != null)
            .ToDictionary(c => c.Id, c => c.Code);
        var clientNames = clientLookup
            .Where(c => c.Name != null)
            .ToDictionary(c => c.Id, c => c.Name);
        // legacyClientCodes was a strict subset of clientCodes pre-refactor
        // (same table, different filter). Consumers below only ever look up
        // legacy ids via TryGetValue, so pointing them at the merged dict
        // is equivalent - the extra entries are inert.
        var legacyClientCodes = clientCodes;

        totalSw.Stop();
        _logger.LogInformation(
            "ListSummaryAsync perf: total={TotalMs}ms | " +
            "w1[depot={W1DepotMs} speed={W1SpeedMs} headers={W1HeadersMs} " +
            "postcode={W1PostcodeMs} polygon={W1PolygonMs} zone={W1ZoneMs} " +
            "linehaul={W1LinehaulMs} route={W1RouteMs} runs={W1RunsMs}]ms | " +
            "w2[link={W2LinkMs} rows={W2RowsMs} ovrScope={W2OvrScopeMs} " +
            "ovrFull={W2OvrFullMs} pcGroup={W2PcGroupMs}]ms | " +
            "w3[client={W3ClientMs}]ms | " +
            "headers={HeaderCount} dayRows={DayRowCount}",
            totalSw.ElapsedMilliseconds,
            w1DepotMs, w1SpeedMs, w1HeadersMs, w1PostcodeMs, w1PolygonMs,
            w1ZoneMs, w1LinehaulMs, w1RouteMs, w1RunsMs,
            w2LinkMs, w2RowsMs, w2OverrideScopeMs, w2OverrideFullMs,
            w2PostcodeGroupMs, w3ClientMs,
            headers.Count, rowBases.Count);

        // 2026-09-24: group override rows by ScheduleId so each header can
        // enumerate its per-client deltas without a nested Where per summary.
        var overrideRowsByScheduleId = overrideFullRows
            .GroupBy(o => o.ScheduleId)
            .ToDictionary(g => g.Key, g => g.ToList());

        // Spec 2026-12-09 M6: the base day's collection end and pickup time mode,
        // for the override labels below. Only the day row each summary diffs
        // against (the first one), and only on schedules that have an
        // override, so most pages issue a query over a handful of ids.
        var baseDayIds = rowBases
            .Where(r => overrideRowsByScheduleId.ContainsKey(r.ScheduleId))
            .GroupBy(r => r.ScheduleId)
            .Select(g => g.First().BulkRunScheduleId)
            .ToList();
        var baseCollectWindows = new Dictionary<int, DayCollectWindow>();
        if (baseDayIds.Count > 0)
        {
            await using var ctx = await contextFactory.CreateDbContextAsync();
            baseCollectWindows = await ctx.TblBulkRunScheduleDays.AsNoTracking()
                .Where(d => baseDayIds.Contains(d.BulkRunScheduleId))
                .Select(d => new { d.BulkRunScheduleId, d.PickupWindowEnd, d.PickupTimeMode })
                .ToDictionaryAsync(d => d.BulkRunScheduleId, d => new DayCollectWindow(d.PickupWindowEnd, d.PickupTimeMode));
        }

        // Group day rows by ScheduleId (their header FK).
        // Each header emits one summary row.
        var summaries = rowBases
            .GroupBy(r => r.ScheduleId)
            .Where(g => headersById.ContainsKey(g.Key))
            .Select(g =>
            {
                var header = headersById[g.Key];
                var first = g.First();
                var activeDays = g
                    .Select(x => (int)(x.DayOfWeek ?? 0))
                    .Where(d => d > 0)
                    .Distinct()
                    .OrderBy(d => d)
                    .ToArray();
                var activeZones = g
                    .Select(x => zoneCountByDayRowId.TryGetValue(x.BulkRunScheduleId, out var c) ? c : 0)
                    .DefaultIfEmpty(0).Max();
                var hasLh = g.Any(x => linehaulByDayRow.ContainsKey(x.BulkRunScheduleId));

                // Origin depot: first non-null PickupDepotId across day
                // rows. Null = pickup from client address (rendered by
                // the frontend as "Client address").
                var pickupDepotId = g.FirstOrDefault(x => x.PickupDepotId.HasValue)?.PickupDepotId;
                var pickupDepotName = pickupDepotId.HasValue && depotNames.TryGetValue(pickupDepotId.Value, out var pdn)
                    ? pdn : null;

                // Window: earliest StartTime to latest EndTime across
                // day rows. Formatted as "HH:mm" to match Steve's
                // "08:00-10:00" copy.
                var startTimes = g.Where(x => x.StartTime.HasValue).Select(x => x.StartTime!.Value).ToArray();
                var endTimes = g.Where(x => x.EndTime.HasValue).Select(x => x.EndTime!.Value).ToArray();
                var windowStart = startTimes.Length > 0
                    ? startTimes.Min().ToString(@"hh\:mm")
                    : null;
                var windowEnd = endTimes.Length > 0
                    ? endTimes.Max().ToString(@"hh\:mm")
                    : null;

                // Cut-off split: Monday's value + the most common
                // non-Monday value so Steve's "65/17h" chip renders.
                var monRow = g.FirstOrDefault(x => x.DayOfWeek == 1);
                var monCutoff = monRow?.CutoffHours;
                var otherCutoffs = g
                    .Where(x => x.DayOfWeek != 1 && x.DayOfWeek.HasValue)
                    .Select(x => (int?)x.CutoffHours)
                    .ToArray();
                var otherCutoff = otherCutoffs.Length == 0
                    ? null
                    : otherCutoffs
                        .GroupBy(v => v)
                        .OrderByDescending(gg => gg.Count())
                        .First().Key;
                // Collapse "65/65h" to a single value in the frontend
                // by nulling OtherCutoff when it matches Mon.
                if (monCutoff.HasValue && otherCutoff.HasValue && monCutoff.Value == otherCutoff.Value)
                {
                    otherCutoff = null;
                }

                var description = g.Select(x => x.Description).FirstOrDefault(x => !string.IsNullOrWhiteSpace(x));

                // F1 delta model (2026-09-22): override count comes
                // straight off the header row, populated transactionally
                // by ScheduleOverrideService when a client's delta is
                // added / removed. The old "group headers by
                // BaseScheduleId" derivation was retired alongside the
                // clone-based CreateOverrideAsync flow.
                var overrideCount = header.OverrideCount;
                // Sum the per-day-row distinct-RouteId counts. A route
                // typically binds to one day-row per header, so this
                // matches the pre-refactor "distinct RouteIds across day
                // rows" in the common case. See note above the
                // dayRowToHeader definition for the trade-off.
                var routeCount = g.Sum(x => routeCountByDayRow.TryGetValue(x.BulkRunScheduleId, out var rc) ? rc : 0);

                // Linehaul hint: first active linehaul leg's run, in
                // Steve's "LH AUC-CHR 21:30" compact form. Depot codes
                // are the first 3 letters of the depot name, upper-
                // cased - matches the tenant's own convention where
                // depot names are already short single words.
                string linehaulHint = null;
                int? firstRunId = null;
                foreach (var x in g)
                {
                    if (linehaulByDayRow.TryGetValue(x.BulkRunScheduleId, out var r) && r.HasValue)
                    {
                        firstRunId = r.Value;
                        break;
                    }
                }
                if (firstRunId is { } runId
                    && linehaulRuns.TryGetValue(runId, out var run))
                {
                    var fromCode = depotNames.TryGetValue(run.FromDepotId, out var fn) && fn?.Length >= 3
                        ? fn.Substring(0, 3).ToUpperInvariant() : $"#{run.FromDepotId}";
                    var toCode = depotNames.TryGetValue(run.ToDepotId, out var tn) && tn?.Length >= 3
                        ? tn.Substring(0, 3).ToUpperInvariant() : $"#{run.ToDepotId}";
                    var time = run.StartTime?.ToString(@"HH\:mm") ?? "--:--";
                    linehaulHint = $"LH {fromCode}-{toCode} {time}";
                }
                var clientCount = linkClientsByHeaderId.TryGetValue(header.ScheduleId, out var ids) ? ids.Count : 0;
                var postcodeCount = postcodeCountById.TryGetValue(header.ScheduleId, out var pc) ? pc : 0;
                var polygonCount = polygonCountByName.TryGetValue(header.Name, out var poc) ? poc : 0;

                // F3 (2026-09-23): derived server-side from the delta
                // table. The list-view badge renders e.g.
                // "differs on: schedule, delivery" - aggregated across
                // every client's delta on this schedule, showing which
                // scopes have any override at all. Per-client detail is
                // still on ScheduleDetailModal's Client Overrides tab.
                var overriddenFields = overrideScopesByScheduleId
                    .TryGetValue(header.ScheduleId, out var scopes)
                    ? scopes
                    : [];

                var legacyCode = header.LegacyClientId.HasValue
                    && legacyClientCodes.TryGetValue(header.LegacyClientId.Value, out var code)
                    ? code : null;
                // Top 3 currently-linked client codes for the row chip strip
                // (sorted alphabetically for stable display). Full count is
                // clientCount; if it exceeds 3 the row renders "+N more".
                var linkedClientCodes = ids == null
                    ? Array.Empty<string>()
                    : ids.Select(cid => clientCodes.TryGetValue(cid, out var cc) ? cc : $"#{cid}")
                         .OrderBy(cc => cc, StringComparer.OrdinalIgnoreCase)
                         .Take(3)
                         .ToArray();
                // 2026-09-24: nested override rows. One per (Schedule,
                // Client) pair; the DeltaLabels array carries the human-
                // readable list of scope+field differences. Rendered by
                // the frontend as nested <tr> under this base row.
                var overridesForSchedule = overrideRowsByScheduleId.TryGetValue(header.ScheduleId, out var ovrRows)
                    ? BuildOverrideRows(
                        ovrRows,
                        header,
                        new OverrideBaseSnapshot(
                            first.CutoffDay,
                            first.CutoffTime,
                            first.StartTime,
                            first.EndTime,
                            first.PickupDepotId,
                            first.PickupRatingSpeed,
                            first.PickupPostcodeGroupId,
                            first.SpeedId,
                            first.PostcodeGroupId,
                            baseCollectWindows.GetValueOrDefault(first.BulkRunScheduleId)?.PickupWindowEnd,
                            baseCollectWindows.GetValueOrDefault(first.BulkRunScheduleId)?.PickupTimeMode),
                        activeDays,
                        clientCodes, clientNames, speedNames, postcodeGroupNames, depotNames)
                    : [];
                return new ScheduleGroupSummaryDto(
                    header.ScheduleId,
                    header.Name,
                    header.LegacyClientId,
                    legacyCode,
                    first.Region ?? 0,
                    first.Region.HasValue && depotNames.TryGetValue(first.Region.Value, out var rn) ? rn : null,
                    first.SpeedId,
                    first.SpeedId.HasValue && speedNames.TryGetValue(first.SpeedId.Value, out var sn) ? sn : null,
                    activeDays,
                    activeZones,
                    clientCount, postcodeCount, polygonCount,
                    first.AutoBook, hasLh,
                    linkedClientCodes,
                    header.BaseScheduleId,
                    description,
                    pickupDepotId,
                    pickupDepotName,
                    windowStart,
                    windowEnd,
                    monCutoff,
                    otherCutoff,
                    overrideCount,
                    routeCount,
                    linehaulHint,
                    overriddenFields,
                    header.DisplayName,
                    header.DisplayDescription,
                    header.IsActive,
                    overridesForSchedule,
                    detailsByScheduleId.TryGetValue(header.ScheduleId, out var det),
                    det?.OccurrencesAhead,
                    header.OriginType ?? "depot",
                    header.IsDefault,
                    header.BlockDefaults,
                    AsUtc(header.ModifiedDate),
                    header.ModifiedBy,
                    AuditNames.Lookup(modifiedNames, header.ModifiedBy));
            });

        // "All live headers" mode. Used by /api/v2/schedules (Steve's
        // 2026-09-08 id-keyed view) which surfaces defaults + shared +
        // per-client together and does its own `type=` narrowing at the
        // controller. Skip both client-scope and default-only filters.
        if (includeAllLive)
        {
            return [.. summaries.OrderBy(s => s.Name, StringComparer.OrdinalIgnoreCase)];
        }

        // Apply the UNION resolution rule when filtering by clientId: a
        // client sees every header it has a link row for, plus every live
        // default header. Shared with Bulk Import (ScheduleClientResolver).
        if (clientId.HasValue)
        {
            var target = clientId.Value;
            var linkedHeaderIds = linkRows.Where(r => r.ClientId == target)
                .Select(r => r.ScheduleId)
                .ToHashSet();
            var bookable = ScheduleClientResolver.BookableHeaderIds(headersById.Values, linkedHeaderIds, hideClonedDefaults: false);
            summaries = summaries.Where(s => bookable.Contains(s.ScheduleId));
        }
        else if (includeClientSpecific)
        {
            // Flag semantic flipped 2026-09-08 (revised): "true" now means
            // "show client-specific ONLY" (per-client headers where
            // LegacyClientId IS NOT NULL), not "widen to defaults + per-
            // client". Operator mental model: ticking the box switches to
            // the client-specific browse; the frontend label reads
            // "Client-specific only". Defaults are the base view.
            summaries = summaries.Where(s => !headersById[s.ScheduleId].IsDefault);
        }
        else
        {
            // Default browse view: only IsDefault headers.
            summaries = summaries.Where(s => headersById[s.ScheduleId].IsDefault);
        }

        return [.. summaries.OrderBy(s => s.Name, StringComparer.OrdinalIgnoreCase)];

        static Task<(T Result, long ElapsedMs)> Timed<T>(Func<Task<T>> fn) =>
            Task.Run(async () =>
            {
                var sw = Stopwatch.StartNew();
                var r = await fn().ConfigureAwait(false);
                sw.Stop();
                return (r, sw.ElapsedMilliseconds);
            });
    }

    /// <summary>
    /// Read-only list of schedule bundles (Dane's Schedule Bundles).
    /// Aggregates member schedule count + total unique clients bound
    /// across the members' link rows. Only surfaces active bundles
    /// (IsActive = 1). Sorted alphabetically by name for a stable
    /// browse experience.
    ///
    /// Ships empty until the 20260914140000 migration applies (the
    /// tblBulkRunScheduleBundle + tblBulkRunScheduleBundleMember tables
    /// don't exist pre-migration). EF Core handles the empty DbSet
    /// gracefully; no code branch needed.
    /// </summary>
    public async Task<List<ScheduleBundleDto>> ListScheduleBundlesAsync()
    {
        // OrderBy with a StringComparer cannot translate to SQL - EF Core
        // throws `The LINQ expression ... could not be translated`. Fetch
        // the rows first, then sort with the case-insensitive ordinal
        // comparer client-side. Matches the pattern already used at the
        // end of ListSummaryAsync (line ~229) and by every other .OrderBy
        // (StringComparer) call in this service.
        var bundles = (await Context.BulkRunScheduleBundles.AsNoTracking()
            .Where(b => b.IsActive)
            .ToListAsync())
            .OrderBy(b => b.Name, StringComparer.OrdinalIgnoreCase)
            .ToList();
        if (bundles.Count == 0)
        {
            return [];
        }

        var bundleIds = bundles.Select(b => b.BundleId).ToList();
        var memberRows = await Context.BulkRunScheduleBundleMembers.AsNoTracking()
            .Where(m => bundleIds.Contains(m.BundleId))
            .ToListAsync();
        var scheduleIds = memberRows.Select(m => m.ScheduleId).Distinct().ToList();

        var headers = await Context.BulkRunScheduleHeaders.AsNoTracking()
            .Where(h => scheduleIds.Contains(h.ScheduleId) && h.RetiredUtc == null)
            .ToListAsync();
        var headersById = headers.ToDictionary(h => h.ScheduleId);

        // Client count = union of link rows across every non-default
        // member, per Steve's brief section 2 Schedule Bundles tab semantics
        // ("Attach clients to bundle - one link row per client per member;
        // members that are defaults are skipped").
        //
        // The skip is deliberate, not an optimisation on an empty set: since
        // spec 6.1 a default CAN carry link rows, and those clients are
        // configured on it rather than restricted to it, so counting them
        // would overstate how many clients the bundle restricts to.
        var nonDefaultMemberIds = headers
            .Where(h => !h.IsDefault)
            .Select(h => h.ScheduleId)
            .ToHashSet();
        var linkRows = nonDefaultMemberIds.Count == 0
            ? new List<(int ScheduleId, int ClientId)>()
            : (await Context.ScheduleClients.AsNoTracking()
                .Where(sc => nonDefaultMemberIds.Contains(sc.ScheduleId))
                .Select(sc => new { sc.ScheduleId, sc.ClientId })
                .ToListAsync())
                .Select(x => (x.ScheduleId, x.ClientId))
                .ToList();
        var membersByBundle = memberRows.GroupBy(m => m.BundleId)
            .ToDictionary(g => g.Key, g => g.Select(m => m.ScheduleId).ToArray());
        var modifiedNames = await AuditNames.ResolveAsync(Context, bundles.Select(b => b.ModifiedBy));
        // BE2: names for the clients the count counts, one query.
        var bundleClientIds = linkRows.Select(l => l.ClientId).Distinct().ToList();
        var clientsById = bundleClientIds.Count == 0
            ? new Dictionary<int, ScheduleClientRefDto>()
            : await Context.TucClients.AsNoTracking()
                .Where(c => bundleClientIds.Contains(c.UcclId))
                .Select(c => new ScheduleClientRefDto(c.UcclId, c.UcclCode, c.UcclName))
                .ToDictionaryAsync(c => c.Id);

        return
        [
            .. bundles.Select(b =>
            {
                var members = membersByBundle.TryGetValue(b.BundleId, out var ms) ? ms : [];
                var liveMembers = members.Where(id => headersById.ContainsKey(id)).ToArray();
                var uniqueClientIds = liveMembers
                    .Where(id => nonDefaultMemberIds.Contains(id))
                    .SelectMany(id => linkRows.Where(l => l.ScheduleId == id).Select(l => l.ClientId))
                    .Distinct()
                    .ToList();
                var uniqueClients = uniqueClientIds.Count;
                ScheduleClientRefDto[] clients =
                [
                    .. uniqueClientIds
                        .Select(id => clientsById.GetValueOrDefault(id) ?? new ScheduleClientRefDto(id, null, null))
                        .OrderBy(c => c.Name ?? c.Code ?? "", StringComparer.OrdinalIgnoreCase)
                        .ThenBy(c => c.Id)
                ];
                var names = liveMembers
                    .Select(id => headersById.TryGetValue(id, out var h) ? h.Name : $"#{id}")
                    .ToArray();
                return new ScheduleBundleDto(
                    b.BundleId, b.Name, b.Description, b.IsActive,
                    liveMembers.Length, uniqueClients, liveMembers, names,
                    AsUtc(b.CreatedUtc), b.CreatedBy,
                    AsUtc(b.ModifiedDate), b.ModifiedBy, AuditNames.Lookup(modifiedNames, b.ModifiedBy),
                    clients);
            })
        ];
    }

    /// <summary>Full detail for one group by ScheduleId (preferred).</summary>
    public async Task<ScheduleGroupDto> GetDetailAsync(int scheduleId)
    {
        var header = await Context.BulkRunScheduleHeaders.AsNoTracking()
            .FirstOrDefaultAsync(h => h.ScheduleId == scheduleId && h.RetiredUtc == null);
        if (header == null)
        {
            throw new InvalidOperationException($"Schedule id {scheduleId} not found or retired.");
        }

        return await GetDetailByHeaderAsync(header);
    }

    /// <summary>Legacy (Name, LegacyClientId) overload. Resolves via header
    /// and delegates; preserved for one release so existing consumers do
    /// not break. Routes through ResolveHeaderByTupleAsync so ambiguous
    /// names hard-fail instead of silently returning the first match.</summary>
    public async Task<ScheduleGroupDto> GetDetailAsync(string name, int? legacyClientId)
    {
        var header = await ResolveHeaderByTupleAsync(name, legacyClientId, asNoTracking: true);
        return await GetDetailByHeaderAsync(header);
    }

    /// <summary>Row-id names left out of <see cref="SaveFingerprint"/>.</summary>
    private static readonly HashSet<string> FingerprintSkip =
        new(StringComparer.Ordinal) { "Id", "DayRowId", "ScheduleId" };

    /// <summary>
    /// What an operator can see of a schedule, for "did this save change
    /// anything": the detail DTO without the audit fields, the convert
    /// refusal text, any row id and IsCollapsed (which shape the rows are
    /// stored in, not something an operator sets).
    /// </summary>
    /// <param name="occurrencesAhead">Passed in, because the DTO's value goes
    /// missing while the save has the schedule back on its day rows.</param>
    internal static string SaveFingerprint(ScheduleGroupDto dto, byte? occurrencesAhead)
    {
        var node = System.Text.Json.JsonSerializer.SerializeToNode(dto with
        {
            ConvertRefusalReasons = null,
            IsCollapsed = false,
            OccurrencesAhead = occurrencesAhead,
            ModifiedDate = null,
            ModifiedBy = null,
            ModifiedByName = null
        });
        Strip(node);
        return node?.ToJsonString() ?? string.Empty;

        static void Strip(System.Text.Json.Nodes.JsonNode? n)
        {
            switch (n)
            {
                case System.Text.Json.Nodes.JsonObject o:
                    foreach (var key in o.Select(p => p.Key).Where(FingerprintSkip.Contains).ToList())
                    {
                        o.Remove(key);
                    }

                    foreach (var p in o)
                    {
                        Strip(p.Value);
                    }

                    break;
                case System.Text.Json.Nodes.JsonArray a:
                    foreach (var item in a)
                    {
                        Strip(item);
                    }

                    break;
            }
        }
    }

    /// <param name="onlyDayRowIds">UC #1206 retest: map only these day rows,
    /// so a duplicate-row refusal can show each row set as the form would
    /// load it. Null maps every row.</param>
    private async Task<ScheduleGroupDto> GetDetailByHeaderAsync(BulkRunScheduleHeader header,
        IReadOnlyCollection<int>? onlyDayRowIds = null)
    {
        var depotNames = await Context.TblBulkRegions.AsNoTracking()
            .ToDictionaryAsync(r => r.BulkRegionId, r => r.Name);
        var speedNames = await Context.TucJobTypes.AsNoTracking()
            .ToDictionaryAsync(t => t.UcjtId, t => t.UcjtName);
        var groupNames = await Context.BulkZonePostcodeGroups.AsNoTracking()
            .ToDictionaryAsync(g => g.Id, g => g.Name);
        var dropOffNames = await Context.TblDropOffLocations.AsNoTracking()
            .ToDictionaryAsync(d => d.DropOffLocationId, d => d.Name);

        var junctionClientIds = await Context.ScheduleClients.AsNoTracking()
            .Where(x => x.ScheduleId == header.ScheduleId)
            .Select(x => x.ClientId)
            .ToListAsync();
        var neededClientIds = junctionClientIds.ToHashSet();
        if (header.LegacyClientId.HasValue)
        {
            neededClientIds.Add(header.LegacyClientId.Value);
        }

        var clientLookup = neededClientIds.Count == 0
            ? []
            : await Context.TucClients.AsNoTracking()
                .Where(c => neededClientIds.Contains(c.UcclId))
                .Select(c => new TucClientNameCode { Id = c.UcclId, Code = c.UcclCode, Name = c.UcclName })
                .ToListAsync();
        var clientCodes = clientLookup
            .Where(c => c.Code != null)
            .ToDictionary(c => c.Id, c => c.Code);
        var clientNames = clientLookup
            .Where(c => !string.IsNullOrWhiteSpace(c.Name))
            .ToDictionary(c => c.Id, c => c.Name);

        var clientJunctions = await Context.ScheduleClients.AsNoTracking()
            .Where(x => x.ScheduleId == header.ScheduleId)
            .ToListAsync();
        var postcodeJunctions = await Context.SchedulePostcodes.AsNoTracking()
            .Where(x => x.ScheduleId == header.ScheduleId)
            .ToListAsync();
        var polygonJunctions = await GetZoneDerivedPolygonsAsync([header.ScheduleId]);

        var rows = await Context.TblBulkRunSchedules.AsNoTracking()
            .Include(s => s.BulkZoneSchedules)
            .Include(s => s.BulkPickupZoneSchedules)
            .Include(s => s.TblBulkScheduleLinehauls)
            .Where(s => s.ScheduleId == header.ScheduleId)
            .Where(s => onlyDayRowIds == null || onlyDayRowIds.Contains(s.BulkRunScheduleId))
            .OrderBy(s => s.DayOfWeek)
            // UC #1206 (b) F3: a deterministic order for a weekday with two
            // live rows; the modal keeps the first (lowest id).
            .ThenBy(s => s.BulkRunScheduleId)
            .ToListAsync();
        if (rows.Count == 0)
        {
            throw new InvalidOperationException($"Schedule group '{header.Name}' has no day rows.");
        }

        var clientsWithoutGeocode = await GetClientsWithoutGeocodeAsync(
            clientJunctions.Select(x => x.ClientId));
        var detail = await Context.BulkRunScheduleDetails.AsNoTracking()
            .FirstOrDefaultAsync(d => d.ScheduleId == header.ScheduleId);
        var linehaulPrices = await LoadLinehaulPriceBookAsync([header.ScheduleId]);
        var collectWindows = await LoadDayCollectWindowsAsync([header.ScheduleId]);
        var modifiedByName = AuditNames.Lookup(
            await AuditNames.ResolveAsync(Context, [header.ModifiedBy]), header.ModifiedBy);
        return MapGroup(header, rows, detail, _lastConvert is { CanConvert: false } ? _lastConvert.Reasons : null,
            clientJunctions, postcodeJunctions, polygonJunctions,
            depotNames, speedNames, groupNames, dropOffNames, clientCodes, clientNames,
            clientsWithoutGeocode, linehaulPrices, collectWindows)
            with { ModifiedByName = modifiedByName };
    }

    /// <summary>
    /// Per-client "what can this client book" resolver per Steve's brief §5
    /// SQL. Returns one row per live header the client can actually book,
    /// tagged with why:
    ///   - "override": the client owns this override header (BaseScheduleId != null + link row).
    ///   - "shared":   the client is linked to a shared header (BaseScheduleId == null + link row).
    ///   - "default":  the client has no link row for any override of a
    ///                  default header, so the default falls through.
    /// The "default" branch is suppressed when the client already owns an
    /// override of that specific base (§5 SQL NOT EXISTS clause) so the
    /// operator only sees one entry per bookable base.
    /// </summary>
    public async Task<List<ClientScheduleDto>> GetSchedulesForClientAsync(int clientId)
    {
        // Branches B2c: a client outside the caller's branches has no schedules to show.
        if (branchGuard is { IsRestricted: true } && !(await branchGuard.VisibleClientIdsAsync([clientId])).Contains(clientId))
        {
            return [];
        }

        var headers = await Context.BulkRunScheduleHeaders.AsNoTracking()
            .Where(h => h.RetiredUtc == null)
            .ToListAsync();

        var linkedIds = await Context.ScheduleClients.AsNoTracking()
            .Where(sc => sc.ClientId == clientId)
            .Select(sc => sc.ScheduleId)
            .ToListAsync();
        var linkedSet = new HashSet<int>(linkedIds);

        // Which headers: the shared rule. Why each one is there:
        //   override = linked clone (BaseScheduleId set),
        //   shared   = linked, no BaseScheduleId,
        //   default  = unlinked default not replaced by the client's clone.
        var bookable = ScheduleClientResolver.BookableHeaderIds(headers, linkedSet, hideClonedDefaults: true);
        return
        [
            .. headers
                .Where(h => bookable.Contains(h.ScheduleId))
                .Select(h => new ClientScheduleDto(h.ScheduleId, h.Name,
                    !linkedSet.Contains(h.ScheduleId) ? "default"
                    : h.BaseScheduleId.HasValue ? "override"
                    : "shared"))
                .OrderBy(r => r.Name, StringComparer.OrdinalIgnoreCase)
        ];
    }

    /// <summary>
    /// List schedule groups (full detail). If clientId is provided, applies
    /// the strict resolution rule; otherwise returns only default headers
    /// with no link rows.
    /// </summary>
    public async Task<List<ScheduleGroupDto>> GetAsync(int? clientId)
    {
        var depotNames = await Context.TblBulkRegions.AsNoTracking()
            .ToDictionaryAsync(r => r.BulkRegionId, r => r.Name);
        var speedNames = await Context.TucJobTypes.AsNoTracking()
            .ToDictionaryAsync(t => t.UcjtId, t => t.UcjtName);
        var groupNames = await Context.BulkZonePostcodeGroups.AsNoTracking()
            .ToDictionaryAsync(g => g.Id, g => g.Name);
        var dropOffNames = await Context.TblDropOffLocations.AsNoTracking()
            .ToDictionaryAsync(d => d.DropOffLocationId, d => d.Name);
        var clientLookupAll = await Context.TucClients.AsNoTracking()
            .Where(c => c.UcclCode != null || c.UcclName != null)
            .Select(c => new TucClientNameCode { Id = c.UcclId, Code = c.UcclCode, Name = c.UcclName })
            .Take(50000)
            .ToListAsync();
        var clientCodes = clientLookupAll
            .Where(c => c.Code != null)
            .ToDictionary(c => c.Id, c => c.Code);
        var clientNames = clientLookupAll
            .Where(c => !string.IsNullOrWhiteSpace(c.Name))
            .ToDictionary(c => c.Id, c => c.Name);

        var headers = await Context.BulkRunScheduleHeaders.AsNoTracking()
            .Where(h => h.RetiredUtc == null)
            .ToListAsync();
        var headersById = headers.ToDictionary(h => h.ScheduleId);
        var liveHeaderIds = new HashSet<int>(headers.Select(h => h.ScheduleId));

        var clientJunctions = await Context.ScheduleClients.AsNoTracking()
            .Where(sc => liveHeaderIds.Contains(sc.ScheduleId))
            .ToListAsync();
        var postcodeJunctions = await Context.SchedulePostcodes.AsNoTracking().ToListAsync();
        var polygonJunctions = await GetZoneDerivedPolygonsAsync([.. liveHeaderIds]);

        var rows = await Context.TblBulkRunSchedules.AsNoTracking()
            .Include(s => s.BulkZoneSchedules)
            .Include(s => s.BulkPickupZoneSchedules)
            .Include(s => s.TblBulkScheduleLinehauls)
            .Where(s => liveHeaderIds.Contains(s.ScheduleId))
            .OrderBy(s => s.Name)
            .ThenBy(s => s.DayOfWeek)
            .ToListAsync();

        // One lookup for the whole page rather than per group. Scoped to the
        // clients actually linked here, so it stays small (spec 4.5).
        var clientsWithoutGeocode = await GetClientsWithoutGeocodeAsync(
            clientJunctions.Select(x => x.ClientId));

        // Which of these schedules have collapsed. One query for the page.
        var headerIdsOnPage = headersById.Keys.ToList();
        var detailsById = await Context.BulkRunScheduleDetails.AsNoTracking()
            .Where(d => headerIdsOnPage.Contains(d.ScheduleId))
            .ToDictionaryAsync(d => d.ScheduleId);
        var linehaulPrices = await LoadLinehaulPriceBookAsync(headerIdsOnPage);
        var collectWindows = await LoadDayCollectWindowsAsync(headerIdsOnPage);
        var modifiedNames = await AuditNames.ResolveAsync(Context, headersById.Values.Select(h => h.ModifiedBy));

        var groups = rows
            .GroupBy(r => r.ScheduleId)
            .Where(g => headersById.ContainsKey(g.Key))
            .Select(g =>
            {
                var header = headersById[g.Key];
                var scoped = clientJunctions.Where(cj => cj.ScheduleId == header.ScheduleId).ToList();
                detailsById.TryGetValue(g.Key, out var detail);
                // No refusal reasons on a read: nothing was attempted here.
                return MapGroup(header, [.. g], detail, null,
                    scoped, postcodeJunctions, polygonJunctions,
                    depotNames, speedNames, groupNames, dropOffNames, clientCodes, clientNames,
                    clientsWithoutGeocode, linehaulPrices, collectWindows)
                    with { ModifiedByName = AuditNames.Lookup(modifiedNames, header.ModifiedBy) };
            })
            .ToList();

        if (clientId.HasValue)
        {
            var target = clientId.Value;
            var linkedHeaderIds = clientJunctions.Where(sc => sc.ClientId == target)
                .Select(sc => sc.ScheduleId)
                .ToHashSet();
            // UNION rule: linked headers OR every live default.
            var bookable = ScheduleClientResolver.BookableHeaderIds(headers, linkedHeaderIds, hideClonedDefaults: false);
            groups =
            [
                .. groups
                    .Where(g => bookable.Contains(g.ScheduleId))
            ];
        }
        else
        {
            // See ListSummaryAsync note: post-AddScheduleHeaderAndIdKeyedLinks
            // every default header carries link rows (default-safety-net), so
            // the old "ClientIds.Count == 0" additional filter empties the
            // browse. Filter on IsDefault alone.
            groups =
            [
                .. groups
                    .Where(g => headersById[g.ScheduleId].IsDefault)
            ];
        }

        return groups;
    }

    public async Task<List<ScheduleGroupSummaryDto>> ListSummaryByClientCodeAsync(string clientCode)
    {
        if (string.IsNullOrWhiteSpace(clientCode))
        {
            return await ListSummaryAsync(clientId: null);
        }

        var trimmed = clientCode.Trim();
        var id = await Context.TucClients.AsNoTracking()
            .Where(c => c.UcclCode == trimmed)
            .Select(c => (int?)c.UcclId)
            .FirstOrDefaultAsync();
        if (id == null)
        {
            throw new InvalidOperationException($"Client code '{trimmed}' not found.");
        }

        return await ListSummaryAsync(id);
    }

    public async Task<List<ScheduleGroupDto>> GetByClientCodeAsync(string clientCode)
    {
        if (string.IsNullOrWhiteSpace(clientCode))
        {
            return await GetAsync(clientId: null);
        }

        var trimmed = clientCode.Trim();
        var id = await Context.TucClients.AsNoTracking()
            .Where(c => c.UcclCode == trimmed)
            .Select(c => (int?)c.UcclId)
            .FirstOrDefaultAsync();
        if (id == null)
        {
            throw new InvalidOperationException($"Client code '{trimmed}' not found.");
        }

        return await GetAsync(id);
    }

    /// <summary>
    /// S2 / BE2: for each search word (<see cref="WildcardMatcher.Words"/>),
    /// the schedules linked (tblScheduleClient) to a client whose code or name
    /// matches it, keyed by word. Reads the link table, not the row's chip
    /// strip, which carries only 3 codes. One query: a UNION of one escaped
    /// LIKE per word, then each row is assigned to its words in memory with
    /// the same rule the other fields use.
    /// </summary>
    public async Task<Dictionary<string, HashSet<int>>> ScheduleIdsLinkedToClientWordsAsync(IReadOnlyList<string> words)
    {
        var distinct = words.Distinct(StringComparer.Ordinal).ToList();
        var result = distinct.ToDictionary(w => w, _ => new HashSet<int>(), StringComparer.Ordinal);
        if (distinct.Count == 0)
        {
            return result;
        }

        var links =
            from sc in Context.ScheduleClients.AsNoTracking()
            join c in Context.TucClients.AsNoTracking() on sc.ClientId equals c.UcclId
            select new { sc.ScheduleId, Code = c.UcclCode, Name = c.UcclName };
        var matched = distinct
            .Select(WildcardMatcher.ToLikePattern)
            .Select(p => links.Where(x => EF.Functions.Like(x.Code, p, WildcardMatcher.LikeEscape)
                                       || EF.Functions.Like(x.Name, p, WildcardMatcher.LikeEscape)))
            .Aggregate((a, b) => a.Union(b));
        var rows = await matched.ToListAsync();

        foreach (var (word, ids) in result)
        {
            ids.UnionWith(rows
                .Where(r => WildcardMatcher.Matches(r.Code, word) || WildcardMatcher.Matches(r.Name, word))
                .Select(r => r.ScheduleId));
        }

        return result;
    }

    /// <summary>
    /// BE2: every linked client of each schedule, sorted by code then id. One
    /// query for the whole page; the list calls it for its page rows only.
    /// </summary>
    public async Task<Dictionary<int, ScheduleClientRefDto[]>> LinkedClientsForAsync(IReadOnlyCollection<int> scheduleIds)
    {
        if (scheduleIds.Count == 0)
        {
            return new Dictionary<int, ScheduleClientRefDto[]>();
        }

        var ids = scheduleIds.Distinct().ToList();
        var rows = await (
                from sc in Context.ScheduleClients.AsNoTracking()
                join c in Context.TucClients.AsNoTracking() on sc.ClientId equals c.UcclId into cj
                from c in cj.DefaultIfEmpty()
                where ids.Contains(sc.ScheduleId)
                select new { sc.ScheduleId, sc.ClientId, Code = c == null ? null : c.UcclCode, Name = c == null ? null : c.UcclName })
            .ToListAsync();

        return rows
            .GroupBy(r => r.ScheduleId)
            .ToDictionary(g => g.Key, g => g
                .DistinctBy(r => r.ClientId)
                .OrderBy(r => r.Code ?? "", StringComparer.OrdinalIgnoreCase)
                .ThenBy(r => r.ClientId)
                .Select(r => new ScheduleClientRefDto(r.ClientId, r.Code, r.Name))
                .ToArray());
    }

    /// <summary>
    /// SP1: the schedule (header id) that owns day row <paramref name="dayRowId"/>.
    /// Legacy RunBuilder and Bulk Import (BulkZoneSchedule.ScheduleId) name a
    /// schedule by this id, so the list search accepts it. Reads the day
    /// table, not the view, so a day the weekday mask switched off still finds
    /// its schedule. A primary-key seek. A live header with the same id wins
    /// tenant-wide, so a client-scoped list that cannot see that header does
    /// not fall back to an unrelated schedule (review round 2, F5).
    /// </summary>
    public async Task<HashSet<int>> ScheduleIdsOwningDayRowAsync(int dayRowId)
    {
        if (await Context.BulkRunScheduleHeaders.AsNoTracking()
                .AnyAsync(h => h.ScheduleId == dayRowId && h.RetiredUtc == null))
        {
            return [];
        }

        return
        [
            .. await Context.TblBulkRunScheduleDays.AsNoTracking()
                .Where(d => d.BulkRunScheduleId == dayRowId)
                .Select(d => d.ScheduleId)
                .ToListAsync()
        ];
    }

    /// <param name="includeInactive">S3: when true, inactive accounts are
    /// listed too, with " (inactive)" after the name. The schedule modal asks
    /// for this because a schedule can be linked to a seasonal account that is
    /// currently inactive. Off by default so every other picker is unchanged.</param>
    public async Task<List<LookupItemDto>> SearchClientsAsync(string q, int limit = 50, bool includeInactive = false)
    {
        var query = Context.TucClients.AsNoTracking()
            .Where(c => includeInactive || c.UcclActive == true);

        // Branches B2c: branch-limited staff search only the clients they can see (their branches and the house accounts).
        if (branchGuard is not null)
        {
            query = await branchGuard.WhereClientVisibleAsync(query);
        }

        if (!string.IsNullOrWhiteSpace(q))
        {
            var needle = q.Trim();
            var pattern = $"%{needle}%";
            query = query.Where(c =>
                EF.Functions.Like(c.UcclCode, pattern)
                || EF.Functions.Like(c.UcclName, pattern));
        }

        return await query
            .OrderBy(c => c.UcclCode)
            .Take(Math.Clamp(limit, 1, 200))
            .Select(c => new LookupItemDto(c.UcclId,
                (c.UcclCode ?? "") + " " + (c.UcclName ?? "") + (c.UcclActive == true ? "" : " (inactive)")))
            .ToListAsync();
    }

    /// <summary>
    /// FE6: every active client the caller can see, with no cap, for "All
    /// except" on Configure for clients and for naming picked clients. Same
    /// active and branch rules and the same label as SearchClientsAsync
    /// (always active here, so never the " (inactive)" suffix). Sending a
    /// partial "all" would configure a schedule for some clients and silently
    /// skip the rest, so this must never be cut short.
    /// </summary>
    public async Task<List<LookupItemDto>> ListActiveClientsAsync()
    {
        var query = Context.TucClients.AsNoTracking()
            .Where(c => c.UcclActive == true);
        if (branchGuard is not null)
        {
            query = await branchGuard.WhereClientVisibleAsync(query);
        }

        return await query
            .OrderBy(c => c.UcclCode)
            .ThenBy(c => c.UcclId)
            .Select(c => new LookupItemDto(c.UcclId, (c.UcclCode ?? "") + " " + (c.UcclName ?? "")))
            .ToListAsync();
    }

    /// <summary>
    /// BE1: client groups for the Attach clients picker. There is no group
    /// table: tucClient.ucclGroupID holds the ucclID of the group's head
    /// client, so the group's name and code are the head client's. Members
    /// follow SearchClientsAsync: active (ucclActive) and visible to the
    /// caller's branches. Only groups with at least two such members are
    /// returned; every standalone client is the head of its own group of one.
    /// A group whose head row is missing has no name and is left out.
    /// </summary>
    public async Task<List<ClientGroupDto>> SearchClientGroupsAsync(string q, int limit = 50)
    {
        var members = Context.TucClients.AsNoTracking()
            .Where(c => c.UcclActive == true && c.UcclGroupId > 0);
        if (branchGuard is not null)
        {
            members = await branchGuard.WhereClientVisibleAsync(members);
        }

        var groupIds = members
            .GroupBy(c => c.UcclGroupId)
            .Where(g => g.Count() >= 2)
            .Select(g => g.Key);

        var heads = Context.TucClients.AsNoTracking()
            .Where(h => groupIds.Contains(h.UcclId));
        if (branchGuard is not null)
        {
            // The label is the head client's name, so it needs the same check.
            heads = await branchGuard.WhereClientVisibleAsync(heads);
        }

        if (!WildcardMatcher.IsMatchAll(q))
        {
            var needle = q.Trim();
            var pattern = WildcardMatcher.ToLikePattern(needle);
            heads = heads.Where(h =>
                EF.Functions.Like(h.UcclCode, pattern, WildcardMatcher.LikeEscape)
                || EF.Functions.Like(h.UcclName, pattern, WildcardMatcher.LikeEscape));
        }

        var groups = await heads
            .OrderBy(h => h.UcclName)
            .Take(Math.Clamp(limit, 1, 200))
            .Select(h => new { h.UcclId, h.UcclName, h.UcclCode })
            .ToListAsync();
        if (groups.Count == 0)
        {
            return [];
        }

        var ids = groups.Select(g => (int?)g.UcclId).ToList();
        var memberRows = await members
            .Where(c => ids.Contains(c.UcclGroupId))
            .Select(c => new { c.UcclId, c.UcclGroupId })
            .ToListAsync();
        var byGroup = memberRows
            .GroupBy(m => m.UcclGroupId!.Value)
            .ToDictionary(g => g.Key, g => g.Select(m => m.UcclId).Order().ToArray());

        return
        [
            .. groups.Select(g => new ClientGroupDto(
                g.UcclId, g.UcclName, g.UcclCode, byGroup.GetValueOrDefault(g.UcclId, [])))
        ];
    }

    public async Task<ScheduleLookupsDto> GetLookupsAsync()
    {
        // Every depot, with its flag. The selects hide inactive ones unless one
        // is already the field's value; filtering here instead left a schedule
        // on a retired depot showing a blank select.
        var depots = await Context.TblBulkRegions.AsNoTracking()
            .OrderBy(r => r.Name)
            .Select(r => new DepotLookupDto(r.BulkRegionId, r.Name, r.Active ?? true))
            .ToListAsync();

        var speeds = await Context.TucJobTypes.AsNoTracking()
            .OrderBy(t => t.UcjtName)
            .Select(t => new LookupItemDto(t.UcjtId, t.UcjtName))
            .ToListAsync();

        var couriers = await Context.TucCouriers.AsNoTracking().ExcludeClientDrivers(Context)   // M4d
            .Where(c => c.Active)
            .OrderBy(c => c.Code)
            .Select(c => new LookupItemDto(c.UccrId, (c.Code ?? "") + " " + (c.UccrName ?? "")))
            .ToListAsync();

        var clients = await Context.TucClients.AsNoTracking()
            .Where(c => c.UcclActive == true)
            .OrderBy(c => c.UcclCode)
            .Take(500)
            .Select(c => new LookupItemDto(c.UcclId, (c.UcclCode ?? "") + " " + (c.UcclName ?? "")))
            .ToListAsync();

        var dropOffs = await Context.TblDropOffLocations.AsNoTracking()
            .OrderBy(d => d.Name)
            .Select(d => new DropOffLocationDto(d.DropOffLocationId, d.Name, d.DepotId))
            .ToListAsync();

        var postcodeGroups = await Context.BulkZonePostcodeGroups.AsNoTracking()
            .OrderBy(g => g.Name)
            .Select(g => new PostcodeGroupLookupDto(g.Id, g.Name, g.DepotId, g.ClientId))
            .ToListAsync();

        var runRows = await Context.TblbulkLinehaulRuns.AsNoTracking()
            .OrderBy(r => r.RunName)
            .Select(r => new
            {
                r.Id, r.RunName, r.FromDepotId, r.ToDepotId,
                r.StartTime, r.DespatchTime, r.CourierId, r.Mode
            })
            .ToListAsync();
        var linehaulRuns = runRows.Select(r => new LinehaulRunDto(
                r.Id, r.RunName, r.FromDepotId, r.ToDepotId,
                r.StartTime?.ToString("HH:mm"), r.DespatchTime?.ToString("HH:mm"),
                r.CourierId, r.Mode))
            .ToList();

        var zoneNumbers = await Context.BulkZonePostcodes.AsNoTracking()
            .Select(p => p.Zone)
            .Union(Context.BulkZoneSchedules.AsNoTracking().Select(z => z.Zone))
            .Distinct()
            .OrderBy(z => z)
            .ToListAsync();

        // Labelled, depot-scoped zones for the chain editor (US coverage spec
        // 5.1). zoneNumbers above stays exactly as it was, both because the
        // older schedule modal reads it and because it is the only thing that
        // can offer a number the tenant has ticked but can no longer resolve.
        //
        // It is also why this exists. That list unions BulkZoneSchedule, the
        // table the picker WRITES to, so it is self-feeding: one tick and the
        // number is offered forever, with no name, no depot and no way to see
        // what it covers. Medical Couriers has 77 ticks made that way.
        //
        // US ONLY, deliberately. The coverage spec is a US change and NZ was
        // left alone (Kevin, 27 Oct): an NZ leg keeps offering every zone
        // number the tenant uses, unfiltered, exactly as it always has.
        // Filtering NZ would have been defensible, since its availability
        // function tests p.DepotId = s.Region too, but it is a visible change
        // nobody asked for - measured on Urgent staging, 545 of 24,068 active
        // ticks would have started rendering greyed.
        //
        // An empty list here is the signal the chain editor falls back on, so
        // NZ needs no tenant knowledge of its own.
        //
        // Grouping and counting happen in SQL: the biggest US tenant has
        // 4,437 ZoneZip rows and this runs every time the modal opens.
        var zones = IsUsTenant()
            ? await BuildUsZoneOptionsAsync()
            : [];

        // Labels for the legacy int enum. Source of truth:
        // C:\Gitlab\ClientManager_Root\ClientManager\wwwroot\app\components\schedules\schedulesControl.js:5-7
        // Ids match the persisted values in tblBulkRunSchedule.StorageState / .DeliveryState /
        // .PickupBoxDiscount. Do NOT invent labels here; align to ClientManager.
        var storageStates = new List<StateOptionDto>
        {
            new(0, "None"), new(1, "Ambient"), new(2, "Chilled"), new(3, "Frozen")
        };
        // Labels for the legacy int enum. Source of truth:
        // C:\Gitlab\ClientManager_Root\ClientManager\wwwroot\app\components\schedules\schedulesControl.js:5-7
        // Ids match the persisted values in tblBulkRunSchedule.StorageState / .DeliveryState /
        // .PickupBoxDiscount. Do NOT invent labels here; align to ClientManager.
        var deliveryStates = new List<StateOptionDto>
        {
            new(0, "None"), new(1, "Ambient"), new(2, "Chilled"), new(3, "Frozen")
        };
        // Labels for the legacy int enum. Source of truth:
        // C:\Gitlab\ClientManager_Root\ClientManager\wwwroot\app\components\schedules\schedulesControl.js:5-7
        // Ids match the persisted values in tblBulkRunSchedule.StorageState / .DeliveryState /
        // .PickupBoxDiscount. Do NOT invent labels here; align to ClientManager.
        var pickupBoxDiscounts = new List<StateOptionDto>
        {
            new(0, "Charge once only"), new(1, "Additional box discount"), new(2, "Charge per box")
        };

        return new ScheduleLookupsDto(
            depots, speeds, couriers, clients, dropOffs, postcodeGroups, linehaulRuns,
            zoneNumbers, zones, storageStates, deliveryStates, pickupBoxDiscounts);
    }

    /// <summary>
    /// US tickable zones: one entry per (depot, zone number). A zone with no
    /// depot is left out because the availability function joins
    /// ZoneName.LocationID to the schedule's region, so it could never match;
    /// a ZIP row with no number is left out because the number IS the key a
    /// tick resolves by.
    ///
    /// Two zones at one depot may share a number and that is legitimate: the
    /// tick then covers both, so both names appear in the label joined with
    /// " + ". Medical Couriers depot 35 has Sacramento and SMF on number 1.
    /// </summary>
    private async Task<List<ZoneOptionDto>> BuildUsZoneOptionsAsync()
    {
        var rows = Context.ZoneZips.AsNoTracking()
            .Where(z => z.ZoneNumber != null
                     && z.ZoneName != null
                     && z.ZoneName.LocationId != null);

        // Counted in SQL rather than by pulling every ZIP row back.
        var counts = await rows
            .GroupBy(z => new { Depot = z.ZoneName.LocationId!.Value, Zone = z.ZoneNumber!.Value })
            .Select(g => new { g.Key.Depot, g.Key.Zone, Zips = g.Count() })
            .ToListAsync();

        // One row per zone that carries a number, not per ZIP.
        var named = await rows
            .Select(z => new
            {
                Depot = z.ZoneName.LocationId!.Value,
                Zone = z.ZoneNumber!.Value,
                ZoneName = z.ZoneName.ZoneName1,
                Group = z.ZoneName.ZoneGroup != null ? z.ZoneName.ZoneGroup.Name : null
            })
            .Distinct()
            .ToListAsync();

        var labels = named
            .GroupBy(r => new { r.Depot, r.Zone })
            .ToDictionary(
                g => (g.Key.Depot, g.Key.Zone),
                g => (
                    Label: Join(g.Select(x => x.ZoneName)),
                    Group: Join(g.Select(x => x.Group))));

        return
        [
            .. counts
                .Select(c =>
                {
                    labels.TryGetValue((c.Depot, c.Zone), out var l);
                    return new ZoneOptionDto(
                        c.Zone,
                        string.IsNullOrWhiteSpace(l.Label) ? $"Zone {c.Zone}" : l.Label,
                        c.Depot,
                        c.Zips,
                        l.Group ?? "");
                })
                .OrderBy(z => z.DepotId).ThenBy(z => z.Zone)
        ];

        static string Join(IEnumerable<string> values) =>
            string.Join(" + ", values
                .Where(v => !string.IsNullOrWhiteSpace(v))
                .Select(v => v.Trim())
                .Distinct()
                .OrderBy(v => v));
    }


    // ─── WRITES ────────────────────────────────────────────────────────────

    /// <summary>
    /// Upsert a schedule group. If `req.ScheduleId` is set the existing
    /// header is updated (rename applies to header + syncs day rows); if
    /// unset a fresh default header (IsDefault=1, LegacyClientId=null)
    /// is created together with day rows + junction rows.
    /// </summary>
    public async Task<ScheduleGroupDto> UpsertAsync(ScheduleGroupUpsertRequest req)
    {
        ValidateUpsert(req);
        var linehaulError = ValidateLinehauls(req.Linehauls);
        if (linehaulError != null)
        {
            throw new InvalidOperationException(linehaulError);
        }

        var name = req.Name.Trim();

        BulkRunScheduleHeader header;
        // F13 (Steve 2026-09-20): normalise empty/whitespace-only display
        // strings from the form to NULL on write so the backend can tell
        // "operator cleared it" (NULL, fall back to Name) apart from
        // "operator never touched it" (also NULL). The frontend also sends
        // NULL explicitly on clear, but this is a defensive server-side
        // fold in case a raw empty string leaks through.
        var displayName = string.IsNullOrWhiteSpace(req.DisplayName) ? null : req.DisplayName.Trim();
        var displayDescription = string.IsNullOrWhiteSpace(req.DisplayDescription) ? null : req.DisplayDescription.Trim();
        // F21: bool? Unset = true (pre-F21 callers keep their behaviour
        // where every schedule is bookable). Frontend always sends the
        // explicit boolean once the field ships.
        var isActive = req.IsActive ?? true;
        // Origin (schedule-origin spec 5.1). Anything the caller does not
        // recognise falls back to 'depot', which is today's behaviour, so the
        // legacy POST /api/schedules contract is unaffected. The origin region
        // is only meaningful for a client origin; a depot-origin schedule gets
        // NULL so CK_tblBulkRunScheduleHeader_ClientOriginHasRegion stays
        // satisfied either way.
        //
        // 'direct' (2026-10-08) is the third origin: the goods leave the
        // pickup address the BOOKING declares and go straight to the delivery
        // address, so no depot is touched at all. It differs from 'client' in
        // three ways that are all enforced below - no linehaul legs, no
        // origin region, and a default schedule may use it (there is no
        // client-specific address to be undefined).
        var originType =
            string.Equals(req.OriginType, "client", StringComparison.OrdinalIgnoreCase) ? "client"
            : string.Equals(req.OriginType, "direct", StringComparison.OrdinalIgnoreCase) ? "direct"
            : "depot";
        // OriginRegionId is meaningful for 'client' only. 'direct' shares the
        // NULL with 'depot': its dispatch/reporting region is the schedule's
        // own Region, taken from the Delivery leg like everybody else's.
        var originRegionId = originType == "client" ? req.OriginRegionId : null;
        if (originType == "client" && originRegionId is null)
        {
            throw new InvalidOperationException(
                "A client-origin schedule needs an origin region.");
        }

        if (originType == "direct"
            && (req.BookPickup == true || (req.Linehauls?.Count ?? 0) > 0))
        {
            throw new InvalidOperationException(
                "A Direct schedule books one job from the pickup address given "
                + "at booking time; remove the Collection and linehaul legs or "
                + "choose Depot.");
        }

        if (req.ScheduleId is > 0)
        {
            header = await Context.BulkRunScheduleHeaders
                .FirstOrDefaultAsync(h => h.ScheduleId == req.ScheduleId.Value && h.RetiredUtc == null)
                ?? throw new InvalidOperationException($"Schedule id {req.ScheduleId.Value} not found or retired.");
            if (!string.Equals(header.Name, name, StringComparison.Ordinal))
            {
                header.Name = name;
            }

            header.DisplayName = displayName;
            header.DisplayDescription = displayDescription;
            header.IsActive = isActive;
            // Spec 6.1 rule 1: IsDefault is an explicit header setting, so an
            // update writes it. Assigned BEFORE the client-origin guard below
            // on purpose: the guard reads header.IsDefault, and an operator
            // turning a schedule client-specific AND client-origin in one save
            // would otherwise be refused on the value the schedule had before
            // the save. Null leaves it alone, so a pre-6.1 caller is unchanged.
            if (req.IsDefault.HasValue)
            {
                header.IsDefault = req.IsDefault.Value;
            }

            // D2: null leaves it alone. A default schedule never carries it,
            // so turning a schedule default also clears it.
            if (req.BlockDefaults.HasValue)
            {
                header.BlockDefaults = req.BlockDefaults.Value;
            }

            if (header.IsDefault)
            {
                header.BlockDefaults = false;
            }

            // Spec 2.1: a default schedule cannot start at a client address,
            // because "the client" is not defined for a schedule every client
            // can book. Enforced here rather than in the UI so the API cannot
            // be used to get around it.
            //
            // 'direct' is deliberately NOT caught by this: its pickup address
            // comes from the booking, so it is defined for every client and a
            // default Direct schedule is a legitimate shape.
            if (originType == "client" && header.IsDefault)
            {
                throw new InvalidOperationException(
                    "A default schedule cannot start at a client address. "
                    + "Link it to a client first.");
            }

            header.OriginType = originType;
            header.OriginRegionId = originRegionId;
        }
        else
        {
            // Fresh default header + day rows.
            var createdBy = CurrentContactId();
            header = new BulkRunScheduleHeader
            {
                Name = name,
                // Part F: a create is a save too, stamped like any other.
                ModifiedBy = createdBy,
                ModifiedDate = createdBy.HasValue ? ScheduleHeaderStamp.NowUtc() : null,
                // Spec 6.1 rule 1. Was hardcoded true, which is why a new
                // schedule could not be created client-specific at all: the
                // operator had to create it as a default, save, then attach.
                // Unset still means true, so the legacy POST /api/schedules
                // contract ("create always makes a default") is preserved for
                // callers that do not send the field.
                IsDefault = req.IsDefault ?? true,
                // D2: only a non-default schedule can hide defaults.
                BlockDefaults = req.BlockDefaults == true && !(req.IsDefault ?? true),
                LegacyClientId = null,
                CreatedUtc = DateTime.UtcNow,
                CreatedBy = CurrentUser(),
                DisplayName = displayName,
                DisplayDescription = displayDescription,
                IsActive = isActive,
                // Spec 2.1 again, now conditional. Create used to be
                // unconditionally default, so a client origin was refused
                // outright here; since 6.1 a create can be client-specific, and
                // the rule that actually matters is the 2.1 one: a DEFAULT
                // schedule cannot start at a client address, because "the
                // client" is undefined for a schedule every client can book.
                // A create that declares itself non-default is allowed the
                // client origin straight away.
                // 'direct' passes straight through either way - its pickup
                // address comes from the booking, so a default Direct schedule
                // is a legitimate shape.
                OriginType = originType == "client" && (req.IsDefault ?? true)
                    ? throw new InvalidOperationException(
                        "A default schedule cannot start at a client address. "
                        + "Set it to specific clients, or create it, link a "
                        + "client, then set the origin.")
                    : originType,
                OriginRegionId = originRegionId
            };
            Context.BulkRunScheduleHeaders.Add(header);
        }
        // Resolve the desired client-link set. clientCodes is authoritative
        // when provided (operator UI toggles chips by code, not by id, so
        // clientCodes reflects exactly the set the operator wants after
        // any add/remove). clientIds is only used as a fallback for API
        // callers that don't have code strings handy.
        //
        // Bug fixed 2026-09-09: the previous shape started resolvedClientIds
        // from req.ClientIds and then MERGED clientCodes on top - because
        // the frontend chip toggle only updates clientCodes (not
        // clientIds), a chip removal left the id in req.ClientIds and the
        // merge kept the client bound. Result: removing a chip + Save
        // returned 200 but the link row survived. Fix: when clientCodes
        // is non-null (present in the request body, even if empty) it
        // fully defines the set. Bad code still throws before any writes.
        List<int> resolvedClientIds;
        if (req.ClientCodes != null)
        {
            resolvedClientIds = [];
            foreach (var code in req.ClientCodes.Where(c => !string.IsNullOrWhiteSpace(c)))
            {
                var id = await Context.TucClients.AsNoTracking()
                    .Where(c => c.UcclCode == code.Trim())
                    .Select(c => (int?)c.UcclId)
                    .FirstOrDefaultAsync();
                if (id == null)
                {
                    throw new InvalidOperationException($"Client code '{code}' not found.");
                }

                if (!resolvedClientIds.Contains(id.Value))
                {
                    resolvedClientIds.Add(id.Value);
                }
            }
        }
        else
        {
            resolvedClientIds = [.. req.ClientIds ?? []];
        }

        // Spec 6.1 rule 3: a schedule that is neither default nor configured
        // for anybody is bookable by nobody, so refuse that state rather than
        // persist it. Enforced here, next to the client-origin guard and for
        // the same reason: the UI can hide the combination but the API has to
        // be the thing that cannot be talked into it.
        //
        // The test is on the DESIRED set, not the rows on disk, because this
        // runs before SaveChanges and resolvedClientIds is authoritative: an
        // operator removing the last chip from a non-default schedule is the
        // case to catch, and its link row is still present at this point.
        //
        // LegacyClientId counts as configured. A pre-junction per-client
        // schedule carries its one client in that column and has no link row
        // at all, so counting only link rows would make every legacy
        // client-specific schedule unsaveable.
        if (!header.IsDefault
            && resolvedClientIds.Count == 0
            && !header.LegacyClientId.HasValue)
        {
            throw new InvalidOperationException(
                "A schedule for specific clients needs at least one client. "
                + "Configure a client, or set it to all clients.");
        }

        await SyncClientsAsync(header, resolvedClientIds);
        await SyncPostcodesAsync(header, req.PostcodeIds);
        // tblSchedulePolygon is retired (custom-polygons spec 3.4). No stored
        // procedure, function, trigger or view ever read it, so a polygon
        // attached to a schedule never affected booking: the attachment was
        // wired to the wrong object. Coverage now comes from a polygon's
        // membership of a ZONE (BulkZonePolygon), which is what zone groups
        // actually decide bookability from.
        //
        // The write is removed rather than the call, so existing rows survive
        // until the drop migration runs and nothing new accumulates. Zero rows
        // on all four tenants as at 2026-10-07, so there is nothing to carry
        // across by hand.
        // await SyncPolygonsAsync(header.Name, req.PolygonIds);

        // Two phases, because the child rows' foreign key is the day row's
        // identity and a day row created in this call has no id until it is
        // saved. Both phases plus the convert run inside one transaction so
        // the intermediate old-shape state is never visible to another
        // reader, and so a failure in any of them leaves the schedule as it
        // was. BeginTransaction is relational-only; the in-memory provider
        // the service tests run on has no transactions and needs none,
        // because each test owns its own store.
        // Only open one if the caller has not. EF throws "A transaction is
        // already in progress" on a second BeginTransaction, so a caller that
        // wraps several service calls in its own transaction, which is how a
        // throwaway verification run against a real database rolls itself
        // back, would otherwise fail here rather than being accommodated.
        // When the caller owns the transaction, the caller commits it.
        IDbContextTransaction tx = null;
        if (Context.Database.IsRelational() && Context.Database.CurrentTransaction == null)
        {
            tx = await Context.Database.BeginTransactionAsync();
        }

        try
        {
            // An already-collapsed schedule goes back on its day rows first.
            //
            // Everything below writes the OLD shape and then asks the
            // database to collapse it, because that is the only way the
            // relative cutoff rule gets derived by the one implementation
            // that owns it. On a schedule that already has a detail row the
            // collapse refuses with DetailAlreadyExists, and the save then
            // left the day rows carrying payload they should not have while
            // the detail row kept its old window and cutoff. The view reads
            // the detail row, so nothing looked wrong on screen: the
            // operator's edit simply did nothing, which is worse than an
            // error. Putting the schedule back first makes both shapes take
            // one path.
            //
            // Found by saving a collapsed schedule in the real application,
            // and then again when the first attempt failed on permissions:
            // uspScheduleUnconvert needs EXECUTE AS OWNER to reach its
            // SET IDENTITY_INSERT, which 20261009178300 gives it.
            // Read here for Part F below: the unconvert deletes the row.
            var storedAhead = await Context.BulkRunScheduleDetails
                .Where(d => d.ScheduleId == header.ScheduleId)
                .Select(d => (byte?)d.OccurrencesAhead)
                .FirstOrDefaultAsync();
            if (_converter != null && storedAhead.HasValue)
            {
                await _converter.UnconvertAsync(Context, header.ScheduleId);
            }

            // Part F: what the schedule looked like before this save, read
            // from the database after the unconvert, which keeps the content
            // and moves it onto the day rows. The tracked header already
            // carries the request's values. A save that changes nothing can
            // then be told apart and left unstamped.
            string? beforeSave = null;
            if (req.ScheduleId is > 0)
            {
                var stored = await Context.BulkRunScheduleHeaders.AsNoTracking()
                    .FirstAsync(h => h.ScheduleId == header.ScheduleId);
                beforeSave = SaveFingerprint(await GetDetailByHeaderAsync(stored), storedAhead);
            }

            // Only now, so EF compares against what the unconvert really left
            // in the database. See SyncDayRowsAsync.
            var (existing, guardDays, zoneSeed, rowsToDelete) = await SyncDayRowsAsync(header, req, name);

            await Context.SaveChangesAsync();

            // The dropped day rows go in a save of their own, after the one
            // that deleted their zones and legs. Those children have NO ACTION
            // foreign keys to tblBulkRunScheduleDay that the EF model does not
            // map, so in one save EF may delete the day row first and SQL
            // Server refuses it (547). Unticking a day with a linehaul leg
            // failed that way (2026-12-24).
            if (rowsToDelete.Count > 0)
            {
                Context.TblBulkRunScheduleDays.RemoveRange(rowsToDelete);
                await Context.SaveChangesAsync();
            }

            // Phase 2: children, now that every day row has an id.
            foreach (var row in existing)
            {
                if (req.Zones != null)
                {
                    foreach (var z in req.Zones)
                        Context.BulkZoneSchedules.Add(new BulkZoneSchedule
                        {
                            ScheduleId = row.BulkRunScheduleId,
                            Zone = z.Zone,
                            Active = z.Active
                        });
                }

                if (req.PickupZones != null)
                {
                    foreach (var z in req.PickupZones)
                        Context.BulkPickupZoneSchedules.Add(new BulkPickupZoneSchedule
                        {
                            ScheduleId = row.BulkRunScheduleId,
                            Zone = z.Zone,
                            Active = z.Active ?? true
                        });
                }

                if (req.Linehauls != null)
                    // Bug 1 (Steve 2026-09-25): this is a remove-and-re-add, so
                    // every leg gets a fresh identity Id and the backfilled
                    // LegOrder would be lost unless it is written back here. The
                    // ordinal is the leg's position in the request array, which
                    // the chain editor sends in travel order, so a caller that
                    // does not know about LegOrder still produces the right
                    // order just by sending legs in chain order.
                {
                    for (var i = 0; i < req.Linehauls.Count; i++)
                    {
                        var leg = MapLinehaulToEntity(req.Linehauls[i], i + 1);
                        leg.BulkRunScheduleId = row.BulkRunScheduleId;
                        Context.TblBulkScheduleLinehauls.Add(leg);
                    }
                }
            }
            // Weekday zones: an added day copies the zone rows of the day
            // SyncDayRowsAsync picked, for each kind the request leaves alone.
            var seededZones = false;
            foreach (var row in zoneSeed.Rows)
            {
                if (req.Zones == null)
                {
                    foreach (var (zone, active) in zoneSeed.Zones)
                    {
                        Context.BulkZoneSchedules.Add(new BulkZoneSchedule
                        {
                            ScheduleId = row.BulkRunScheduleId,
                            Zone = zone,
                            Active = active
                        });
                        seededZones = true;
                    }
                }

                if (req.PickupZones == null)
                {
                    foreach (var (zone, active) in zoneSeed.PickupZones)
                    {
                        Context.BulkPickupZoneSchedules.Add(new BulkPickupZoneSchedule
                        {
                            ScheduleId = row.BulkRunScheduleId,
                            Zone = zone,
                            Active = active
                        });
                        seededZones = true;
                    }
                }
            }
            if (req.Zones != null || req.PickupZones != null || req.Linehauls != null || seededZones)
            {
                await Context.SaveChangesAsync();
            }

            // Convert-on-save (collapse plan 4.1, decided 8 Oct). The write
            // above is deliberately in the OLD shape, per-day payload and an
            // absolute cutoff pair, because that is what the request carries.
            // The procedure turns it into the one relative rule the detail
            // row stores, trying working days then calendar days, and nulls
            // the day-row payload. It refuses when the days genuinely differ,
            // and a refusal is a normal answer: the schedule stays in the old
            // shape, still correct, still bookable, and the reasons come back
            // for the operator.
            //
            // This is the whole migration of existing data in the plan:
            // opportunistic, on touch, no campaign.
            _lastConvert = await ConvertUnlessGuardedAsync(header.ScheduleId, guardDays);
            // Both procedures changed rows underneath EF. Anything still
            // tracked from the writes above now holds pre-collapse values,
            // and the read that builds the response would hand those back.
            Context.ChangeTracker.Clear();
            if (_lastConvert is { CanConvert: false })
            {
                _logger.LogInformation(
                    "Schedule {ScheduleId} saved in the old shape; convert refused: {Reasons}",
                    header.ScheduleId, _lastConvert.Reasons);

                // UC #1206 (b) F2: a blanked row beside a live one is the
                // whole reason, so the operator is not told to "ask support
                // to merge" rows this save just merged. Decided here, not in
                // the client: only the database rows say which row is blank
                // and whether the live rows agree; the reason string alone
                // cannot. The raw reasons are in the log line above.
                var dayRows = await Context.TblBulkRunScheduleDays.AsNoTracking()
                    .Where(r => r.ScheduleId == header.ScheduleId)
                    .ToListAsync();
                if (ExplainedByKeptBlankRows(_lastConvert.Reasons, dayRows, out var blankDays))
                {
                    _lastConvert.Reasons = string.Concat(
                        blankDays.Select(d => $"{KeptBlankRowReason}:{d};"));
                }
            }

            // The operator's occurrences-ahead, applied AFTER the convert
            // because the convert is what creates the detail row to hold it,
            // and it writes one week's worth as the default. An old-shape
            // schedule has nowhere to put the value, so the request field is
            // silently inapplicable there rather than an error: the operator
            // is told the schedule did not collapse, and that is the thing
            // to act on.
            if (req.OccurrencesAhead.HasValue)
            {
                if (req.OccurrencesAhead.Value is < 1 or > 60)
                {
                    throw new InvalidOperationException(
                        "Occurrences ahead must be between 1 and 60.");
                }

                var detailRow = await Context.BulkRunScheduleDetails
                    .FirstOrDefaultAsync(d => d.ScheduleId == header.ScheduleId);
                if (detailRow != null && detailRow.OccurrencesAhead != req.OccurrencesAhead.Value)
                {
                    detailRow.OccurrencesAhead = req.OccurrencesAhead.Value;
                    detailRow.UpdatedUtc = DateTime.UtcNow;
                    detailRow.UpdatedBy = CurrentUser();
                    await Context.SaveChangesAsync();
                }
            }

            // Part F: an update stamps the header only when the saved
            // schedule reads back different from what was stored, ignoring
            // row ids (the convert and the zone / leg re-adds renumber rows)
            // and the audit fields. A create was stamped when its header was
            // built; no ContactID leaves Modified as it was.
            var stampedBy = CurrentContactId();
            var changed = false;
            if (beforeSave != null && stampedBy.HasValue)
            {
                // Both sides come from the database: the header in hand holds
                // the request's text, and fixed-width columns (OriginType)
                // read back padded, which would look like a change every time.
                var saved = await Context.BulkRunScheduleHeaders.AsNoTracking()
                    .FirstAsync(h => h.ScheduleId == header.ScheduleId);
                var after = await GetDetailByHeaderAsync(saved);
                // The first collapse gives the schedule a default runs-ahead
                // nobody chose; that alone is not a change by this user.
                var ahead = storedAhead == null && req.OccurrencesAhead == null ? null : after.OccurrencesAhead;
                changed = beforeSave != SaveFingerprint(after, ahead);
            }

            if (changed)
            {
                var stampedAt = ScheduleHeaderStamp.NowUtc();
                await ScheduleHeaderStamp.StampAsync(Context, [header.ScheduleId], stampedBy, stampedAt);
                // The header here may not be the tracked entry; keep the
                // response in step with the row.
                header.ModifiedDate = stampedAt;
                header.ModifiedBy = stampedBy;
            }

            if (tx != null)
            {
                await tx.CommitAsync();
            }
        }
        finally
        {
            if (tx != null)
            {
                await tx.DisposeAsync();
            }
        }

        // Patch this one schedule into the cached list rather than dropping
        // the list. Only the save does this: it is the heavy write, it is the
        // one operators repeat, and it is the one whose settling locks made
        // the next reader's rebuild take 19.9s. The lighter writes below
        // still invalidate, which costs a rebuild but not a blocked one.
        await RefreshListSummaryEntryAsync(header.ScheduleId);

        return await GetDetailByHeaderAsync(header);
    }

    /// <summary>
    /// Reads the schedule's day rows and applies the request to them: adds the
    /// new days, deletes the dropped ones nothing else references (blanks the
    /// rest, see ReferencedDayRowIdsAsync), writes the template onto every row and
    /// removes the child rows the request replaces. Nothing is saved here.
    ///
    /// Must run AFTER uspScheduleUnconvert. On a collapsed schedule the day rows
    /// hold NULL payload until that procedure restores it, and it does so behind
    /// the change tracker. Rows read before it would have EF comparing against
    /// those NULLs, so setting a column to null is "no change" and never reaches
    /// the database; the restored value then stays on the day row and the convert
    /// copies it back onto the detail row. The save returned 200 and the clear did
    /// nothing, while a non-null value always got through because it differs from
    /// NULL. Reading afterwards also gives the F24 guard the real depot to look at.
    ///
    /// Also returns the days the request describes, for ScheduleConvertGuard.
    /// A day the request dropped is not among them: its row is deleted or
    /// blanked here. Since 20261217120100_ScheduleConvert_SkipBlankDayRows
    /// (UC #1209) uspScheduleConvert skips a blanked row, so it no longer
    /// makes the convert refuse; before that it refused with
    /// WindowVariesByDay on its own.
    /// </summary>
    private async Task<(List<TblBulkRunScheduleDay> Rows, List<ScheduleConvertGuard.Day> GuardDays, AddedDayZoneSeed ZoneSeed, List<TblBulkRunScheduleDay> RowsToDelete)> SyncDayRowsAsync(
        BulkRunScheduleHeader header, ScheduleGroupUpsertRequest req, string name)
    {
        var guardDays = new List<ScheduleConvertGuard.Day>();
        var addedRows = new List<TblBulkRunScheduleDay>();
        var rowsToDelete = new List<TblBulkRunScheduleDay>();
        // The WRITE entity, not the view. 20261009177000 turned
        // dbo.tblBulkRunSchedule into a view (IS_UPDATABLE = NO), so every
        // write in this method targets tblBulkRunScheduleDay. Reads elsewhere
        // in this service still go through the view, which is the only place
        // a converted schedule's payload can be read from.
        var existing = new List<TblBulkRunScheduleDay>();
        // Child rows keyed by DAY-ROW id. They used to be reached through
        // navigation collections on the view entity; mirroring those
        // collections onto the write entity makes EF mint a shadow FK per
        // child (tried and reverted 2026-10-09, ScheduleModelShapeTests
        // caught it), so the write path carries its own lookups and sets the
        // FK column directly.
        var zonesByDayRow = new Dictionary<int, List<BulkZoneSchedule>>();
        var pickupZonesByDayRow = new Dictionary<int, List<BulkPickupZoneSchedule>>();
        var linehaulsByDayRow = new Dictionary<int, List<TblBulkScheduleLinehaul>>();
        if (header.ScheduleId > 0)
        {
            existing = await Context.TblBulkRunScheduleDays
                .Where(s => s.ScheduleId == header.ScheduleId)
                .ToListAsync();
            var dayRowIds = existing.Select(s => s.BulkRunScheduleId).ToList();
            zonesByDayRow = (await Context.BulkZoneSchedules
                    .Where(z => z.ScheduleId != null && dayRowIds.Contains(z.ScheduleId.Value))
                    .ToListAsync())
                .GroupBy(z => z.ScheduleId.Value)
                .ToDictionary(g => g.Key, g => g.ToList());
            pickupZonesByDayRow = (await Context.BulkPickupZoneSchedules
                    .Where(z => dayRowIds.Contains(z.ScheduleId))
                    .ToListAsync())
                .GroupBy(z => z.ScheduleId)
                .ToDictionary(g => g.Key, g => g.ToList());
            linehaulsByDayRow = (await Context.TblBulkScheduleLinehauls
                    .Where(l => l.BulkRunScheduleId != null
                                && dayRowIds.Contains(l.BulkRunScheduleId.Value))
                    .ToListAsync())
                .GroupBy(l => l.BulkRunScheduleId.Value)
                .ToDictionary(g => g.Key, g => g.ToList());
        }

        // N2 (2026-11-10): refuse to blank a duplicate weekday row. Some
        // headers carry two or more live day rows on the same weekday (73 on
        // Urgent prod, 2026-11-06). The detail modal keeps one row per weekday
        // and sends only that row's id, so the loop below would treat every
        // other row on that weekday as a dropped day: blank it and delete its
        // zones and linehaul legs, none of which the operator could see.
        // "Live" means not already blanked; a blanked row has no window. Runs
        // here, after the unconvert, because only now do the rows carry their
        // real payload. Throwing inside UpsertAsync's transaction rolls the
        // unconvert back too, so a refused save changes nothing.
        //
        // UC #1206 (b), decision D3 (2026-12-15): only rows that really differ
        // refuse. An unclaimed row that books exactly what a row the request
        // keeps on that weekday books (Copy's rule, DayRowPayloadKey) is one
        // run entered twice, so it is left in droppedRows below and handled
        // like an unticked day: blanked if something references it, else
        // deleted with its zones and legs. A weekday the request keeps no row
        // for is an unticked day, so all its rows go that way too, but only
        // when they are all copies of one run (F4, below). Legacy
        // ClientManager edited findMatched[0] and left the other row alone;
        // merging exact copies goes further on purpose.
        bool Claimed(TblBulkRunScheduleDay r) => req.DayWindows.Any(w =>
            (w.Id.HasValue && w.Id.Value == r.BulkRunScheduleId) ||
            (!w.Id.HasValue && w.DayOfWeek == r.DayOfWeek));
        string KeyOf(TblBulkRunScheduleDay r) => DayRowPayloadKey(r,
            zonesByDayRow.GetValueOrDefault(r.BulkRunScheduleId) ?? [],
            pickupZonesByDayRow.GetValueOrDefault(r.BulkRunScheduleId) ?? [],
            linehaulsByDayRow.GetValueOrDefault(r.BulkRunScheduleId) ?? []);
        string TemplateKeyOf(TblBulkRunScheduleDay r) => DayRowTemplateKey(r,
            zonesByDayRow.GetValueOrDefault(r.BulkRunScheduleId) ?? [],
            pickupZonesByDayRow.GetValueOrDefault(r.BulkRunScheduleId) ?? [],
            linehaulsByDayRow.GetValueOrDefault(r.BulkRunScheduleId) ?? []);
        var liveRows = existing.Where(r => r.StartTime != null).ToList();
        Task<DuplicateDayRowConflictDto> Conflict() => BuildDuplicateDayRowConflictAsync(
            header, liveRows, KeyOf, TemplateKeyOf,
            zonesByDayRow, pickupZonesByDayRow, linehaulsByDayRow);

        // UC #1206 retest D3 / D4 (2026-12-24): the operator picked which
        // rows to keep. Checked here, before the F3 swaps move any id, and
        // against the rows as they are now, never the client's copy. The
        // weekdays it settles skip the differing-row refusal below; the rows
        // not picked there are unclaimed, so the drop path takes them (D6).
        var pickedDays = req.RowPick == null
            ? []
            : await ValidateRowPickAsync(header, req, req.RowPick, liveRows, Claimed, KeyOf, TemplateKeyOf, Conflict);

        // UC #1206 (b) F3 (2026-12-15): keep the referenced copy. The modal
        // sends whichever of two identical rows it happened to show. If that
        // row is referenced by nothing but an identical copy is, keeping the
        // claimed row would blank the referenced copy beside it, and
        // uspScheduleConvert does not skip a blank row beside a live one
        // (20261217120100 lines 262-267), so the schedule could never
        // collapse. Keeping the referenced copy instead lets the claimed row
        // be deleted. The payloads are identical, so which row takes the
        // request's values is invisible to the operator. Lowest referenced id
        // when several copies are referenced. Done here, by moving the
        // request's id, so everything below (guard, droppedRows, the sync
        // loop and the response read) sees one consistent choice.
        var swaps = new List<(DayWindowUpsertRequest Window, TblBulkRunScheduleDay Claimed, List<TblBulkRunScheduleDay> Copies)>();
        foreach (var day in existing
                     .Where(r => r.StartTime != null)
                     .GroupBy(r => r.DayOfWeek)
                     .Where(g => g.Count() > 1))
        {
            // Only the modal's shape: exactly one window on that weekday,
            // naming one of its rows by id.
            var windows = req.DayWindows
                .Where(w => w.Id.HasValue
                    ? day.Any(r => r.BulkRunScheduleId == w.Id.Value)
                    : w.DayOfWeek == day.Key)
                .ToList();
            if (windows.Count != 1 || !windows[0].Id.HasValue)
            {
                continue;
            }

            var claimedRow = day.Single(r => r.BulkRunScheduleId == windows[0].Id!.Value);
            var claimedKey = KeyOf(claimedRow);
            var copies = day
                .Where(r => r != claimedRow && KeyOf(r) == claimedKey)
                .ToList();
            if (copies.Count > 0)
            {
                swaps.Add((windows[0], claimedRow, copies));
            }
        }

        if (swaps.Count > 0)
        {
            var referenced = await ReferencedDayRowIdsAsync(
                [.. swaps.SelectMany(s => s.Copies.Append(s.Claimed)).Select(r => r.BulkRunScheduleId)]);
            foreach (var (window, claimedRow, copies) in swaps)
            {
                if (referenced.Contains(claimedRow.BulkRunScheduleId))
                {
                    continue;
                }

                var keep = copies
                    .Where(r => referenced.Contains(r.BulkRunScheduleId))
                    .OrderBy(r => r.BulkRunScheduleId)
                    .FirstOrDefault();
                if (keep != null)
                {
                    window.Id = keep.BulkRunScheduleId;
                }
            }
        }

        var conflictingDays = new List<short>();
        var conflictDetails = new List<string>();
        foreach (var day in existing
                     .Where(r => r.StartTime != null)
                     .GroupBy(r => r.DayOfWeek)
                     .Where(g => g.Count() > 1)
                     .OrderBy(g => g.Key))
        {
            var kept = day.Where(Claimed).OrderBy(r => r.BulkRunScheduleId).ToList();
            if (kept.Count == 0)
            {
                // UC #1206 (b) F4: an unticked weekday. Its rows are all
                // dropped, which is only safe when they are copies of one
                // run; the screen showed one of them, so a row that books
                // differently is one the operator never saw. Refused like D4.
                // Not when the operator saw both rows in the picker first.
                if (!pickedDays.Contains(day.Key)
                    && day.Select(KeyOf).Distinct(StringComparer.Ordinal).Count() > 1)
                {
                    conflictingDays.Add(day.Key);
                    conflictDetails.Add(
                        $"{WeekdayName(day.Key)}: rows "
                        + JoinWithAnd([.. day.Select(r => r.BulkRunScheduleId).Order().Select(id => id.ToString())])
                        + " book differently.");
                }

                continue;
            }

            if (pickedDays.Contains(day.Key))
            {
                // UC #1206 retest: the operator chose this weekday's row.
                continue;
            }

            var keptKeys = kept.Select(KeyOf).ToHashSet(StringComparer.Ordinal);
            var differing = day
                .Where(r => !Claimed(r) && !keptKeys.Contains(KeyOf(r)))
                .Select(r => r.BulkRunScheduleId)
                .OrderBy(id => id)
                .ToList();
            if (differing.Count > 0)
            {
                conflictingDays.Add(day.Key);
                conflictDetails.Add(
                    $"{WeekdayName(day.Key)}: this screen shows "
                    + JoinWithAnd([.. kept.Select(r => $"row {r.BulkRunScheduleId}")])
                    + "; " + JoinWithAnd([.. differing.Select(id => $"row {id}")])
                    + (differing.Count == 1 ? " books" : " book") + " differently.");
            }
        }

        if (conflictingDays.Count > 0)
        {
            // UC #1206 retest D1 / D2: same refusal and same words for every
            // caller; the exception also carries the row sets, which
            // ScheduleSaveRefusal puts in the 400 body for the modal's picker.
            throw new ScheduleDuplicateDayRowsException(
                $"Schedule #{header.ScheduleId} has more than one live day row for "
                + JoinWithAnd([.. conflictingDays.Select(WeekdayName)])
                + ", and those rows book differently. "
                + string.Join(" ", conflictDetails)
                + " This screen shows only one row per day and cannot choose between them. "
                + "Nothing was saved. Ask support to merge the duplicate rows first.",
                await Conflict());
        }

        // M4 / B4 (2026-11-10): refuse to flatten days whose delivery zones
        // differ. Phase 2 of UpsertAsync writes req.Zones onto every day row,
        // and the modal fills req.Zones from one day's set, so a save that
        // only changed the description used to give every day Monday's zones.
        // Compared over the live rows the request keeps: a day being dropped
        // is blanked anyway, so its zones do not matter. Zones are never
        // merged across days; the operator either picks one set for all days
        // (ApplyZonesToAllDays) or leaves Zones out and each day keeps its own.
        if (req.Zones != null && req.ApplyZonesToAllDays != true)
        {
            var keptLiveSets = BuildDayZoneSets(existing
                .Where(r => r.StartTime != null && req.DayWindows.Any(w =>
                    (w.Id.HasValue && w.Id.Value == r.BulkRunScheduleId) ||
                    (!w.Id.HasValue && w.DayOfWeek == r.DayOfWeek)))
                .Select(r => (r.BulkRunScheduleId, (int)r.DayOfWeek,
                    zonesByDayRow.TryGetValue(r.BulkRunScheduleId, out var zs)
                        ? (IEnumerable<BulkZoneSchedule>)zs
                        : [])));
            if (ZoneSetsDiffer(keptLiveSets))
            {
                throw new InvalidOperationException(
                    "The days of this schedule have different delivery zones ("
                    + DescribeDayZoneSets(keptLiveSets)
                    + "). Saving these zones would give every day the same set. Nothing was saved. "
                    + "Tick 'Apply this zone set to all days' to do that on purpose, or leave the zones unchanged.");
            }
        }

        // Sync day-window rows.
        var incomingIds = new HashSet<int>(req.DayWindows.Where(w => w.Id.HasValue).Select(w => w.Id!.Value));
        var droppedRows = existing
            .Where(row => !req.DayWindows.Any(w =>
                (w.Id.HasValue && w.Id.Value == row.BulkRunScheduleId) ||
                (!w.Id.HasValue && w.DayOfWeek == row.DayOfWeek)))
            .ToList();
        var referencedDropped = await ReferencedDayRowIdsAsync(
            [.. droppedRows.Select(r => r.BulkRunScheduleId)]);
        foreach (var row in droppedRows)
        {
            // The zones, pickup zones and linehaul legs belong to the day and
            // go with it either way. This save owns them.
            if (zonesByDayRow.TryGetValue(row.BulkRunScheduleId, out var zs))
            {
                Context.BulkZoneSchedules.RemoveRange(zs);
            }

            if (pickupZonesByDayRow.TryGetValue(row.BulkRunScheduleId, out var pzs))
            {
                Context.BulkPickupZoneSchedules.RemoveRange(pzs);
            }

            if (linehaulsByDayRow.TryGetValue(row.BulkRunScheduleId, out var lhs))
            {
                Context.TblBulkScheduleLinehauls.RemoveRange(lhs);
            }

            if (!referencedDropped.Contains(row.BulkRunScheduleId))
            {
                // Nothing outside this save holds the id, so the row is
                // deleted (2026-11-11). Blanking it instead broke Bulk Import
                // on Urgent prod: uspScheduleConvert counted a blanked row as
                // a day (until 20261217120100), refused with
                // WindowVariesByDay, the schedule kept
                // no detail row, and dbo.tblBulkRunSchedule then emits the
                // blank row with NULL StartTime / Region, which
                // ClientService.GetSettings cannot map (500 on every upload,
                // schedules 2920 / 2921). With the row gone the remaining
                // days agree and the convert goes through. UpsertAsync does
                // the delete, once the children above are gone.
                rowsToDelete.Add(row);
            }
            else
            {
                // The id is still held elsewhere (a shop window, a route, a
                // job or a booking), so the row is NOT deleted: the booking
                // procedures pack it into a quote and jobs price through it,
                // which makes the id a live external contract. The payload
                // is cleared here and the key columns kept; a row with no
                // window is not bookable.
                //
                // While the schedule has no detail row,
                // 20261111150000_CompatView_HideBlankOldShapeDayRows keeps
                // the blanked row out of the view. The convert step below
                // then skips it (20261217120100_ScheduleConvert_SkipBlankDayRows,
                // UC #1209), so its weekday bit stays 0 in the detail row's
                // mask and the view keeps leaving the day out once the
                // schedule has collapsed. Without that migration the
                // procedure counted the blank row as a day and refused with
                // WindowVariesByDay, leaving the schedule one row per day.
                // A blanked row that shares its weekday with a live row is
                // not skipped, so that case still refuses (DuplicateDay).
                // A skipped blank row is also left out of the convert's
                // ShopWindow check; the row is already emptied here and
                // hidden by the view, so nothing can book through it.
                ClearDayRowPayload(row);
            }
            existing.Remove(row);
        }

        // Weekday zones (2026-11-12): the day an added weekday copies its
        // zones from. Picked now, before the loop below rewrites the rows: a
        // live row the request keeps, Monday first, else the earliest weekday.
        // When the existing days share one set this is that set; when they
        // differ it is Monday's (or the first day's). A dropped live row is
        // the fallback when the save keeps none, e.g. Mon moved to Tue.
        var zoneSource = existing.Where(r => r.StartTime != null)
                .OrderBy(r => r.DayOfWeek == 1 ? 0 : 1).ThenBy(r => r.DayOfWeek)
                .FirstOrDefault()
            ?? droppedRows.Where(r => r.StartTime != null)
                .OrderBy(r => r.DayOfWeek == 1 ? 0 : 1).ThenBy(r => r.DayOfWeek)
                .FirstOrDefault();

        foreach (var w in req.DayWindows)
        {
            var row = w.Id.HasValue
                ? existing.FirstOrDefault(r => r.BulkRunScheduleId == w.Id.Value)
                : existing.FirstOrDefault(r => r.DayOfWeek == w.DayOfWeek);
            // A blanked row (no window) being ticked back on had its zones
            // deleted when it was dropped, so it is an added day too. Only
            // when it really has none left, so nothing is doubled.
            if (row is { StartTime: null }
                && !zonesByDayRow.ContainsKey(row.BulkRunScheduleId)
                && !pickupZonesByDayRow.ContainsKey(row.BulkRunScheduleId))
            {
                addedRows.Add(row);
            }

            if (row == null)
            {
                row = new TblBulkRunScheduleDay
                {
                    Name = name,
                    // Legacy ClientId column on the day row: keep writing it
                    // per brief §5 so anything still reading it (Client
                    // Manager ScheduleService.GetByClient, booking
                    // ScheduleService.GetRecurringScheduleIds, legacy SPs)
                    // keeps working on newly-created rows. Stops once
                    // nothing reads it. Steve's 2026-09-09 regression
                    // review Finding 6.
                    ClientId = header.LegacyClientId,
                    // F8 preservation: 10000 is the default for freshly-inserted
                    // day rows only. MaxJobs is deliberately NOT on
                    // ScheduleGroupUpsertRequest and ApplyGroupTemplateToRow
                    // does NOT touch it, so existing rows keep whatever
                    // MaxJobs the operator set through the day-level UI.
                    // Do not add MaxJobs to the request DTO or the template
                    // without gating "req.MaxJobs > 0 ? req.MaxJobs : row.MaxJobs"
                    // on the existing-row branch, or you will clobber real
                    // operator values on save (Steve 2026-09-20 F8).
                    MaxJobs = 10000,
                    Header = header // EF wires ScheduleId on save
                };
                Context.TblBulkRunScheduleDays.Add(row);
                existing.Add(row);
                addedRows.Add(row);
            }
            else if (!string.Equals(row.Name, name, StringComparison.Ordinal))
            {
                // Header rename cascades to day rows so the legacy Name
                // column stays in sync with the header's canonical value.
                row.Name = name;
            }
            ApplyGroupTemplateToRow(row, req);
            row.DayOfWeek = w.DayOfWeek;
            row.StartTime = ParseTime(w.StartTime);
            row.EndTime = ParseTime(w.EndTime);
            // Spec 2026-12-09 M6: Collection end and pickup time mode on the
            // base day. Both optional; null clears them.
            row.PickupWindowEnd = ParseNullableTime(w.PickupWindowEnd);
            row.PickupTimeMode = NormalisePickupTimeMode(w.PickupTimeMode);
            // F11 Phase C (Steve 2026-09-24): absolute cutoff pair is the
            // canonical shape. Legacy CutoffHours is still written so the
            // list-card summary + any tenant SP not yet on Phase B fall
            // through to a valid integer offset. DeriveLegacyCutoffHours
            // produces the same offset the adhoc back-fill script uses.
            //
            // The guard has to see an hours-only day's hours as they were
            // stored. Having no pair before the save is what separates an
            // hours-only row from an operator clearing a pair.
            //
            // Hours-only rows keep their hours (Steve 5 Nov, Kevin 6 Nov): the
            // request has no hours field and the modal sends no pair for such a
            // row, so deriving here wrote 0 and silently moved the booking
            // cutoff to the run's start time (UTL_/DD_fncJob_
            // GetClientAvailableBulkRunSchedule use StartTime - CutoffHours
            // when the pair is unset). The derive only runs when the row had a
            // pair or the request sends one.
            var hoursOnlyBefore = row.CutoffDay == null && row.CutoffTime == null && row.CutoffHours.HasValue
                ? row.CutoffHours
                : null;
            row.CutoffDay = w.CutoffDay.HasValue ? (byte?)w.CutoffDay.Value : null;
            row.CutoffTime = ParseNullableTime(w.CutoffTime);
            row.CutoffHours = hoursOnlyBefore.HasValue && row.CutoffDay == null && row.CutoffTime == null
                ? hoursOnlyBefore
                : DeriveLegacyCutoffHours(row.CutoffDay, row.CutoffTime, row.DayOfWeek, row.StartTime);
            guardDays.Add(new ScheduleConvertGuard.Day(
                row.DayOfWeek, row.CutoffDay, row.CutoffTime, row.CutoffHours));
        }

        // Zones + linehauls apply to every row in the group.
        //
        // F7 preservation (Steve 2026-09-20): only remove-and-re-add when the
        // caller declared explicit intent by sending a non-null collection.
        // A null Zones / Linehauls on the request means "leave alone" and we
        // must NOT touch the existing rows. Sending an empty array [] IS
        // explicit intent to clear. Prior behaviour treated null and []
        // the same and wiped live zone / linehaul rows on any save that
        // did not repopulate them (e.g. the operator edits a non-zone field
        // and the frontend omits Zones from the payload).
        // Removals can be issued now; the inserts need day-row ids, so they
        // are deferred to after the first save. A row created in this same
        // call has BulkRunScheduleId = 0 until then.
        foreach (var row in existing)
        {
            if (req.Zones != null && zonesByDayRow.TryGetValue(row.BulkRunScheduleId, out var zs))
            {
                Context.BulkZoneSchedules.RemoveRange(zs);
            }

            if (req.PickupZones != null && pickupZonesByDayRow.TryGetValue(row.BulkRunScheduleId, out var pzs))
            {
                Context.BulkPickupZoneSchedules.RemoveRange(pzs);
            }

            if (req.Linehauls != null && linehaulsByDayRow.TryGetValue(row.BulkRunScheduleId, out var lhs))
            {
                Context.TblBulkScheduleLinehauls.RemoveRange(lhs);
            }
        }

        // Only matters when the request leaves a zone kind alone (null). A
        // request that sends Zones / PickupZones writes them onto every row,
        // added ones included, in phase 2 of UpsertAsync.
        var seed = new AddedDayZoneSeed(
            addedRows,
            zoneSource != null && zonesByDayRow.TryGetValue(zoneSource.BulkRunScheduleId, out var srcZ)
                ? srcZ.Select(z => (z.Zone, z.Active)).ToList()
                : new List<(int, bool?)>(),
            zoneSource != null && pickupZonesByDayRow.TryGetValue(zoneSource.BulkRunScheduleId, out var srcP)
                ? srcP.Select(z => (z.Zone, z.Active)).ToList()
                : new List<(int, bool)>());
        return (existing, guardDays, seed, rowsToDelete);
    }

    /// <summary>
    /// Weekday zones (2026-11-12). Day rows a save added (new weekday, or a
    /// blanked row ticked back on) and the zone rows to give them when the
    /// request leaves zones alone. Before this an added day got no zone rows
    /// at all, so it was not bookable for any postcode until someone opened
    /// the zones editor and saved with "apply to all days".
    /// </summary>
    private sealed record AddedDayZoneSeed(
        List<TblBulkRunScheduleDay> Rows,
        List<(int Zone, bool? Active)> Zones,
        List<(int Zone, bool Active)> PickupZones);

    /// <summary>
    /// Every convert-on-save goes through here, so ScheduleConvertGuard cannot
    /// be missed. A guarded schedule comes back as an ordinary refusal: same
    /// old shape, same route to the operator as one the procedure refused.
    /// </summary>
    private async Task<ScheduleConvertResult> ConvertUnlessGuardedAsync(
        int scheduleId, IReadOnlyCollection<ScheduleConvertGuard.Day> days)
    {
        if (_converter == null)
        {
            return null;
        }

        var reason = ScheduleConvertGuard.RefusalReason(days);
        return reason != null
            ? new ScheduleConvertResult { ScheduleId = scheduleId, CanConvert = false, Reasons = reason }
            : await _converter.ConvertAsync(Context, scheduleId, commit: true, by: "RoutedOps");
    }

    /// <summary>
    /// The outcome of the last convert-on-save, for the caller that wants to
    /// tell the operator why a schedule did not collapse. Null means the
    /// convert was not attempted, which is the case on a provider with no
    /// stored procedures; it never means refused.
    /// </summary>
    private ScheduleConvertResult _lastConvert;

    /// <summary>
    /// Why the schedule saved by the most recent <see cref="UpsertAsync"/>
    /// call did not collapse onto one row, or null when it did collapse or
    /// the question does not apply.
    /// </summary>
    public string LastConvertRefusalReasons =>
        _lastConvert is { CanConvert: false } ? _lastConvert.Reasons : null;

    /// <summary>
    /// UC #1206 (b) F2. Replaces the convert's reasons when the ONLY thing
    /// stopping the collapse is a blanked day row that shares its weekday
    /// with a live row (see <see cref="ExplainedByKeptBlankRows"/>). Not a
    /// uspScheduleConvert code; convertRefusalText.ts turns it into
    /// "Saved. Thursday keeps an emptied row ...". Format:
    /// "KeptBlankRowBesideLiveDay:&lt;day&gt;;" per weekday.
    /// </summary>
    public const string KeptBlankRowReason = "KeptBlankRowBesideLiveDay";

    /// <summary>"Monday", "Monday and Tuesday", "Monday, Tuesday and Wednesday".</summary>
    public static string JoinWithAnd(IReadOnlyList<string> items) => items.Count switch
    {
        0 => "",
        1 => items[0],
        _ => string.Join(", ", items.Take(items.Count - 1)) + " and " + items[^1]
    };

    /// <summary>
    /// The day-row columns uspScheduleConvert names in PayloadVaries:&lt;column&gt;
    /// (20261217120100 step 2e), by the name it uses. CutoffDaysBefore and
    /// CutoffTime are left out because they never refuse.
    /// </summary>
    private static readonly Dictionary<string, Func<TblBulkRunScheduleDay, object>> ConvertPayloadColumns =
        new(StringComparer.Ordinal)
        {
            ["MaxJobs"] = r => r.MaxJobs,
            ["Region"] = r => r.Region,
            ["SpeedId"] = r => r.SpeedId,
            ["Description"] = r => r.Description,
            ["AutoBook"] = r => r.AutoBook,
            ["PostcodeGroupId"] = r => r.PostcodeGroupId,
            ["BookPickup"] = r => r.BookPickup,
            ["PickupDepotId"] = r => r.PickupDepotId,
            ["StorageState"] = r => r.StorageState,
            ["DeliveryState"] = r => r.DeliveryState,
            ["PickupRatingSpeed"] = r => r.PickupRatingSpeed,
            ["PickupPostcodeGroupId"] = r => r.PickupPostcodeGroupId,
            ["ParentSpeedId"] = r => r.ParentSpeedId,
            ["PickupBoxDiscount"] = r => r.PickupBoxDiscount,
            ["DropOffLocationID"] = r => r.DropOffLocationId,
            ["ApplyPickupCutoff"] = r => r.ApplyPickupCutoff,
            ["PickupCutoff"] = r => r.PickupCutoff,
            ["AutoBookScanAhead"] = r => r.AutoBookScanAhead,
            ["IsRecurringSchedule"] = r => r.IsRecurringSchedule,
        };

    /// <summary>
    /// UC #1206 (b) F2. True when every reason uspScheduleConvert gave is
    /// accounted for by blanked rows sitting beside a live row on the same
    /// weekday, which the procedure deliberately does not skip
    /// (20261217120100 lines 262-267): such a row stays in its @days, so it
    /// raises DuplicateDay for its weekday and, because its payload is NULL,
    /// WindowVariesByDay and PayloadVaries for most columns.
    ///
    /// Fails closed. It answers true only when:
    ///   - there is at least one DuplicateDay reason, and every DuplicateDay
    ///     weekday has exactly one live row, the rest blank (the view's
    ///     predicate: StartTime or Region NULL);
    ///   - every other reason is WindowVariesByDay or PayloadVaries:&lt;column&gt;
    ///     for a known column, and the live rows alone all agree on that
    ///     column, so the variance can only have come from the blank rows.
    ///   - a CutoffExceptionNotExpressible:&lt;d&gt; is accepted only when &lt;d&gt;
    ///     is one of those DuplicateDay weekdays, its live row has a cutoff,
    ///     and its blank rows have none (the blank row's NULL cutoff is what
    ///     the procedure flagged).
    /// Any other reason (ShopWindowReferenced, CutoffDayNotExpressible, a
    /// guard sentence, an unknown column) keeps the procedure's own reasons.
    ///
    /// What it does not claim: that the schedule would collapse with the blank
    /// rows gone. The procedure may run checks it skipped this time. The text
    /// it drives only says the schedule stays one row per day and books
    /// normally, which is true either way.
    /// </summary>
    public static bool ExplainedByKeptBlankRows(
        string reasons, IReadOnlyCollection<TblBulkRunScheduleDay> rows, out List<short> days)
    {
        days = [];
        if (string.IsNullOrWhiteSpace(reasons))
        {
            return false;
        }

        static bool IsLive(TblBulkRunScheduleDay r) => r.StartTime != null && r.Region != null;
        var live = rows.Where(IsLive).ToList();
        bool LiveAgree(Func<TblBulkRunScheduleDay, object> col) =>
            live.Select(col).Distinct().Count() <= 1;
        var cutoffDays = new List<short>();

        foreach (var token in reasons.Split(';', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries))
        {
            var parts = token.Split(':');
            switch (parts[0])
            {
                case "DuplicateDay" when parts.Length >= 2 && short.TryParse(parts[1], out var day):
                    var onDay = rows.Where(r => r.DayOfWeek == day).ToList();
                    if (onDay.Count(IsLive) != 1 || onDay.Count < 2)
                    {
                        return false;
                    }

                    days.Add(day);
                    break;
                case "WindowVariesByDay":
                    if (!LiveAgree(r => r.StartTime) || !LiveAgree(r => r.EndTime))
                    {
                        return false;
                    }

                    break;
                case "PayloadVaries" when parts.Length == 2
                                          && ConvertPayloadColumns.TryGetValue(parts[1], out var column):
                    if (!LiveAgree(column))
                    {
                        return false;
                    }

                    break;
                // A blank row has a NULL cutoff (ClearDayRowPayload), so the
                // procedure's section 11 names its weekday as an exception it
                // cannot store. Accepted only for that cause; checked below
                // once every DuplicateDay weekday is known.
                case "CutoffExceptionNotExpressible" when parts.Length == 2 && short.TryParse(parts[1], out var cutoffDay):
                    cutoffDays.Add(cutoffDay);
                    break;
                default:
                    return false;
            }
        }

        foreach (var day in cutoffDays)
        {
            var onDay = rows.Where(r => r.DayOfWeek == day).ToList();
            var liveRow = onDay.Where(IsLive).ToList();
            if (!days.Contains(day)
                || liveRow.Count != 1
                || (liveRow[0].CutoffDay == null && liveRow[0].CutoffTime == null)
                || onDay.Where(r => !IsLive(r)).Any(r => r.CutoffDay != null || r.CutoffTime != null))
            {
                return false;
            }
        }

        days = [.. days.Distinct().Order()];
        return days.Count > 0;
    }

    /// <summary>
    /// Blanks every payload column on a day row, leaving the key columns
    /// (Name, ClientId, ScheduleId, DayOfWeek) set.
    ///
    /// This is what a key row looks like, and it is what the row becomes
    /// when the operator un-ticks its weekday. The row survives because
    /// other tables hold its id; see the comment at the call site.
    /// </summary>
    /// <summary>
    /// Blank a day row the request no longer describes. The row is kept, not
    /// deleted, because other tables hold its id (see the caller).
    ///
    /// MaxJobs and CutoffHours are set to 0 rather than NULL, and that is not
    /// cosmetic. `dbo.tblBulkRunSchedule` is a compatibility VIEW over this
    /// table and EF maps BOTH of those columns as non-nullable `int`
    /// (TblBulkRunSchedule.Schedules.cs and BulkImportEntityExtensions.cs), so
    /// a NULL makes every read of that schedule throw SqlNullValueException
    /// out of the materialiser. It is not contained either: the list query
    /// reads the same view, so one cleared row takes the whole Schedules NEW
    /// list down with a 500 until the row is repaired by hand.
    ///
    /// The mask on the detail row normally hides a cleared row, which is why
    /// this went unnoticed: the convert runs straight after this and the view
    /// stops emitting the day. But the convert REFUSES whenever the days
    /// genuinely differ, and the caller treats a refusal as a normal answer
    /// ("the schedule stays in the old shape, still correct, still bookable").
    /// On a refusal there is no detail row, the view's `x.ScheduleId IS NULL`
    /// arm emits every day row regardless, and the cleared row surfaces with
    /// its NULLs. Found 2026-10-20 on a schedule that could not convert.
    ///
    /// 0 is the value the old table actually held for this case, not a default
    /// invented here. 20261009178200_CompatView_CutoffHoursNeverNullAfterCollapse
    /// makes exactly this argument for the collapsed arm of the same column,
    /// and DeriveLegacyCutoffHours returns 0 the moment the absolute pair is
    /// unset. The row still stops being bookable the way the caller intends,
    /// through StartTime and EndTime going NULL: MaxJobs is carried by the
    /// availability functions but never gates anything in them.
    /// </summary>
    private static void ClearDayRowPayload(TblBulkRunScheduleDay row)
    {
        row.StartTime = null;
        row.EndTime = null;
        row.PickupWindowEnd = null;
        row.PickupTimeMode = null;
        row.MaxJobs = 0;
        row.Region = null;
        row.SpeedId = null;
        row.CutoffHours = 0;
        row.CutoffDay = null;
        row.CutoffTime = null;
        row.Description = null;
        row.AutoBook = null;
        row.PostcodeGroupId = null;
        row.BookPickup = null;
        row.PickupDepotId = null;
        row.StorageState = null;
        row.DeliveryState = null;
        row.PickupRatingSpeed = null;
        row.PickupPostcodeGroupId = null;
        row.ParentSpeedId = null;
        row.PickupBoxDiscount = null;
        row.DropOffLocationId = null;
        row.ApplyPickupCutoff = null;
        row.PickupCutoff = null;
        row.AutoBookScanAhead = null;
        row.IsRecurringSchedule = null;
    }

    /// <summary>
    /// Which of the given day-row ids something outside the schedule save still
    /// holds: a shop window or route (foreign keys on tblBulkRunScheduleDay),
    /// or a job or booking (ScheduleID, no foreign key). Zones, pickup zones
    /// and linehaul legs are not checked because the save removes them itself.
    ///
    /// tblRouteSchedule cascades on delete, so missing it here would silently
    /// unlink a route; ShopWindow does not cascade and would fail the save.
    /// Both are SQL Server only (neither is an entity in this model), so the
    /// Sqlite harness checks the job tables it can see and treats the rest as
    /// unreferenced.
    ///
    /// If the check itself fails (Urgent prod 18 Nov: no SELECT on
    /// dbo.ShopWindow, a bare 500), the save is refused with
    /// ScheduleReferenceCheckUnavailableException. It must never fall back to
    /// "nothing references it": that would delete a row a route still holds.
    /// </summary>
    private async Task<HashSet<int>> ReferencedDayRowIdsAsync(IReadOnlyCollection<int> dayRowIds)
    {
        var ids = dayRowIds.Where(id => id > 0).Distinct().ToList();
        if (ids.Count == 0)
        {
            return [];
        }

        try
        {
            return await QueryReferencedDayRowIdsAsync(ids);
        }
        // Every failure of the check is "could not check", not only a
        // DbException: a pool timeout is an InvalidOperationException and a
        // command timeout can be a TimeoutException (review m1). A cancelled
        // request is the caller going away, so it stays a cancellation.
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            var messageId = Guid.NewGuid();
            _logger.LogError(ex,
                "Day-row reference check failed ({MessageId}) for day rows {DayRowIds}; save refused",
                messageId, ids);
            throw new ScheduleReferenceCheckUnavailableException(messageId, ex);
        }
    }

    private async Task<HashSet<int>> QueryReferencedDayRowIdsAsync(List<int> ids)
    {
        var isSqlServer = Context.Database.ProviderName?
            .Contains("SqlServer", StringComparison.OrdinalIgnoreCase) == true;
        if (isSqlServer)
        {
            // Integer ids only, so the literal list cannot inject anything.
            // One plain IN lookup per table, UNIONed: the OR'ed correlated
            // EXISTS form took 10.4 s on Urgent prod (2026-11-11) because
            // tblBulkJob (606k) and tucJobArchive (1.87M) have no ScheduleID
            // index and the OR forced a scan per id; this shape took about
            // 0.65 s for the same ids.
            var list = string.Join(",", ids);
            var sql = $"""
                SELECT ScheduleId AS Value FROM dbo.ShopWindow       WHERE ScheduleId IN ({list})
                UNION SELECT ScheduleId FROM dbo.tblRouteSchedule WHERE ScheduleId IN ({list})
                UNION SELECT ScheduleID FROM dbo.tblBulkJob       WHERE ScheduleID IN ({list})
                UNION SELECT ScheduleID FROM dbo.tucJob           WHERE ScheduleID IN ({list})
                UNION SELECT ScheduleID FROM dbo.tucJobArchive    WHERE ScheduleID IN ({list})
                UNION SELECT ScheduleID FROM dbo.tucJobBooking    WHERE ScheduleID IN ({list})
                """;
            return [.. await Context.Database.SqlQueryRaw<int>(sql).ToListAsync()];
        }

        var held = new HashSet<int>();
        held.UnionWith(await Context.TblBulkJobs
            .Where(j => j.ScheduleId != null && ids.Contains(j.ScheduleId.Value))
            .Select(j => j.ScheduleId!.Value).ToListAsync());
        held.UnionWith(await Context.TucJobs
            .Where(j => j.ScheduleId != null && ids.Contains(j.ScheduleId.Value))
            .Select(j => j.ScheduleId!.Value).ToListAsync());
        held.UnionWith(await Context.TucJobBookings
            .Where(j => j.ScheduleId != null && ids.Contains(j.ScheduleId.Value))
            .Select(j => j.ScheduleId!.Value).ToListAsync());
        return held;
    }

    /// <summary>Day-row weekday (1 = Monday ... 7 = Sunday) as a word, for
    /// operator-facing messages.</summary>
    private static string WeekdayName(short dayOfWeek) => dayOfWeek switch
    {
        1 => "Monday", 2 => "Tuesday", 3 => "Wednesday", 4 => "Thursday",
        5 => "Friday", 6 => "Saturday", 7 => "Sunday",
        _ => $"day {dayOfWeek}"
    };

    // ─── UC #1206 retest: picking which duplicate day rows to keep ───

    /// <summary>
    /// D4. The pick the modal sent, checked against the rows as they are.
    /// Refuses (nothing is written, the caller's transaction rolls back) when
    /// the rows changed since the list was made (token), a picked id is not a
    /// live row of this schedule, a weekday has more or fewer than one pick,
    /// a picked row is not the one the save keeps, the kept rows are not one
    /// set, the set does not cover every day of the schedule (D5), or a row
    /// the pick drops is still in use (D7). Returns the weekdays it settled.
    /// </summary>
    private async Task<HashSet<short>> ValidateRowPickAsync(
        BulkRunScheduleHeader header, ScheduleGroupUpsertRequest req, DuplicateDayRowPickRequest pick,
        List<TblBulkRunScheduleDay> liveRows, Func<TblBulkRunScheduleDay, bool> claimed,
        Func<TblBulkRunScheduleDay, string> keyOf, Func<TblBulkRunScheduleDay, string> templateKeyOf,
        Func<Task<DuplicateDayRowConflictDto>> conflict)
    {
        const string nothingSaved = " Nothing was saved.";
        // Every refusal carries the current sets, so the modal can offer the
        // choice again instead of leaving only the message.
        async Task<ScheduleDuplicateDayRowsException> Refusal(string message) => new(message, await conflict());

        if (!string.Equals(pick.Token, RowSetToken(liveRows, keyOf), StringComparison.Ordinal))
        {
            throw await Refusal(
                $"The day rows of schedule #{header.ScheduleId} changed since the choice was shown, so it no "
                + "longer matches them." + nothingSaved + " Pick again from the updated list.");
        }

        var picked = new List<TblBulkRunScheduleDay>();
        foreach (var id in pick.RowIds.Distinct())
        {
            var row = liveRows.FirstOrDefault(r => r.BulkRunScheduleId == id)
                ?? throw await Refusal(
                    $"The choice names row {id}, which is not a live day row of schedule #{header.ScheduleId}."
                    + nothingSaved);
            // The picker names a row for every day of the set. A day unticked
            // after the pick has no window at all, which is fine.
            if (!claimed(row) && req.DayWindows.Any(w => w.DayOfWeek == row.DayOfWeek))
            {
                throw await Refusal(
                    $"The choice keeps {WeekdayName(row.DayOfWeek)} row {id}, but the save does not." + nothingSaved);
            }

            picked.Add(row);
        }

        foreach (var day in picked.GroupBy(r => r.DayOfWeek).Where(g => g.Count() > 1))
        {
            throw await Refusal(
                $"The choice keeps more than one row for {WeekdayName(day.Key)}." + nothingSaved);
        }

        var pickedDays = picked.Select(r => r.DayOfWeek).ToHashSet();
        var unpicked = liveRows
            .GroupBy(r => r.DayOfWeek)
            .Where(g => g.Select(keyOf).Distinct(StringComparer.Ordinal).Count() > 1
                        && req.DayWindows.Any(w => w.DayOfWeek == g.Key)
                        && !pickedDays.Contains(g.Key))
            .Select(g => g.Key)
            .Order()
            .ToList();
        if (unpicked.Count > 0)
        {
            throw await Refusal(
                "The choice picks no row for " + JoinWithAnd([.. unpicked.Select(WeekdayName)]) + "." + nothingSaved);
        }

        // One whole set (D3): every live row the save keeps has the same
        // schedule-wide settings, and that set has a row on every weekday
        // the schedule runs (D5), even one this save unticks.
        var keptKeys = liveRows.Where(claimed).Select(templateKeyOf).Distinct(StringComparer.Ordinal).ToList();
        if (keptKeys.Count > 1)
        {
            throw await Refusal(
                "The rows chosen come from different sets, and this screen saves one set onto every day. "
                + "Pick one whole set." + nothingSaved);
        }

        if (keptKeys.Count == 1)
        {
            var missing = liveRows.Select(r => r.DayOfWeek).Distinct()
                .Where(d => !liveRows.Any(r => r.DayOfWeek == d
                    && string.Equals(templateKeyOf(r), keptKeys[0], StringComparison.Ordinal)))
                .Order()
                .ToList();
            if (missing.Count > 0)
            {
                throw await Refusal(
                    "The set chosen has no row for " + JoinWithAnd([.. missing.Select(WeekdayName)])
                    + ", so it cannot be used for the whole schedule." + nothingSaved);
            }
        }

        // D7: a pick must not drop a row that still books or shows something
        // from today on. Only rows that book differently from the row kept on
        // their weekday; identical copies keep today's merge (D3 of #1206 b).
        var dropping = liveRows
            .Where(r => pickedDays.Contains(r.DayOfWeek) && !claimed(r)
                        && !string.Equals(keyOf(r),
                            keyOf(picked.Single(p => p.DayOfWeek == r.DayOfWeek)), StringComparison.Ordinal))
            .OrderBy(r => r.DayOfWeek).ThenBy(r => r.BulkRunScheduleId)
            .ToList();
        var holders = await FutureHoldersAsync(
            [.. dropping.Select(r => r.BulkRunScheduleId)], TimeZoneUtility.GetTenantToday(httpContextAccessor));
        var held = dropping
            .Where(r => holders.ContainsKey(r.BulkRunScheduleId))
            .Select(r => $"{WeekdayName(r.DayOfWeek)} row {r.BulkRunScheduleId}, which is still used by "
                         + JoinWithAnd(holders[r.BulkRunScheduleId]))
            .ToList();
        if (held.Count > 0)
        {
            throw await Refusal(
                "This choice would drop " + JoinWithAnd(held) + "." + nothingSaved
                + " Pick the set that keeps that row, or move what still uses it first.");
        }

        return pickedDays;
    }

    /// <summary>D4: a fingerprint of every live day row of the schedule, by
    /// id and booking payload. Any change to a row, a new row or a removed
    /// row changes it.</summary>
    private static string RowSetToken(IEnumerable<TblBulkRunScheduleDay> liveRows,
        Func<TblBulkRunScheduleDay, string> keyOf) =>
        Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(System.Text.Encoding.UTF8.GetBytes(
            string.Join("\n", liveRows.OrderBy(r => r.BulkRunScheduleId)
                .Select(r => $"{r.BulkRunScheduleId}={keyOf(r)}")))));

    /// <summary>
    /// D7. What still uses each day row from today on, in words: a job in
    /// tblBulkJob that is not void and books today (tenant-local) or later,
    /// a shop delivery window, a route, a recurring booking. Past and void
    /// jobs do not count; those rows go through the drop path, which blanks
    /// rather than deletes a row anything still points at.
    /// </summary>
    private async Task<Dictionary<int, List<string>>> FutureHoldersAsync(IReadOnlyCollection<int> dayRowIds, DateTime today)
    {
        var ids = dayRowIds.Where(id => id > 0).Distinct().ToList();
        if (ids.Count == 0)
        {
            return [];
        }

        List<(int Id, string Kind)> found;
        try
        {
            found = await QueryFutureHoldersAsync(ids, today);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            var messageId = Guid.NewGuid();
            _logger.LogError(ex,
                "Day-row holder check failed ({MessageId}) for day rows {DayRowIds}; save refused",
                messageId, ids);
            throw new ScheduleReferenceCheckUnavailableException(messageId, ex);
        }

        static string Words(string kind) => kind switch
        {
            "bulkjob" => "a booked job dated today or later",
            "shopwindow" => "a shop delivery window",
            "route" => "a route",
            _ => "a recurring booking"
        };
        return found
            .GroupBy(f => f.Id)
            .ToDictionary(g => g.Key, g => g.Select(f => f.Kind).Distinct().Order(StringComparer.Ordinal)
                .Select(Words).ToList());
    }

    private sealed class DayRowHolder
    {
        public int Id { get; set; }
        public string Kind { get; set; } = "";
    }

    private async Task<List<(int Id, string Kind)>> QueryFutureHoldersAsync(List<int> ids, DateTime today)
    {
        var isSqlServer = Context.Database.ProviderName?
            .Contains("SqlServer", StringComparison.OrdinalIgnoreCase) == true;
        if (isSqlServer)
        {
            // Integer ids only, so the literal list cannot inject anything;
            // the date is a parameter. Same IN-per-table shape as
            // QueryReferencedDayRowIdsAsync, for the same reason.
            var list = string.Join(",", ids);
            var sql = $$"""
                SELECT ScheduleId AS Id, 'shopwindow' AS Kind FROM dbo.ShopWindow WHERE ScheduleId IN ({{list}})
                UNION SELECT ScheduleId, 'route' FROM dbo.tblRouteSchedule WHERE ScheduleId IN ({{list}})
                UNION SELECT ScheduleID, 'bulkjob' FROM dbo.tblBulkJob
                      WHERE ScheduleID IN ({{list}}) AND Void = 0 AND BookDate >= {0}
                UNION SELECT ScheduleID, 'booking' FROM dbo.tucJobBooking WHERE ScheduleID IN ({{list}})
                """;
            return [.. (await Context.Database.SqlQueryRaw<DayRowHolder>(sql, today).ToListAsync())
                .Select(h => (h.Id, h.Kind))];
        }

        // SQLite (tests): EF for the mapped tables; ShopWindow is not in the
        // model, so it and tblRouteSchedule are read by name when present.
        var found = new List<(int, string)>();
        found.AddRange((await Context.TblBulkJobs
                .Where(j => j.ScheduleId != null && ids.Contains(j.ScheduleId.Value) && !j.Void && j.BookDate >= today)
                .Select(j => j.ScheduleId!.Value).ToListAsync())
            .Select(id => (id, "bulkjob")));
        found.AddRange((await Context.TucJobBookings
                .Where(b => b.ScheduleId != null && ids.Contains(b.ScheduleId.Value))
                .Select(b => b.ScheduleId!.Value).ToListAsync())
            .Select(id => (id, "booking")));
        var list2 = string.Join(",", ids);
        foreach (var (table, kind) in new[] { ("ShopWindow", "shopwindow"), ("tblRouteSchedule", "route") })
        {
            var exists = await Context.Database.SqlQueryRaw<int>(
                $"SELECT COUNT(*) AS Value FROM sqlite_master WHERE type = 'table' AND name = '{table}'").SingleAsync();
            if (exists > 0)
            {
                found.AddRange((await Context.Database.SqlQueryRaw<int>(
                        $"SELECT ScheduleId AS Value FROM {table} WHERE ScheduleId IN ({list2})").ToListAsync())
                    .Select(id => (id, kind)));
            }
        }

        return found;
    }

    private sealed class DayRowLastJob
    {
        public int Id { get; set; }
        public DateTime? LastDate { get; set; }
    }

    /// <summary>D2: the latest date of a job booked on each day row, from
    /// tblBulkJob (not void), tucJob and tucJobArchive (not void). Shown in
    /// the picker so the operator can tell which rows are really in use.</summary>
    private async Task<Dictionary<int, DateTime>> LastJobDatesAsync(List<int> ids)
    {
        if (ids.Count == 0)
        {
            return [];
        }

        List<(int Id, DateTime Date)> dates;
        try
        {
            var isSqlServer = Context.Database.ProviderName?
                .Contains("SqlServer", StringComparison.OrdinalIgnoreCase) == true;
            if (isSqlServer)
            {
                var list = string.Join(",", ids);
                var sql = $"""
                    SELECT ScheduleID AS Id, MAX(BookDate) AS LastDate FROM dbo.tblBulkJob
                           WHERE Void = 0 AND ScheduleID IN ({list}) GROUP BY ScheduleID
                    UNION ALL SELECT ScheduleID, MAX(ucjbDate) FROM dbo.tucJob
                           WHERE ucjbVoid = 0 AND ScheduleID IN ({list}) GROUP BY ScheduleID
                    UNION ALL SELECT ScheduleID, MAX(ucjbDate) FROM dbo.tucJobArchive
                           WHERE ucjbVoid = 0 AND ScheduleID IN ({list}) GROUP BY ScheduleID
                    """;
                dates = [.. (await Context.Database.SqlQueryRaw<DayRowLastJob>(sql).ToListAsync())
                    .Where(d => d.LastDate.HasValue)
                    .Select(d => (d.Id, d.LastDate!.Value))];
            }
            else
            {
                // SQLite (tests): the archive entity does not map ScheduleID,
                // the same gap QueryReferencedDayRowIdsAsync has there.
                dates = [];
                dates.AddRange((await Context.TblBulkJobs
                        .Where(j => j.ScheduleId != null && ids.Contains(j.ScheduleId.Value) && !j.Void)
                        .Select(j => new { Id = j.ScheduleId!.Value, j.BookDate }).ToListAsync())
                    .Select(j => (j.Id, j.BookDate)));
                dates.AddRange((await Context.TucJobs
                        .Where(j => j.ScheduleId != null && ids.Contains(j.ScheduleId.Value) && !j.UcjbVoid)
                        .Select(j => new { Id = j.ScheduleId!.Value, j.UcjbDate }).ToListAsync())
                    .Select(j => (j.Id, j.UcjbDate)));
            }
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            var messageId = Guid.NewGuid();
            _logger.LogError(ex,
                "Day-row last-job lookup failed ({MessageId}) for day rows {DayRowIds}; save refused",
                messageId, ids);
            throw new ScheduleReferenceCheckUnavailableException(messageId, ex);
        }

        return dates.GroupBy(d => d.Id).ToDictionary(g => g.Key, g => g.Max(d => d.Date));
    }

    /// <summary>
    /// D2 / D5. The live rows of the schedule grouped into sets by what the
    /// form edits once for the whole schedule (DayRowTemplateKey), with what
    /// differs between the sets, what differs between the rows of each
    /// weekday, each row's last job date, and for a set that covers every
    /// day the detail the form reloads from.
    /// </summary>
    private async Task<DuplicateDayRowConflictDto> BuildDuplicateDayRowConflictAsync(
        BulkRunScheduleHeader header, List<TblBulkRunScheduleDay> liveRows,
        Func<TblBulkRunScheduleDay, string> keyOf, Func<TblBulkRunScheduleDay, string> templateKeyOf,
        Dictionary<int, List<BulkZoneSchedule>> zonesByDayRow,
        Dictionary<int, List<BulkPickupZoneSchedule>> pickupZonesByDayRow,
        Dictionary<int, List<TblBulkScheduleLinehaul>> linehaulsByDayRow)
    {
        var depotNames = await Context.TblBulkRegions.AsNoTracking()
            .ToDictionaryAsync(r => r.BulkRegionId, r => r.Name);
        var speedNames = await Context.TucJobTypes.AsNoTracking()
            .ToDictionaryAsync(t => t.UcjtId, t => t.UcjtName);
        var lastJobs = await LastJobDatesAsync([.. liveRows.Select(r => r.BulkRunScheduleId)]);

        var liveDays = liveRows.Select(r => r.DayOfWeek).Distinct().Order().ToList();
        var conflictDays = liveRows.GroupBy(r => r.DayOfWeek)
            .Where(g => g.Select(keyOf).Distinct(StringComparer.Ordinal).Count() > 1)
            .Select(g => g.Key).Order().ToList();
        var groups = liveRows.GroupBy(templateKeyOf, StringComparer.Ordinal)
            .Select(g => g.OrderBy(r => r.DayOfWeek).ThenBy(r => r.BulkRunScheduleId).ToList())
            .OrderBy(g => g.Min(r => r.BulkRunScheduleId))
            .ToList();

        var templates = groups.Select(g => TemplateFields(g[0],
                zonesByDayRow.GetValueOrDefault(g[0].BulkRunScheduleId) ?? [],
                pickupZonesByDayRow.GetValueOrDefault(g[0].BulkRunScheduleId) ?? [],
                linehaulsByDayRow.GetValueOrDefault(g[0].BulkRunScheduleId) ?? [],
                depotNames, speedNames))
            .ToList();
        var differingFields = templates.SelectMany(t => t.Keys).Distinct()
            .Where(f => templates.Select(t => t.GetValueOrDefault(f) ?? "none").Distinct().Count() > 1)
            .ToList();

        var dayFields = liveRows.ToDictionary(r => r.BulkRunScheduleId, DayFields);
        var differingDayFields = liveRows.GroupBy(r => r.DayOfWeek).ToDictionary(g => g.Key,
            g => dayFields[g.First().BulkRunScheduleId].Keys
                .Where(f => g.Select(r => dayFields[r.BulkRunScheduleId][f]).Distinct().Count() > 1)
                .ToList());

        var sets = new List<DuplicateDayRowSetDto>();
        for (var i = 0; i < groups.Count; i++)
        {
            var g = groups[i];
            var missing = liveDays.Where(d => g.All(r => r.DayOfWeek != d)).ToList();
            var covers = missing.Count == 0;
            sets.Add(new DuplicateDayRowSetDto(
                i + 1,
                [.. g.Select(r => new DuplicateDayRowDto(
                    r.BulkRunScheduleId, r.DayOfWeek, lastJobs.TryGetValue(r.BulkRunScheduleId, out var d) ? d : null,
                    [.. differingDayFields[r.DayOfWeek]
                        .Select(f => new DuplicateDayRowFieldDto(f, dayFields[r.BulkRunScheduleId][f]))]))],
                covers,
                covers ? null : "Has no row for " + JoinWithAnd([.. missing.Select(WeekdayName)])
                                + ", so it cannot be used for the whole schedule.",
                [.. differingFields.Select(f => new DuplicateDayRowFieldDto(f, templates[i].GetValueOrDefault(f) ?? "none"))],
                covers ? await GetDetailByHeaderAsync(header, [.. g.Select(r => r.BulkRunScheduleId)]) : null));
        }

        return new DuplicateDayRowConflictDto(
            header.ScheduleId, RowSetToken(liveRows, keyOf), conflictDays, groups.Count == 1, sets);
    }

    private static string Show(object? v) => v switch
    {
        null => "none",
        TimeSpan t => t.ToString(@"hh\:mm"),
        decimal m => m.ToString(System.Globalization.CultureInfo.InvariantCulture),
        bool b => b ? "yes" : "no",
        _ => Convert.ToString(v, System.Globalization.CultureInfo.InvariantCulture) ?? "none"
    };

    /// <summary>The per-day fields the form edits on each weekday (D5).</summary>
    private static Dictionary<string, string> DayFields(TblBulkRunScheduleDay r) => new(StringComparer.Ordinal)
    {
        ["Start"] = Show(r.StartTime),
        ["End"] = Show(r.EndTime),
        ["Cutoff day"] = r.CutoffDay.HasValue ? WeekdayName(r.CutoffDay.Value) : "none",
        ["Cutoff time"] = Show(r.CutoffTime),
        ["Cutoff hours"] = Show(r.CutoffHours),
        ["Collection end"] = Show(r.PickupWindowEnd),
        ["Pickup time mode"] = Show(r.PickupTimeMode),
    };

    /// <summary>The schedule-wide fields of one row, by label, for the
    /// differences list (D2). Legs by position, each attribute on its own so
    /// only the one that differs (e.g. Amount) is shown.</summary>
    private static Dictionary<string, string> TemplateFields(TblBulkRunScheduleDay r,
        IEnumerable<BulkZoneSchedule> zones, IEnumerable<BulkPickupZoneSchedule> pickupZones,
        IEnumerable<TblBulkScheduleLinehaul> legs,
        Dictionary<int, string> depotNames, Dictionary<int, string> speedNames)
    {
        string Depot(int? id) => id.HasValue
            ? (depotNames.TryGetValue(id.Value, out var n) ? $"{n} (#{id})" : $"#{id}") : "none";
        string Speed(int? id) => id.HasValue
            ? (speedNames.TryGetValue(id.Value, out var n) ? $"{n} (#{id})" : $"#{id}") : "none";
        var f = new Dictionary<string, string>(StringComparer.Ordinal)
        {
            ["Region"] = Depot(r.Region),
            ["Speed"] = Speed(r.SpeedId),
            ["Parent speed"] = Speed(r.ParentSpeedId),
            ["Max jobs"] = Show(r.MaxJobs),
            ["Book pickup"] = Show(r.BookPickup),
            ["Apply pickup cutoff"] = Show(r.ApplyPickupCutoff),
            ["Pickup cutoff"] = Show(r.PickupCutoff),
            ["Delivery zone group"] = Show(r.PostcodeGroupId),
            ["Sender area (collection zone group)"] = Show(r.PickupPostcodeGroupId),
            ["Pickup depot"] = Depot(r.PickupDepotId),
            ["Pickup rating speed"] = Speed(r.PickupRatingSpeed),
            ["Storage state"] = Show(r.StorageState),
            ["Delivery state"] = Show(r.DeliveryState),
            ["Pickup box discount"] = Show(r.PickupBoxDiscount),
            ["Drop-off location"] = Show(r.DropOffLocationId),
            ["Delivery zones"] = string.Join(", ", zones.OrderBy(z => z.Zone)
                .Select(z => z.Active == false ? $"{z.Zone} (off)" : $"{z.Zone}")),
            ["Pickup zones"] = string.Join(", ", pickupZones.OrderBy(z => z.Zone)
                .Select(z => z.Active ? $"{z.Zone}" : $"{z.Zone} (off)")),
        };
        var ordered = legs.OrderBy(l => l.LegOrder).ThenBy(l => l.Id).ToList();
        f["Legs"] = Show(ordered.Count);
        for (var i = 0; i < ordered.Count; i++)
        {
            var l = ordered[i];
            var p = $"Leg {i + 1} ";
            f[p + "name"] = Show(l.Name);
            f[p + "active"] = Show(l.Active);
            f[p + "Amount"] = Show(l.Amount);
            f[p + "Amount %"] = Show(l.AmountPercentage);
            f[p + "from depot"] = Depot(l.FromDepotId);
            f[p + "to depot"] = Depot(l.ToDepotId);
            f[p + "insert to bulk"] = Show(l.InsertToBulk);
            f[p + "minutes"] = Show(l.Minutes);
            f[p + "linehaul run"] = Show(l.LinehaulRunId);
            f[p + "apply discount"] = Show(l.ApplyDiscount);
            f[p + "apply add-on %"] = Show(l.ApplyAddOnPercentage);
            f[p + "weekday"] = Show(l.WeekDay);
            f[p + "departure advance days"] = Show(l.DepartureAdvanceDays);
            f[p + "from client address"] = Show(l.FromClientAddress);
            f[p + "drop-off location"] = Show(l.DropOffLocationId);
            f[p + "speed"] = Speed(l.SpeedId);
            f[p + "charge per consignment"] = Show(l.ChargePerConsignment);
        }

        return f;
    }

    /// <summary>
    /// The next <paramref name="count"/> runs this schedule would offer,
    /// starting from now. Read-only; nothing is written and no booking is
    /// made.
    ///
    /// WHY IT EXISTS: "occurrences ahead" is a bare number, and a number
    /// does not tell an operator whether 3 means this week or next. The
    /// detail modal renders this under the field so changing N shows its
    /// effect immediately.
    ///
    /// WHAT IT DELIBERATELY DOES NOT DO: re-derive any booking rule. The
    /// cutoff moment is the run start minus CutoffHours, and CutoffHours
    /// comes from the database, where the compatibility view resolved it
    /// through fnCutoffHoursFor for a collapsed schedule and passed the
    /// stored offset through for an old-shape one. The working-day versus
    /// calendar-day rule lives in SQL and stays there. All this method adds
    /// is calendar walking: which dates fall on a masked weekday, which are
    /// holidays, which are already past their cutoff.
    ///
    /// WHERE IT CAN DISAGREE WITH THE BOOKING PAGE, and it is a preview so
    /// this is acceptable, but it should be said rather than discovered:
    ///   * no client. A per-client OccurrencesAhead override, and any
    ///     client-specific cutoff exception, are not applied. The preview
    ///     answers for the schedule, which is what the field edits.
    ///   * no zone or region matching. The booking page also has to find
    ///     the client's postcode in the schedule's zones; a date shown here
    ///     is offered only to clients the schedule actually covers.
    ///   * fnCutoffHoursFor rounds up to whole hours, so a cutoff at 16:30
    ///     previews as 17 hours before rather than 16.5.
    /// </summary>
    /// <summary>
    /// When ordering closes for one run. F23 (Anisah's 14 to 16 Oct smoke
    /// test): the same expression as
    /// UTL_fncJob_GetClientAvailableBulkRunSchedule, which the preview did
    /// not share. It only ever did the relative form, so a schedule with an
    /// absolute day-before cutoff previewed a date the booking page had
    /// already closed.
    ///
    /// Extracted rather than left inline so it can be tested without a
    /// clock: the caller's "now" comes from the tenant database, which a
    /// unit test cannot pin, and a test that depends on the real time of day
    /// is the kind that passes locally and fails on a slow runner.
    ///
    /// An absolute pair names a weekday and a time, and the offset lands on
    /// the most recent occurrence of that weekday at or before the run day:
    /// 0 for a same-day cutoff, -1 for the day before, -3 for "the previous
    /// Friday" on a Monday run. The expression is non-negative before the
    /// modulo for every valid ISO day pair, so it matches T-SQL's % exactly
    /// rather than only usually.
    /// </summary>
    /// Public rather than internal because this repo deliberately avoids
    /// InternalsVisibleTo (see RecurringLinehaulJobsPagingTests), and a pure
    /// static with no state is the cheapest thing to expose.
    public static DateTime CutoffFor(
        DateTime runDate, int isoDay, TimeSpan startTime,
        int cutoffHours, byte? cutoffDay, TimeSpan? cutoffTime)
    {
        if (cutoffDay.HasValue && cutoffTime.HasValue)
        {
            var dayOffset = ((cutoffDay.Value - isoDay + 6) % 7) - 6;
            return runDate.AddDays(dayOffset) + cutoffTime.Value;
        }
        return runDate + startTime - TimeSpan.FromHours(cutoffHours);
    }

    /// <param name="count">
    /// How many to return. Null uses the schedule's own value, which is
    /// what the field currently holds; the modal passes the number the
    /// operator has typed so the preview tracks an unsaved edit.
    /// </param>
    public async Task<List<ScheduleOccurrenceDto>> PreviewOccurrencesAsync(int scheduleId, int? count)
    {
        var header = await Context.BulkRunScheduleHeaders.AsNoTracking()
            .FirstOrDefaultAsync(h => h.ScheduleId == scheduleId && h.RetiredUtc == null)
            ?? throw new InvalidOperationException($"Schedule id {scheduleId} not found or retired.");

        // Through the view, so a collapsed schedule hands over the payload
        // synthesised from its detail row and an old-shape one its day rows.
        // One code path for both shapes, which is the whole point of the view.
        var days = await Context.TblBulkRunSchedules.AsNoTracking()
            .Where(s => s.ScheduleId == scheduleId)
            // F23: CutoffDay and CutoffTime were not even selected, which is
            // why the absolute pair could not be honoured below.
            .Select(s => new { s.DayOfWeek, s.StartTime, s.CutoffHours, s.CutoffDay, s.CutoffTime })
            .ToListAsync();
        if (days.Count == 0)
        {
            return [];
        }

        var detail = await Context.BulkRunScheduleDetails.AsNoTracking()
            .FirstOrDefaultAsync(d => d.ScheduleId == scheduleId);

        // Resolution order matches fnScheduleForClient's, minus the client
        // level this preview does not have: asked-for, then the schedule's
        // own, then one week's worth.
        var wanted = count
            ?? detail?.OccurrencesAhead
            ?? days.Select(d => d.DayOfWeek).Distinct().Count();
        if (wanted < 1)
        {
            return [];
        }

        if (wanted > MaxOccurrencesAhead)
        {
            wanted = MaxOccurrencesAhead;
        }

        // F23: tenant-local now, from the same function the availability
        // path uses, so the preview and the booking page cannot disagree
        // about what time it is. DateTime.Now was the SERVER clock, which on
        // a US tenant is a different day from the one the operator is in.
        //
        // The provider test is for the test harness only: SQLite has no
        // scalar functions, and falling back to UTC there keeps the unit
        // tests runnable without pretending the fallback is correct for
        // production. ProviderName rather than IsRelational() because SQLite
        // is relational too.
        var isSqlServer = Context.Database.ProviderName?
            .Contains("SqlServer", StringComparison.OrdinalIgnoreCase) == true;
        var now = isSqlServer
            ? await Context.Database
                .SqlQuery<DateTime>($"SELECT dbo.UTL_GetTenantLocalDateTime() AS Value")
                .SingleAsync()
            : DateTime.UtcNow;
        var from = now.Date;
        var until = from.AddDays(OccurrencePreviewHorizonDays);

        // Holidays that block booking, over the horizon only. CanBook = 1 is
        // a holiday the tenant still takes work on, so it does not skip the
        // date; that is the same reading _fncJob_GetClientAvailableSpeed's
        // callers use.
        var holidays = await Context.TblHolidays.AsNoTracking()
            .Where(h => h.Date >= from && h.Date <= until && !h.CanBook)
            .Select(h => h.Date)
            .ToListAsync();
        var blocked = holidays.Select(h => h.Date).ToHashSet();

        // One entry per weekday the schedule runs. A schedule can carry more
        // than one day row for a weekday (one per speed); they share the
        // date, so the earliest start wins and the date is offered once.
        var byWeekday = days
            .Where(d => d.DayOfWeek is >= 1 and <= 7 && d.StartTime.HasValue)
            .GroupBy(d => (int)d.DayOfWeek!.Value)
            .ToDictionary(g => g.Key, g => g.OrderBy(d => d.StartTime!.Value).First());

        var result = new List<ScheduleOccurrenceDto>();
        for (var date = from; date <= until && result.Count < wanted; date = date.AddDays(1))
        {
            // .NET counts Sunday as 0; the day rows count Monday as 1.
            var isoDay = date.DayOfWeek == DayOfWeek.Sunday ? 7 : (int)date.DayOfWeek;
            if (!byWeekday.TryGetValue(isoDay, out var row))
            {
                continue;
            }

            if (blocked.Contains(date))
            {
                continue;
            }

            var start = date + row.StartTime!.Value;

            var cutoff = CutoffFor(date, isoDay, row.StartTime!.Value,
                row.CutoffHours, row.CutoffDay, row.CutoffTime);

            // Already closed, so the booking page would not offer it, and a
            // preview that showed it would be telling the operator something
            // untrue about today.
            if (now > cutoff)
            {
                continue;
            }

            result.Add(new ScheduleOccurrenceDto(
                date.ToString("yyyy-MM-dd"),
                isoDay,
                start.ToString("HH:mm"),
                cutoff.ToString("yyyy-MM-dd HH:mm"),
                now.ToString("yyyy-MM-dd HH:mm")));
        }
        return result;
    }

    /// <summary>Retire the header (soft delete). Day rows + link rows survive
    /// so history + downstream references stay intact. Preferred entry
    /// point.</summary>
    public async Task DeleteAsync(int scheduleId)
    {
        var header = await Context.BulkRunScheduleHeaders
            .FirstOrDefaultAsync(h => h.ScheduleId == scheduleId && h.RetiredUtc == null)
            ?? throw new InvalidOperationException($"Schedule id {scheduleId} not found or already retired.");
        // RetiredUtc / RetiredBy record this, so Modified is not stamped.
        header.RetiredUtc = DateTime.UtcNow;
        header.RetiredBy = CurrentUser();
        await Context.SaveChangesAsync();
        // Retiring REMOVES the row: the recompute filters on RetiredUtc being
        // null, comes back empty, and the patch drops the entry.
        await RefreshListSummaryEntryAsync(header.ScheduleId);
    }

    /// <summary>Legacy (Name, LegacyClientId) overload. Resolves via header
    /// and delegates. Hard-fails on ambiguity (production has 164 names
    /// mapping to multiple definitions per Steve's brief) so a fallback
    /// call cannot silently retire the wrong schedule. Steve's
    /// 2026-09-09 regression review Finding 3.</summary>
    public async Task DeleteAsync(string name, int? legacyClientId)
    {
        var header = await ResolveHeaderByTupleAsync(name, legacyClientId);
        // RetiredUtc / RetiredBy record this, so Modified is not stamped.
        header.RetiredUtc = DateTime.UtcNow;
        header.RetiredBy = CurrentUser();
        await Context.SaveChangesAsync();
        // Retiring REMOVES the row: the recompute filters on RetiredUtc being
        // null, comes back empty, and the patch drops the entry.
        await RefreshListSummaryEntryAsync(header.ScheduleId);
    }

    /// <summary>
    /// Copy a schedule group by ScheduleId (preferred). Creates a fresh
    /// header + clones day rows + copies postcode/polygon junctions + sets
    /// the target client link set.
    /// </summary>
    public async Task<ScheduleGroupDto> CopyAsync(ScheduleCopyRequest req)
    {
        if (string.IsNullOrWhiteSpace(req.NewName))
        {
            throw new InvalidOperationException("New name is required.");
        }

        var newName = req.NewName.Trim();

        // Resolve source header (prefer id, fall back to tuple).
        BulkRunScheduleHeader source;
        if (req.SourceScheduleId is > 0)
        {
            source = await Context.BulkRunScheduleHeaders.AsNoTracking()
                .FirstOrDefaultAsync(h => h.ScheduleId == req.SourceScheduleId.Value && h.RetiredUtc == null)
                ?? throw new InvalidOperationException($"Source schedule id {req.SourceScheduleId.Value} not found.");
        }
        else
        {
            // Legacy tuple fallback - hard-fail on ambiguity per Steve's
            // 2026-09-09 regression review Finding 3.
            source = await ResolveHeaderByTupleAsync(req.SourceName, req.SourceLegacyClientId, asNoTracking: true);
        }

        if (string.Equals(source.Name, newName, StringComparison.OrdinalIgnoreCase)
            && source.LegacyClientId == null)
        {
            throw new InvalidOperationException("New name must differ from the source name for a default copy.");
        }

        var targetExists = await Context.BulkRunScheduleHeaders
            .AnyAsync(h => h.Name == newName && h.IsDefault && h.LegacyClientId == null && h.RetiredUtc == null);
        if (targetExists)
        {
            throw new InvalidOperationException($"A schedule named '{newName}' already exists. Pick a different name.");
        }

        var sourceRows = await Context.TblBulkRunSchedules.AsNoTracking()
            .Include(s => s.BulkZoneSchedules)
            .Include(s => s.BulkPickupZoneSchedules)
            .Include(s => s.TblBulkScheduleLinehauls)
            .Where(s => s.ScheduleId == source.ScheduleId)
            .ToListAsync();
        if (sourceRows.Count == 0)
        {
            throw new InvalidOperationException("Source schedule has no day rows.");
        }

        sourceRows = CollapseDuplicateWeekdayRowsForCopy(source.ScheduleId, sourceRows);
        // Spec 2026-12-09 M6: collection end and pickup time mode are not on the
        // view, so read them from the day rows to carry onto the clones.
        var sourceCollectWindows = await LoadDayCollectWindowsAsync([source.ScheduleId]);

        // M2 / B2 (2026-11-10): AutoBookScanAhead and IsRecurringSchedule are
        // not mapped on the view entity, and OccurrencesAhead exists only on
        // the detail row, so a copy dropped all three. Read them from the two
        // base tables and resolve detail-first, the same COALESCE(detail, day)
        // the compatibility view applies.
        var sourceDetail = await Context.BulkRunScheduleDetails.AsNoTracking()
            .FirstOrDefaultAsync(d => d.ScheduleId == source.ScheduleId);
        var sourceDayExtras = await Context.TblBulkRunScheduleDays.AsNoTracking()
            .Where(d => d.ScheduleId == source.ScheduleId)
            .Select(d => new { d.BulkRunScheduleId, d.AutoBookScanAhead, d.IsRecurringSchedule })
            .ToDictionaryAsync(d => d.BulkRunScheduleId);

        // A copy is client-specific unless the caller explicitly asks for a
        // default. It used to be a default unconditionally, so every client in
        // the region could book a half-edited copy (#2910 on Urgent prod).
        var copyIsDefault = req.IsDefault == true;

        // Resolve target client ids before writes so a bad code throws early.
        List<int> targetClientIds;
        if (req.ClientCodes is { Count: > 0 })
        {
            targetClientIds = [];
            foreach (var code in req.ClientCodes.Where(c => !string.IsNullOrWhiteSpace(c)))
            {
                var id = await Context.TucClients.AsNoTracking()
                    .Where(c => c.UcclCode == code.Trim())
                    .Select(c => (int?)c.UcclId)
                    .FirstOrDefaultAsync();
                if (id == null)
                {
                    throw new InvalidOperationException($"Client code '{code}' not found.");
                }

                targetClientIds.Add(id.Value);
            }
        }
        else if (req.ClientIds is { Count: > 0 })
        {
            targetClientIds = [.. req.ClientIds.Distinct()];
        }
        else if (req.CopyClientLinks)
        {
            // Inherit source header's junction clients.
            targetClientIds = await Context.ScheduleClients.AsNoTracking()
                .Where(x => x.ScheduleId == source.ScheduleId)
                .Select(x => x.ClientId)
                .ToListAsync();
        }
        else
        {
            // Caller named no clients and opted out of inheriting. The copy
            // starts as a default group with no client link rows.
            targetClientIds = [];
        }

        var srcPostcodes = await Context.SchedulePostcodes.AsNoTracking()
            .Where(x => x.ScheduleId == source.ScheduleId)
            .Select(x => x.PostCode)
            .ToListAsync();
        // Retired with the junction (spec 3.4). Kept as an empty list so the
        // copy path reads the same shape until the dead call below goes.
        var srcPolygons = new List<int>();

        // New header + day-row clones + junction rows in one atomic save.
        // Origin is copied as the source had it (M2 / B2, 2026-11-10), with
        // one exception: a copy explicitly made a DEFAULT cannot start at a
        // client address (spec 2.1), so there client origin falls back to
        // depot and the operator sets it after linking a client, the same
        // order the create path forces. Before 2026-11-10 every copy was a
        // default, so client origin was always dropped.
        //
        // DIRECT origin is copied either way (2026-10-08): its pickup address
        // arrives with the booking, so it is meaningful on a default too.
        var sourceOrigin = (source.OriginType ?? "depot").ToLowerInvariant();
        var copiedOriginType = sourceOrigin switch
        {
            "direct" => "direct",
            "client" when !copyIsDefault => "client",
            _ => "depot"
        };
        var copiedBy = CurrentContactId();
        var newHeader = new BulkRunScheduleHeader
        {
            Name = newName,
            // Part F: the copy is stamped, the source is only read.
            ModifiedBy = copiedBy,
            ModifiedDate = copiedBy.HasValue ? ScheduleHeaderStamp.NowUtc() : null,
            IsDefault = copyIsDefault,
            LegacyClientId = null,
            CreatedUtc = DateTime.UtcNow,
            CreatedBy = CurrentUser(),
            DisplayName = source.DisplayName,
            DisplayDescription = source.DisplayDescription,
            // D4 (decided 2026-11-12): a copy starts inactive unless the
            // caller ticks Activate, so a half-edited copy is not bookable.
            // The source's own IsActive is not consulted.
            IsActive = req.IsActive ?? CopyStartsActiveDefault,
            // D2: the lane switch comes along, but only onto a non-default
            // copy; on a default it means nothing (UpsertAsync clears it).
            BlockDefaults = source.BlockDefaults && !copyIsDefault,
            OriginType = copiedOriginType,
            // Only 'client' carries an origin region; 'depot' never has one
            // and 'direct' forces it null (its dispatch region is the day
            // row's Region).
            OriginRegionId = copiedOriginType == "client" ? source.OriginRegionId : null
        };
        Context.BulkRunScheduleHeaders.Add(newHeader);

        // src is read through the view, so a converted source hands over its
        // synthesised payload and the copy starts life in the old shape with
        // the same values. The convert at the end collapses it again.
        var clones = new List<(TblBulkRunScheduleDay Clone, TblBulkRunSchedule Src)>();
        foreach (var src in sourceRows)
        {
            var clone = new TblBulkRunScheduleDay
            {
                Name = newName,
                // Legacy ClientId column on day row - see UpsertAsync for
                // full rationale. A copy never has a LegacyClientId (its
                // clients go through the junction), so day-row ClientId
                // stays null too.
                ClientId = newHeader.LegacyClientId,
                Header = newHeader, // EF wires ScheduleId on save
                // The view declares DayOfWeek nullable; the day table does not
                // (smallint NOT NULL), so a null here is corrupt data rather
                // than a case to handle. Coalescing it would write an invalid
                // weekday that the mask and every cutoff derivation would then
                // read as Monday.
                DayOfWeek = src.DayOfWeek ?? throw new InvalidOperationException(
                    $"Day row {src.BulkRunScheduleId} has no DayOfWeek and cannot be copied."),
                StartTime = src.StartTime,
                EndTime = src.EndTime,
                PickupWindowEnd = sourceCollectWindows.GetValueOrDefault(src.BulkRunScheduleId)?.PickupWindowEnd,
                PickupTimeMode = sourceCollectWindows.GetValueOrDefault(src.BulkRunScheduleId)?.PickupTimeMode,
                // F11 Phase C (2026-09-24): copy the absolute pair plus
                // the legacy offset. Source's derived CutoffHours is still
                // valid so we carry it verbatim rather than re-deriving.
                CutoffDay = src.CutoffDay,
                CutoffTime = src.CutoffTime,
                CutoffHours = src.CutoffHours,
                MaxJobs = src.MaxJobs > 0 ? src.MaxJobs : 10000,
                Region = src.Region,
                SpeedId = src.SpeedId,
                ParentSpeedId = src.ParentSpeedId,
                AutoBook = src.AutoBook,
                BookPickup = src.BookPickup,
                ApplyPickupCutoff = src.ApplyPickupCutoff,
                PickupCutoff = src.PickupCutoff,
                PostcodeGroupId = src.PostcodeGroupId,
                PickupPostcodeGroupId = src.PickupPostcodeGroupId,
                PickupDepotId = src.PickupDepotId,
                PickupRatingSpeed = src.PickupRatingSpeed,
                StorageState = src.StorageState,
                DeliveryState = src.DeliveryState,
                PickupBoxDiscount = src.PickupBoxDiscount,
                DropOffLocationId = src.DropOffLocationId,
                Description = src.Description,
                AutoBookScanAhead = sourceDetail?.AutoBookScanAhead
                    ?? (sourceDayExtras.TryGetValue(src.BulkRunScheduleId, out var ex1) ? ex1.AutoBookScanAhead : null),
                IsRecurringSchedule = sourceDetail?.IsRecurringSchedule
                    ?? (sourceDayExtras.TryGetValue(src.BulkRunScheduleId, out var ex2) ? ex2.IsRecurringSchedule : null)
            };
            Context.TblBulkRunScheduleDays.Add(clone);
            clones.Add((clone, src));
        }

        await SyncClientsAsync(newHeader, targetClientIds);
        await SyncPostcodesAsync(newHeader, srcPostcodes);
        // Polygon junction retired with the rest (spec 3.4). A copy no longer
        // carries schedule-attached polygons because nothing reads them; the
        // copy's coverage comes from its zone groups.
        // await SyncPolygonsAsync(newName, srcPolygons);

        // Two phases inside one transaction, for the same reason as
        // UpsertAsync: the child rows' foreign key is the clone's identity,
        // which does not exist until the clone is saved.
        IDbContextTransaction copyTx = null;
        if (Context.Database.IsRelational() && Context.Database.CurrentTransaction == null)
        {
            copyTx = await Context.Database.BeginTransactionAsync();
        }

        try
        {
            await Context.SaveChangesAsync();

            foreach (var (clone, src) in clones)
            {
                foreach (var z in src.BulkZoneSchedules)
                    Context.BulkZoneSchedules.Add(new BulkZoneSchedule
                    {
                        ScheduleId = clone.BulkRunScheduleId,
                        Zone = z.Zone,
                        Active = z.Active
                    });
                foreach (var z in src.BulkPickupZoneSchedules)
                    Context.BulkPickupZoneSchedules.Add(new BulkPickupZoneSchedule
                    {
                        ScheduleId = clone.BulkRunScheduleId,
                        Zone = z.Zone,
                        Active = z.Active
                    });
                foreach (var l in src.TblBulkScheduleLinehauls)
                    Context.TblBulkScheduleLinehauls.Add(new TblBulkScheduleLinehaul
                    {
                        BulkRunScheduleId = clone.BulkRunScheduleId,
                    Name = l.Name, Active = l.Active,
                    Amount = l.Amount, AmountPercentage = l.AmountPercentage,
                    FromDepotId = l.FromDepotId, ToDepotId = l.ToDepotId,
                    InsertToBulk = l.InsertToBulk, Minutes = l.Minutes,
                    LinehaulRunId = l.LinehaulRunId,
                    ApplyDiscount = l.ApplyDiscount, ApplyAddOnPercentage = l.ApplyAddOnPercentage,
                    WeekDay = l.WeekDay, DepartureAdvanceDays = l.DepartureAdvanceDays,
                    FromClientAddress = l.FromClientAddress, DropOffLocationId = l.DropOffLocationId,
                    // Bug 1 (Steve 2026-09-25): carry the travel order, or the clone
                    // would start life unordered and its first booking would number
                    // and time the legs in Id order again.
                    LegOrder = l.LegOrder,
                    // 2026-09-28: SpeedId was missing from this initialiser since the
                    // per-leg override shipped (20260619040000_LinehaulScheduleLegSpeedId),
                    // so copying a schedule silently dropped every leg's service-class
                    // override and the copy re-rated off the run / schedule speed.
                    // Carrying it is a behaviour change to the copy path, made on
                    // Kevin's explicit call 2026-09-28.
                        SpeedId = l.SpeedId,
                        ChargePerConsignment = l.ChargePerConsignment
                    });
            }
            await Context.SaveChangesAsync();

            // A copy of a schedule that was collapsed should be collapsed
            // too, and a copy of one that was not has the same reasons not to
            // be, so the answer is simply to try. A refusal leaves the copy
            // in the old shape, which is a faithful copy either way.
            //
            // The clones carry their source's stored cutoff untouched, so here
            // the rows as written are the rows to judge. A held source would
            // otherwise convert the moment it was copied.
            var copyConvert = await ConvertUnlessGuardedAsync(
                newHeader.ScheduleId,
                [
                    .. clones.Select(c => new ScheduleConvertGuard.Day(
                        c.Clone.DayOfWeek, c.Clone.CutoffDay, c.Clone.CutoffTime, c.Clone.CutoffHours))
                ]);
            if (copyConvert is { CanConvert: false })
            {
                _logger.LogInformation(
                    "Schedule copy {ScheduleId} saved in the old shape; convert refused: {Reasons}",
                    newHeader.ScheduleId, copyConvert.Reasons);
            }

            // uspScheduleConvert seeds OccurrencesAhead from the active-day
            // count (one week's worth). Put the source's value back so the
            // copy offers the same number of runs. An old-shape copy has no
            // detail row and nowhere to store it, the same as its source
            // would if it were old-shape.
            if (sourceDetail != null)
            {
                var copyDetail = await Context.BulkRunScheduleDetails
                    .FirstOrDefaultAsync(d => d.ScheduleId == newHeader.ScheduleId);
                if (copyDetail != null && copyDetail.OccurrencesAhead != sourceDetail.OccurrencesAhead)
                {
                    copyDetail.OccurrencesAhead = sourceDetail.OccurrencesAhead;
                    copyDetail.UpdatedUtc = DateTime.UtcNow;
                    copyDetail.UpdatedBy = CurrentUser();
                    await Context.SaveChangesAsync();
                }
            }

            if (copyTx != null)
            {
                await copyTx.CommitAsync();
            }
        }
        finally
        {
            if (copyTx != null)
            {
                await copyTx.DisposeAsync();
            }
        }

        // A copy ADDS a row; the patch computes the new schedule and splices
        // it in, so the list does not rebuild to show one extra entry.
        await RefreshListSummaryEntryAsync(newHeader.ScheduleId);

        return await GetDetailByHeaderAsync(newHeader);
    }

    /// <summary>Toggle AutoBook across every row in the group.</summary>
    public async Task<bool> ToggleAutoBookAsync(int scheduleId)
    {
        var header = await Context.BulkRunScheduleHeaders.AsNoTracking()
            .FirstOrDefaultAsync(h => h.ScheduleId == scheduleId && h.RetiredUtc == null)
            ?? throw new InvalidOperationException("Schedule not found.");
        // On a collapsed schedule AutoBook lives once, on the detail row, and
        // the day rows carry NULL. Writing the day rows there would set a
        // column nothing reads and leave the real value untouched, so the
        // shape decides which row to write. Reading the view and writing the
        // day table would have exactly that effect, which is why this does
        // not just swap the DbSet.
        var detail = await Context.BulkRunScheduleDetails
            .FirstOrDefaultAsync(d => d.ScheduleId == header.ScheduleId);
        if (detail != null)
        {
            var toggled = !(detail.AutoBook ?? false);
            detail.AutoBook = toggled;
            var detailAt = ScheduleHeaderStamp.NowUtc();
            detail.UpdatedUtc = detailAt;
            detail.UpdatedBy = CurrentUser();
            await ScheduleHeaderStamp.SaveAndStampAsync(Context, [header.ScheduleId], CurrentContactId(), detailAt);
            await RefreshListSummaryEntryAsync(scheduleId);
            return toggled;
        }

        var rows = await Context.TblBulkRunScheduleDays
            .Where(s => s.ScheduleId == header.ScheduleId)
            .ToListAsync();
        if (rows.Count == 0)
        {
            throw new InvalidOperationException("Schedule has no day rows.");
        }

        var newValue = !(rows[0].AutoBook ?? false);
        foreach (var r in rows) r.AutoBook = newValue;
        await ScheduleHeaderStamp.SaveAndStampAsync(Context, [header.ScheduleId], CurrentContactId(), ScheduleHeaderStamp.NowUtc());
        await RefreshListSummaryEntryAsync(scheduleId);
        return newValue;
    }

    /// <summary>Legacy (Name, LegacyClientId) overload. Hard-fails on
    /// ambiguity per Steve's 2026-09-09 regression review Finding 3.</summary>
    public async Task<bool> ToggleAutoBookAsync(string name, int? legacyClientId)
    {
        var header = await ResolveHeaderByTupleAsync(name, legacyClientId, asNoTracking: true);
        return await ToggleAutoBookAsync(header.ScheduleId);
    }

    /// <summary>Set the header-level IsActive flag (Steve F21 2026-09-22).
    /// Independent of AutoBook: IsActive gates whether the schedule can be
    /// booked at all; AutoBook gates book-immediately vs stage. Writes the
    /// new value verbatim (not a toggle) so the caller controls the
    /// desired state; mirrors the row-column shape the SchedulesTable
    /// switch renders.</summary>
    public async Task<bool> ToggleIsActiveAsync(int scheduleId, bool isActive)
    {
        var header = await Context.BulkRunScheduleHeaders
            .FirstOrDefaultAsync(h => h.ScheduleId == scheduleId && h.RetiredUtc == null)
            ?? throw new InvalidOperationException("Schedule not found.");
        var previous = header.IsActive;
        if (previous == isActive)
        {
            // BE1: no change, no stamp. Modified keeps naming whoever
            // really switched it.
            return isActive;
        }

        // A real header-field edit: one tracked save, so the rowversion check
        // behaves exactly as before.
        var user = CurrentUser();
        header.IsActive = isActive;
        // Part F: no ContactID, no stamp; the switch still lands.
        var contactId = CurrentContactId();
        if (contactId.HasValue)
        {
            header.ModifiedDate = ScheduleHeaderStamp.NowUtc();
            header.ModifiedBy = contactId;
        }

        await Context.SaveChangesAsync();
        await RefreshListSummaryEntryAsync(header.ScheduleId);
        _logger.LogInformation(
            "ToggleIsActive: scheduleId={ScheduleId} {Previous} -> {Next} by {User}",
            scheduleId, previous, isActive, user);
        return isActive;
    }

    /// <summary>
    /// A copy gets one live row per weekday. Some sources have two (73 live
    /// headers on Urgent prod, e.g. #575 with two Mon/Wed/Fri rows that differ
    /// only in AutoBook). Cloning both handed the operator a copy the detail
    /// modal could not save: it shows one row per weekday, so the save either
    /// blanked the other row (pre-8a57a26, schedules 2942 / 2947 on
    /// 2026-11-13, which broke Bulk Import) or is refused by the N2 guard.
    ///
    /// Rows that agree on everything that changes what gets booked (window,
    /// cutoff, capacity, region, service, pickup, zones, pickup zones and
    /// linehaul legs) are one run entered twice, so the copy keeps the
    /// lowest-id row, flags included. Rows that really differ are two runs,
    /// and choosing one would silently drop the other, so the copy is refused
    /// before anything is written. Blanked rows (no StartTime) are dropped:
    /// they describe no run and the view hides them anyway.
    /// </summary>
    private static List<TblBulkRunSchedule> CollapseDuplicateWeekdayRowsForCopy(
        int scheduleId, List<TblBulkRunSchedule> sourceRows)
    {
        var live = sourceRows.Where(r => r.StartTime != null).ToList();
        if (live.Count == 0)
        {
            return sourceRows;
        }

        var kept = new List<TblBulkRunSchedule>();
        var conflicting = new List<short>();
        foreach (var day in live.GroupBy(r => r.DayOfWeek).OrderBy(g => g.Key))
        {
            var rows = day.OrderBy(r => r.BulkRunScheduleId).ToList();
            var first = rows[0];
            if (rows.Skip(1).All(r => CopyPayloadKey(r) == CopyPayloadKey(first)))
            {
                kept.Add(first);
            }
            else
            {
                conflicting.Add(day.Key ?? 0);
            }
        }

        if (conflicting.Count > 0)
        {
            throw new InvalidOperationException(
                $"Schedule #{scheduleId} has more than one live day row for "
                + string.Join(", ", conflicting.Select(WeekdayName))
                + " and the rows differ (times, cutoff, zones or linehaul legs). "
                + "A copy can carry only one row per day, so nothing was copied. "
                + "Ask support to merge the duplicate rows on the source first.");
        }

        return kept;
    }

    /// <summary>Everything about a day row that changes what gets booked.
    /// AutoBook, Description, Name and the row ids are left out on purpose:
    /// they are what duplicate rows on prod differ in.</summary>
    private static string CopyPayloadKey(TblBulkRunSchedule r) => PayloadKey(
        [r.StartTime, r.EndTime, r.CutoffDay, r.CutoffTime, r.CutoffHours, r.MaxJobs,
         r.Region, r.SpeedId, r.ParentSpeedId, r.BookPickup, r.ApplyPickupCutoff,
         r.PickupCutoff, r.PostcodeGroupId, r.PickupPostcodeGroupId, r.PickupDepotId,
         r.PickupRatingSpeed, r.StorageState, r.DeliveryState, r.PickupBoxDiscount,
         r.DropOffLocationId],
        r.BulkZoneSchedules, r.BulkPickupZoneSchedules, r.TblBulkScheduleLinehauls);

    /// <summary>CopyPayloadKey for a day row on the write entity, whose child
    /// rows the save path loads by day-row id (UC #1206 b). Same fields, plus
    /// PickupWindowEnd and PickupTimeMode, which change what gets booked but
    /// are not on the view Copy reads.</summary>
    private static string DayRowPayloadKey(TblBulkRunScheduleDay r,
        IEnumerable<BulkZoneSchedule> zones, IEnumerable<BulkPickupZoneSchedule> pickupZones,
        IEnumerable<TblBulkScheduleLinehaul> legs) => PayloadKey(
        [r.StartTime, r.EndTime, r.CutoffDay, r.CutoffTime, r.CutoffHours, r.MaxJobs,
         r.Region, r.SpeedId, r.ParentSpeedId, r.BookPickup, r.ApplyPickupCutoff,
         r.PickupCutoff, r.PostcodeGroupId, r.PickupPostcodeGroupId, r.PickupDepotId,
         r.PickupRatingSpeed, r.StorageState, r.DeliveryState, r.PickupBoxDiscount,
         r.DropOffLocationId, r.PickupWindowEnd, r.PickupTimeMode],
        zones, pickupZones, legs);

    /// <summary>UC #1206 retest D5: DayRowPayloadKey without the fields the
    /// form edits per weekday (start, end, the cutoff pair and hours,
    /// collection end, pickup time mode). Two rows with the same template
    /// key are one set: picking between them is per weekday.</summary>
    private static string DayRowTemplateKey(TblBulkRunScheduleDay r,
        IEnumerable<BulkZoneSchedule> zones, IEnumerable<BulkPickupZoneSchedule> pickupZones,
        IEnumerable<TblBulkScheduleLinehaul> legs) => PayloadKey(
        [r.MaxJobs, r.Region, r.SpeedId, r.ParentSpeedId, r.BookPickup, r.ApplyPickupCutoff,
         r.PickupCutoff, r.PostcodeGroupId, r.PickupPostcodeGroupId, r.PickupDepotId,
         r.PickupRatingSpeed, r.StorageState, r.DeliveryState, r.PickupBoxDiscount,
         r.DropOffLocationId],
        zones, pickupZones, legs);

    /// <summary>Linehaul legs compare by content, never by id: #521's two
    /// sets of legs are the same legs under different ids.</summary>
    private static string PayloadKey(object[] fields,
        IEnumerable<BulkZoneSchedule> zones, IEnumerable<BulkPickupZoneSchedule> pickupZones,
        IEnumerable<TblBulkScheduleLinehaul> legs) =>
        string.Join("|", fields)
        + "|Z:" + string.Join(",", zones.OrderBy(z => z.Zone).Select(z => $"{z.Zone}:{z.Active}"))
        + "|P:" + string.Join(",", pickupZones.OrderBy(z => z.Zone).Select(z => $"{z.Zone}:{z.Active}"))
        + "|L:" + string.Join(";", legs
            .Select(l => string.Join(",", l.Name, l.Active, l.Amount, l.AmountPercentage,
                l.FromDepotId, l.ToDepotId, l.InsertToBulk, l.Minutes, l.LinehaulRunId,
                l.ApplyDiscount, l.ApplyAddOnPercentage, l.WeekDay, l.DepartureAdvanceDays,
                l.FromClientAddress, l.DropOffLocationId, l.LegOrder, l.SpeedId,
                l.ChargePerConsignment))
            .OrderBy(x => x, StringComparer.Ordinal));

    // ─── HELPERS ───────────────────────────────────────────────────────────

    /// <summary>
    /// Resolve a header by the legacy (Name, LegacyClientId) tuple. Hard-
    /// fails on ambiguity - production has 164 schedule names that map to
    /// multiple headers (per Steve's 2026-09-08 brief §2 measurements), so
    /// a fallback call cannot silently pick one. Steve's 2026-09-09
    /// regression review Finding 3.
    /// </summary>
    /// <exception cref="InvalidOperationException">
    /// Name is blank, no header matches, or multiple live headers share
    /// the (Name, LegacyClientId) tuple.
    /// </exception>
    private async Task<BulkRunScheduleHeader> ResolveHeaderByTupleAsync(
        string name, int? legacyClientId, bool asNoTracking = false)
    {
        if (string.IsNullOrWhiteSpace(name))
        {
            throw new InvalidOperationException("Schedule name is required.");
        }

        var trimmed = name.Trim();
        var query = asNoTracking
            ? Context.BulkRunScheduleHeaders.AsNoTracking()
            : Context.BulkRunScheduleHeaders.AsQueryable();
        var candidates = await query
            .Where(h => h.Name == trimmed
                     && h.LegacyClientId == legacyClientId
                     && h.RetiredUtc == null)
            .Take(2)
            .ToListAsync();
        if (candidates.Count == 0)
        {
            throw new InvalidOperationException(
                $"Schedule not found: name='{trimmed}', legacyClientId={legacyClientId?.ToString() ?? "null"}.");
        }

        if (candidates.Count > 1)
        {
            throw new InvalidOperationException(
                $"Schedule tuple is ambiguous: name='{trimmed}', legacyClientId={legacyClientId?.ToString() ?? "null"} " +
                "matches more than one live header. Pass scheduleId (from ScheduleGroup.scheduleId) instead.");
        }

        _logger.LogWarning(
            "Legacy schedule tuple resolved: name='{Name}' legacyClientId={LegacyClientId} -> scheduleId={ScheduleId}. Callers should pass scheduleId directly; this fallback is scheduled for removal next release",
            trimmed, legacyClientId, candidates[0].ScheduleId);
        return candidates[0];
    }

    /// <summary>
    /// Polygons that cover a schedule, derived from its ZONE groups
    /// (custom-polygons spec 3.4). Replaces the tblSchedulePolygon junction,
    /// which is being dropped: nothing ever read it, so attaching a polygon
    /// to a schedule had no effect on booking. A polygon covers a schedule
    /// when it is a member of a zone the schedule actually fulfils, in the
    /// schedule's delivery or pickup zone group.
    ///
    /// Read-only by design. The Coverage tab shows this; it no longer writes.
    /// Keyed by header ScheduleId.
    /// </summary>
    private async Task<Dictionary<int, List<int>>> GetZoneDerivedPolygonsAsync(List<int> headerIds)
    {
        if (headerIds.Count == 0)
        {
            return new Dictionary<int, List<int>>();
        }

        // (header, group, zone) triples the schedules actually fulfil, both
        // sides. A schedule with no zone rows covers nothing, which is the
        // same answer the junction gave once it stopped being written.
        var delivery = await (
            from row in Context.TblBulkRunSchedules.AsNoTracking()
            join z in Context.BulkZoneSchedules.AsNoTracking()
                on row.BulkRunScheduleId equals z.ScheduleId
            where headerIds.Contains(row.ScheduleId) && row.PostcodeGroupId != null && z.Active == true
            select new { row.ScheduleId, GroupId = row.PostcodeGroupId!.Value, z.Zone })
            .Distinct().ToListAsync();
        var pickup = await (
            from row in Context.TblBulkRunSchedules.AsNoTracking()
            join z in Context.BulkPickupZoneSchedules.AsNoTracking()
                on row.BulkRunScheduleId equals z.ScheduleId
            where headerIds.Contains(row.ScheduleId) && row.PickupPostcodeGroupId != null && z.Active
            select new { row.ScheduleId, GroupId = row.PickupPostcodeGroupId!.Value, z.Zone })
            .Distinct().ToListAsync();

        var wanted = delivery.Concat(pickup).ToList();
        if (wanted.Count == 0)
        {
            return new Dictionary<int, List<int>>();
        }

        var groupIds = wanted.Select(w => w.GroupId).Distinct().ToList();
        var members = await Context.BulkZonePolygons.AsNoTracking()
            .Where(zp => zp.Active && groupIds.Contains(zp.PostcodeGroupId))
            .Select(zp => new { zp.PostcodeGroupId, zp.Zone, zp.PolygonId })
            .ToListAsync();

        var byGroupZone = members
            .GroupBy(m => (m.PostcodeGroupId, m.Zone))
            .ToDictionary(g => g.Key, g => g.Select(x => x.PolygonId).ToList());

        return wanted
            .GroupBy(w => w.ScheduleId)
            .ToDictionary(
                g => g.Key,
                g => g.SelectMany(w =>
                        byGroupZone.TryGetValue((w.GroupId, w.Zone), out var ps)
                            ? ps : Enumerable.Empty<int>())
                      .Distinct().OrderBy(x => x).ToList());
    }

    private async Task SyncClientsAsync(BulkRunScheduleHeader header, IEnumerable<int>? desired)
    {
        // When the header is brand-new (id == 0), we cannot query
        // existing rows by id yet - the id is populated by SaveChanges.
        // In that case skip the delete pass and just add all desired ids.
        List<ScheduleClient> current;
        if (header.ScheduleId == 0)
        {
            current = [];
        }
        else
        {
            current = await Context.ScheduleClients
                .Where(x => x.ScheduleId == header.ScheduleId)
                .ToListAsync();
        }
        var desiredSet = new HashSet<int>(desired ?? []);
        Context.ScheduleClients.RemoveRange(current.Where(x => !desiredSet.Contains(x.ClientId)));
        var currentIds = new HashSet<int>(current.Select(x => x.ClientId));
        foreach (var id in desiredSet.Where(id => !currentIds.Contains(id)))
        {
            Context.ScheduleClients.Add(new ScheduleClient
            {
                Header = header, // EF wires ScheduleId on save
                ClientId = id,
                CreatedUtc = DateTime.UtcNow,
                CreatedBy = "RoutedOps"
            });
        }
    }

    private async Task SyncPostcodesAsync(BulkRunScheduleHeader header, IEnumerable<int>? desired)
    {
        // Same shape as SyncClientsAsync: a brand-new header has no id until
        // SaveChanges, so there is nothing to delete and every desired
        // postcode is an add.
        List<SchedulePostcode> current;
        if (header.ScheduleId == 0)
        {
            current = [];
        }
        else
        {
            current = await Context.SchedulePostcodes
                .Where(x => x.ScheduleId == header.ScheduleId)
                .ToListAsync();
        }
        var desiredSet = new HashSet<int>(desired ?? []);
        Context.SchedulePostcodes.RemoveRange(current.Where(x => !desiredSet.Contains(x.PostCode)));
        var currentSet = new HashSet<int>(current.Select(x => x.PostCode));
        foreach (var p in desiredSet.Where(p => !currentSet.Contains(p)))
        {
            Context.SchedulePostcodes.Add(new SchedulePostcode
            {
                // Both columns on purpose. ScheduleName is still half of the
                // database primary key until the step-3 migration moves it,
                // and Header lets EF fill ScheduleId even for a header that
                // has not been saved yet.
                Header = header,
                ScheduleName = header.Name,
                PostCode = p,
                CreatedUtc = DateTime.UtcNow
            });
        }
    }


    private void ApplyGroupTemplateToRow(TblBulkRunScheduleDay row, ScheduleGroupUpsertRequest req)
    {
        row.Region = req.RegionId;

        // F24 guard (BLOCKER, Anisah 14 to 16 Oct). A depot-origin schedule
        // keeps its depot. The frontend bug that nulled it is fixed in both
        // modals, but this is the only place the column is written, so a
        // caller that simply omits the field would do the same damage just as
        // silently: a stale bundle, another UI, or a direct API call.
        //
        // Clearing IS legitimate for a client or direct origin, which both
        // store no depot, so only the depot case is defended. The suppression
        // is logged rather than thrown: refusing the save would break any
        // client that omits the field, while losing the depot silently is the
        // failure actually being fixed.
        var originIsDepot =
            !string.Equals(req.OriginType, "client", StringComparison.OrdinalIgnoreCase)
            && !string.Equals(req.OriginType, "direct", StringComparison.OrdinalIgnoreCase);
        if (originIsDepot && req.PickupDepotId is null && row.PickupDepotId is not null)
        {
            _logger.LogWarning(
                "F24 guard: refused to clear PickupDepotId {DepotId} on day row {RowId} "
                + "for a depot-origin schedule; the request carried no depot",
                row.PickupDepotId, row.BulkRunScheduleId);
        }
        else
        {
            row.PickupDepotId = req.PickupDepotId;
        }
        row.SpeedId = req.SpeedId;
        row.ParentSpeedId = req.ParentSpeedId;
        row.AutoBook = req.AutoBook;
        row.BookPickup = req.BookPickup;
        row.ApplyPickupCutoff = req.ApplyPickupCutoff;
        row.PickupCutoff = req.PickupCutoff;
        row.PostcodeGroupId = req.PostcodeGroupId;
        row.PickupPostcodeGroupId = req.PickupPostcodeGroupId;
        row.PickupRatingSpeed = req.PickupRatingSpeed;
        row.StorageState = req.StorageState;
        row.DeliveryState = req.DeliveryState;
        row.PickupBoxDiscount = req.PickupBoxDiscount;
        row.DropOffLocationId = req.DropOffLocationId;
        row.Description = req.Description;
    }

    /// <summary>
    /// Client ids among <paramref name="clientIds"/> with no site coordinates
    /// on tucClient (schedule-origin spec 4.5). Only client-origin schedules
    /// care, so callers pass the ids they actually have and the query stays
    /// small.
    /// </summary>
    private async Task<HashSet<int>> GetClientsWithoutGeocodeAsync(IEnumerable<int> clientIds)
    {
        var ids = clientIds.Distinct().ToList();
        if (ids.Count == 0)
        {
            return [];
        }

        var found = await Context.TucClients.AsNoTracking()
            .Where(c => ids.Contains(c.UcclId) && (c.Latitude == null || c.Longitude == null))
            .Select(c => c.UcclId)
            .ToListAsync();
        return [.. found];
    }

    /// <summary>
    /// The any-speed, any-client BulkLinehaulRate rows that bill a set of
    /// schedules' legs: the schedule's own row for a run, else the run's
    /// default row. Speed and client rows are left out because the editor
    /// shows one price per leg, the one that applies to every job.
    /// Read-only: the editor never writes these rows (Kevin 2026-12-03,
    /// option C). A leg they price is locked in the editor (UC1115 Part B 2)
    /// and edited on the Linehaul tab; a leg with no row is priced from its
    /// own Amount, which the editor saves.
    /// </summary>
    private sealed class LinehaulPriceBook(
        Dictionary<(int ScheduleId, int RunId), BulkLinehaulRate> scheduleRows,
        Dictionary<int, BulkLinehaulRate> runDefaults)
    {
        public BulkLinehaulRate? For(int scheduleId, int? runId) =>
            runId is not { } run ? null
            : scheduleRows.TryGetValue((scheduleId, run), out var own) ? own
            : runDefaults.GetValueOrDefault(run);
    }

    /// <summary>
    /// Collection end and pickup time mode per day row (spec 2026-12-09 M6),
    /// keyed by BulkRunScheduleId. Read from tblBulkRunScheduleDay because the
    /// tblBulkRunSchedule view does not carry them: re-emitting the view would
    /// put two new columns in front of every legacy SELECT * reader for no
    /// gain. A collapsed schedule's view rows are its day rows with the detail
    /// payload laid over, so the ids still match.
    /// </summary>
    private async Task<Dictionary<int, DayCollectWindow>> LoadDayCollectWindowsAsync(List<int> scheduleIds) =>
        await Context.TblBulkRunScheduleDays.AsNoTracking()
            .Where(d => scheduleIds.Contains(d.ScheduleId))
            .Select(d => new { d.BulkRunScheduleId, d.PickupWindowEnd, d.PickupTimeMode })
            .ToDictionaryAsync(d => d.BulkRunScheduleId, d => new DayCollectWindow(d.PickupWindowEnd, d.PickupTimeMode));

    private sealed record DayCollectWindow(TimeSpan? PickupWindowEnd, string? PickupTimeMode);

    private async Task<LinehaulPriceBook> LoadLinehaulPriceBookAsync(List<int> scheduleIds)
    {
        var rows = await Context.BulkLinehaulRates.AsNoTracking()
            .Where(r => r.Active && r.SpeedId == null && r.ClientId == null
                        && (r.ScheduleId == null || scheduleIds.Contains(r.ScheduleId.Value)))
            .ToListAsync();
        // UX_BulkLinehaulRate keeps one active row per key; the lowest id
        // wins if a harness without the index ever holds two.
        return new LinehaulPriceBook(
            rows.Where(r => r.ScheduleId != null)
                .GroupBy(r => (r.ScheduleId!.Value, r.LinehaulRunId))
                .ToDictionary(g => g.Key, g => g.OrderBy(r => r.Id).First()),
            rows.Where(r => r.ScheduleId == null)
                .GroupBy(r => r.LinehaulRunId)
                .ToDictionary(g => g.Key, g => g.OrderBy(r => r.Id).First()));
    }

    private static ScheduleGroupDto MapGroup(
        BulkRunScheduleHeader header,
        List<TblBulkRunSchedule> rows,
        // The collapsed body, or null for an old-shape schedule. Everything
        // else in this method still reads `rows`, which come through the
        // compatibility view and therefore already carry the detail row's
        // payload spread back across the masked days. This parameter is only
        // for the two facts the view does not expose: that the schedule IS
        // collapsed, and its occurrences-ahead value.
        BulkRunScheduleDetail? detail,
        // Why the save that produced this DTO did not collapse the schedule.
        // Null on a plain read.
        string convertRefusalReasons,
        List<ScheduleClient> clientJunctions,
        List<SchedulePostcode> postcodeJunctions,
        // Derived from zone membership, keyed by header ScheduleId
        // (custom-polygons spec 3.4). Was tblSchedulePolygon rows.
        Dictionary<int, List<int>> polygonsByScheduleId,
        Dictionary<int, string> depotNames,
        Dictionary<int, string> speedNames,
        Dictionary<int, string> groupNames,
        Dictionary<int, string> dropOffNames,
        Dictionary<int, string> clientCodes,
        Dictionary<int, string> clientNames,
        // Client ids with no tucClient.Latitude/Longitude. Supplied by the
        // caller because MapGroup is static and must not touch the DB.
        HashSet<int> clientsWithoutGeocode,
        // The any-speed, any-client BulkLinehaulRate rows that bill these
        // legs. Null leaves the leg figures as stored.
        LinehaulPriceBook? linehaulPrices = null,
        // Collection end + pickup time mode per day row (spec 2026-12-09 M6).
        // Not on the view; see LoadDayCollectWindowsAsync. Null = none known.
        Dictionary<int, DayCollectWindow>? collectWindows = null)
    {
        var t = rows[0];

        var linksForHeader = clientJunctions
            .Where(x => x.ScheduleId == header.ScheduleId)
            .OrderBy(x => x.ClientId)
            .ToList();
        var clientIds = linksForHeader.Select(x => x.ClientId).ToList();
        var clientCodesForGroup = clientIds.Select(LookupClientCode).ToList();
        var clientNamesForGroup = clientIds.Select(LookupClientName).ToList();
        var clientLinkedUtcs = linksForHeader
            .Select(x => (DateTime?)x.CreatedUtc)
            .ToList();
        // Computed for every schedule, not just the ones already stored as
        // client origin. The editor decides whether to SHOW it, from the live
        // chain, so the warning appears the moment the operator switches the
        // Depot leg to Client address rather than only after a save and a
        // reopen. Gating it here on the stored OriginType made the list empty
        // at exactly the moment it was needed.
        //
        // Harmless for depot origin: the client's site is never read there, so
        // the field is simply ignored.
        var clientsMissingGeocode = clientIds
            .Where(clientsWithoutGeocode.Contains)
            .Select(id => new ClientGeocodeGapDto(id, LookupClientName(id) ?? $"#{id}"))
            .ToList();
        var legacyClientCode = header.LegacyClientId.HasValue ? LookupClientCode(header.LegacyClientId.Value) : null;
        var postcodeIds = postcodeJunctions
            .Where(x => x.ScheduleId == header.ScheduleId)
            .Select(x => x.PostCode)
            .OrderBy(x => x)
            .ToList();
        var polygonIds = polygonsByScheduleId.TryGetValue(header.ScheduleId, out var derivedPolys)
            ? derivedPolys
            : [];

        var dayWindows = rows
            .OrderBy(r => r.DayOfWeek)
            .Select(r => new DayWindowDto(
                r.BulkRunScheduleId,
                r.DayOfWeek ?? 0,
                FormatTime(r.StartTime),
                FormatTime(r.EndTime),
                r.CutoffDay.HasValue ? (int?)r.CutoffDay.Value : null,
                FormatTime(r.CutoffTime),
                FormatTime(collectWindows?.GetValueOrDefault(r.BulkRunScheduleId)?.PickupWindowEnd),
                collectWindows?.GetValueOrDefault(r.BulkRunScheduleId)?.PickupTimeMode))
            .ToList();

        // M4 / B4: Zones below is one day's set. Report every live day's set
        // too, so a schedule whose days differ is visible as such instead of
        // looking like it has the first day's zones everywhere. Blanked rows
        // (no window) are dropped days and are left out.
        var dayZoneSets = BuildDayZoneSets(rows
            .Where(r => r.StartTime != null)
            .Select(r => (r.BulkRunScheduleId, (int)(r.DayOfWeek ?? 0), (IEnumerable<BulkZoneSchedule>)r.BulkZoneSchedules)));

        var zones = t.BulkZoneSchedules
            .OrderBy(z => z.Zone)
            .Select(z => new ScheduleZoneDto(z.Id, z.ScheduleId, z.Zone, z.Active))
            .ToList();
        var pickupZones = t.BulkPickupZoneSchedules
            .OrderBy(z => z.Zone)
            .Select(z => new ScheduleZoneDto(z.Id, z.ScheduleId, z.Zone, z.Active))
            .ToList();
        // Bug 1 (Steve 2026-09-25): order by travel order, not by Name. The
        // chain editor renders legs in the order this list arrives, and the
        // booking SPs walk the same LegOrder, so a Name sort would show the
        // operator a different order from the one that actually gets
        // dispatched. Legs with no LegOrder sort last, by Id, which mirrors
        // the SPs' ISNULL(LegOrder, 2147483647), Id.
        var linehauls = t.TblBulkScheduleLinehauls
            .OrderBy(l => l.LegOrder ?? int.MaxValue)
            .ThenBy(l => l.Id)
            // Linehaul M2: show the price billing uses. A leg on a run with a
            // rate row is billed from the row, where the leg's own figure may
            // have drifted (prod schedule 99 run 41: leg 62.22, billed 60.00;
            // the LIFEH / LIFEC legs raised 3.7%), so the editor shows the
            // Billed figures. Amount / AmountPercentage stay the stored leg
            // figures: the editor sends them back on save, and a billed
            // figure there would overwrite the leg with the rate's price
            // (review round 2, F1).
            .Select(l =>
            {
                // REVIEW4 F4-1: Billed* only when a rate row prices the leg, so
                // the editor can tell "priced by the tab" from "priced from the
                // leg" even when the two figures happen to match.
                var billed = LinehaulLegPricing.ResolveFigures(l.Amount, l.AmountPercentage, RateFor(l));
                return new ScheduleLinehaulDto(
                    l.Id, l.Name, l.Active, l.Amount, l.AmountPercentage,
                    l.FromDepotId, l.ToDepotId, l.Minutes, l.LinehaulRunId,
                    l.InsertToBulk, l.ApplyDiscount, l.ApplyAddOnPercentage,
                    ParseWeekday(l.WeekDay), l.DepartureAdvanceDays,
                    l.FromClientAddress, l.DropOffLocationId,
                    l.SpeedId, LookupSpeed(l.SpeedId), l.LegOrder, l.ChargePerConsignment,
                    billed.FromRunRate ? billed.Amount : null,
                    billed.FromRunRate ? billed.AmountPercentage : null);
            })
            .ToList();

        return new ScheduleGroupDto(
            header.ScheduleId,
            header.Name, header.LegacyClientId, legacyClientCode,
            t.Region ?? 0, LookupDepot(t.Region),
            t.PickupDepotId, LookupDepot(t.PickupDepotId),
            t.SpeedId, LookupSpeed(t.SpeedId),
            t.ParentSpeedId, LookupSpeed(t.ParentSpeedId),
            t.PostcodeGroupId, LookupGroup(t.PostcodeGroupId),
            t.PickupPostcodeGroupId, LookupGroup(t.PickupPostcodeGroupId),
            t.PickupRatingSpeed,
            // Origin lives on the header, not the day row: it is a property
            // of the schedule, not of a weekday.
            header.OriginType ?? "depot",
            header.OriginRegionId, LookupDepot(header.OriginRegionId),
            clientsMissingGeocode,
            t.AutoBook, t.BookPickup,
            t.ApplyPickupCutoff, t.PickupCutoff,
            t.StorageState, t.DeliveryState, t.PickupBoxDiscount,
            t.DropOffLocationId, LookupDropOff(t.DropOffLocationId),
            t.Description,
            dayWindows, zones, pickupZones, linehauls,
            clientIds, clientCodesForGroup, postcodeIds, polygonIds,
            clientLinkedUtcs, clientNamesForGroup,
            header.DisplayName, header.DisplayDescription, header.IsActive,
            detail != null,
            detail?.OccurrencesAhead,
            convertRefusalReasons,
            header.IsDefault,
            ZoneSetsDiffer(dayZoneSets),
            dayZoneSets,
            header.BlockDefaults,
            AsUtc(header.CreatedUtc),
            header.CreatedBy,
            AsUtc(header.ModifiedDate),
            header.ModifiedBy);

        string LookupClientCode(int id) =>
            clientCodes.TryGetValue(id, out var c) && !string.IsNullOrWhiteSpace(c) ? c : $"#{id}";

        string LookupClientName(int id) =>
            clientNames.TryGetValue(id, out var n) && !string.IsNullOrWhiteSpace(n) ? n : null;

        string LookupDepot(int? id) => id.HasValue && depotNames.TryGetValue(id.Value, out var n) ? n : null;

        string LookupSpeed(int? id) => id.HasValue && speedNames.TryGetValue(id.Value, out var n) ? n : null;

        string LookupGroup(int? id) => id.HasValue && groupNames.TryGetValue(id.Value, out var n) ? n : null;

        string LookupDropOff(int? id) => id.HasValue && dropOffNames.TryGetValue(id.Value, out var n) ? n : null;

        BulkLinehaulRate? RateFor(TblBulkScheduleLinehaul l) => linehaulPrices?.For(header.ScheduleId, l.LinehaulRunId);
    }

    /// <summary>
    /// M4 / B4 (2026-11-10): each day row's ACTIVE delivery zones. Only
    /// Active = 1 rows gate a booking, so an inactive row and a missing row
    /// are the same coverage and do not count as a difference.
    /// </summary>
    private static List<DayZoneSetDto> BuildDayZoneSets(
        IEnumerable<(int DayRowId, int DayOfWeek, IEnumerable<BulkZoneSchedule> Zones)> days) =>
    [
        .. days
            .OrderBy(d => d.DayOfWeek).ThenBy(d => d.DayRowId)
            .Select(d => new DayZoneSetDto(
                d.DayRowId,
                d.DayOfWeek,
                [
                    .. (d.Zones ?? [])
                    .Where(z => z.Active == true)
                    .Select(z => z.Zone).Distinct().OrderBy(z => z)
                ]))
    ];

    private static bool ZoneSetsDiffer(List<DayZoneSetDto> sets) =>
        sets.Select(s => string.Join(",", s.ActiveZones)).Distinct().Count() > 1;

    private static readonly string[] DayAbbrev = ["?", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

    private static string DescribeDayZoneSets(List<DayZoneSetDto> sets) =>
        string.Join("; ", sets.Select(s =>
            $"{(s.DayOfWeek is >= 1 and <= 7 ? DayAbbrev[s.DayOfWeek] : $"day {s.DayOfWeek}")}: "
            + (s.ActiveZones.Count == 0 ? "no active zones" : string.Join(",", s.ActiveZones))));

    private static string FormatTime(TimeSpan? t) =>
        t?.ToString(@"hh\:mm");

    private static int[] ParseWeekday(string wd)
    {
        if (string.IsNullOrWhiteSpace(wd))
        {
            return [0, 0, 0, 0, 0, 0, 0];
        }

        var arr = new int[7];
        for (var i = 0; i < 7 && i < wd.Length; i++)
            arr[i] = wd[i] == '1' ? 1 : 0;
        return arr;
    }

    private static void ValidateUpsert(ScheduleGroupUpsertRequest req)
    {
        if (string.IsNullOrWhiteSpace(req.Name))
        {
            throw new InvalidOperationException("Schedule name is required.");
        }

        if (req.RegionId <= 0)
        {
            throw new InvalidOperationException("Destination depot (Region) is required.");
        }

        if (req.DayWindows == null || req.DayWindows.Count == 0)
        {
            throw new InvalidOperationException("At least one day-window is required.");
        }

        var seenDays = new HashSet<short>();
        foreach (var w in req.DayWindows)
        {
            if (w.DayOfWeek is < 1 or > 7)
            {
                throw new InvalidOperationException($"DayOfWeek must be 1-7 (got {w.DayOfWeek}).");
            }

            if (!seenDays.Add(w.DayOfWeek))
            {
                throw new InvalidOperationException($"Duplicate day-window for day {w.DayOfWeek}.");
            }

            if (string.IsNullOrWhiteSpace(w.StartTime) || string.IsNullOrWhiteSpace(w.EndTime))
            {
                throw new InvalidOperationException($"Day {w.DayOfWeek}: start + end time required.");
            }

            // Optional. Not compared with StartTime: that is the delivery
            // window start, and a collection is normally before it (#1149).
            if (!string.IsNullOrWhiteSpace(w.PickupWindowEnd) && ParseNullableTime(w.PickupWindowEnd) == null)
            {
                throw new InvalidOperationException($"Day {w.DayOfWeek}: collection end '{w.PickupWindowEnd}' is not a time.");
            }

            if (!string.IsNullOrWhiteSpace(w.PickupTimeMode) && NormalisePickupTimeMode(w.PickupTimeMode) == null)
            {
                throw new InvalidOperationException(
                    $"Day {w.DayOfWeek}: pickup time mode must be one of {string.Join(", ", PickupTimeModes)} (got '{w.PickupTimeMode}').");
            }
        }
    }

    /// <summary>
    /// The pickup time modes a schedule day can carry. Same values the client
    /// override's PickupTimeMode uses (ScheduleDetailModal's override section); the database has no
    /// check constraint on either column, so this list is the only gate.
    /// </summary>
    private static readonly string[] PickupTimeModes = ["window", "fixed", "on_demand"];

    /// <summary>Lower-cased known mode, or null for blank / unknown.</summary>
    private static string? NormalisePickupTimeMode(string? mode)
    {
        if (string.IsNullOrWhiteSpace(mode))
        {
            return null;
        }

        var m = mode.Trim().ToLowerInvariant();
        return PickupTimeModes.Contains(m) ? m : null;
    }

    private static string ValidateLinehauls(IEnumerable<ScheduleLinehaulUpsertRequest>? linehauls)
    {
        if (linehauls == null)
        {
            return null;
        }

        var index = 0;
        foreach (var l in linehauls)
        {
            index++;
            var label = string.IsNullOrWhiteSpace(l.Name) ? $"#{index}" : l.Name.Trim();
            if (string.IsNullOrWhiteSpace(l.Name))
            {
                return $"Linehaul {label}: Name is required.";
            }

            if (l.FromClientAddress != true && (!l.FromDepotId.HasValue || l.FromDepotId.Value <= 0))
            {
                return $"Linehaul {label}: From Depot is required.";
            }

            if (!l.ToDepotId.HasValue || l.ToDepotId.Value <= 0)
            {
                return $"Linehaul {label}: To Depot is required.";
            }

            if (l.WeekDay == null || !l.WeekDay.Any(d => d == 1))
            {
                return $"Linehaul {label}: At least one active day is required.";
            }

            // UC #1115: a fraction of the delivery zone rate (0.5 = 50%). Same
            // rule and wording as the editors (linehaulLegRules.ts).
            if (l.AmountPercentage < 0)
            {
                return $"Linehaul {label}: The zone rate percentage cannot be negative.";
            }

            if (l.AmountPercentage > 1)
            {
                return $"Linehaul {label}: Enter a fraction: 0.5 means 50%. 50 would be fifty times the zone rate.";
            }
        }
        return null;
    }

    /// <param name="ordinal">
    /// 1-based position of this leg in the request's Linehauls array, used as
    /// the LegOrder fallback when the caller did not send one explicitly.
    /// </param>
    private static TblBulkScheduleLinehaul MapLinehaulToEntity(ScheduleLinehaulUpsertRequest l, int ordinal) =>
        new()
        {
            Name = l.Name,
            Active = l.Active,
            Amount = l.Amount ?? 0,
            AmountPercentage = l.AmountPercentage ?? 0,
            FromDepotId = l.FromDepotId ?? 0,
            ToDepotId = l.ToDepotId ?? 0,
            InsertToBulk = l.InsertToBulk,
            Minutes = l.Minutes,
            LinehaulRunId = l.LinehaulRunId,
            ApplyDiscount = l.ApplyDiscount,
            ApplyAddOnPercentage = l.ApplyAddOnPercentage,
            WeekDay = string.Join("", (l.WeekDay ?? [0, 0, 0, 0, 0, 0, 0]).Select(d => d == 1 ? '1' : '0')),
            DepartureAdvanceDays = l.DepartureAdvanceDays,
            FromClientAddress = l.FromClientAddress,
            DropOffLocationId = l.DropOffLocationId,
            SpeedId = l.SpeedId,
            LegOrder = l.LegOrder ?? ordinal,
            ChargePerConsignment = l.ChargePerConsignment
        };

    private static TimeSpan ParseTime(string hhmm)
    {
        if (TimeSpan.TryParse(hhmm, out var ts))
        {
            return ts;
        }

        throw new InvalidOperationException($"Invalid time format: '{hhmm}'. Use HH:mm.");
    }

    /// <summary>F11 Phase C (2026-09-24). Parse a nullable HH:mm string
    /// into a TimeSpan?. Mirrors ScheduleOverrideService.ParseNullableTime
    /// so the cutoff-time write path is consistent across services.</summary>
    private static TimeSpan? ParseNullableTime(string hhmm)
    {
        if (string.IsNullOrWhiteSpace(hhmm))
        {
            return null;
        }

        return TimeSpan.TryParse(hhmm, out var ts) ? ts : (TimeSpan?)null;
    }

    /// <summary>F11 Phase C (2026-09-24). Derive the legacy CutoffHours
    /// integer offset from the absolute pair so downstream consumers that
    /// still read the old column (the Schedules NEW list card's
    /// MonCutoffHours/OtherCutoffHours, legacy tenant SPs not yet on
    /// Phase B) keep working. Mirrors the adhoc back-fill script:
    /// Absolute = midnight + StartTime - CutoffHours, so
    /// CutoffHours = StartTime - (dayOffset * 24 + CutoffTime).
    /// Returns 0 when the absolute pair is unset - the row is a legacy
    /// row and CutoffHours is whatever the caller passes in.</summary>
    private static int DeriveLegacyCutoffHours(byte? cutoffDay, TimeSpan? cutoffTime, short? dayOfWeek, TimeSpan? startTime)
    {
        if (!cutoffDay.HasValue || !cutoffTime.HasValue || !dayOfWeek.HasValue || !startTime.HasValue)
        {
            return 0;
        }
        // Day offset: 0 for same-day, -1 for one day prior, wrapping back
        // to -6. Matches fnScheduleForClient's day-offset math.
        var dayOffset = ((cutoffDay.Value - dayOfWeek.Value + 6) % 7) - 6;
        var baselineHours = startTime.Value.TotalHours;
        var cutoffMomentHours = (dayOffset * 24.0) + cutoffTime.Value.TotalHours;
        var offsetHours = baselineHours - cutoffMomentHours;
        return (int)Math.Round(offsetHours);
    }

    // ─── v2 write endpoints (Steve's 2026-09-08 KEVIN-NEW-SCHEDULES-VIEW ──
    // brief Phase 3). Kept dedicated (not routed through UpsertAsync) so
    // the audit trail on link rows carries the exact operator action -
    // "attach" vs "detach" vs "override create" is a different CreatedBy
    // string than "upsert-form-submit" and dispatchers rely on that
    // distinction when reconciling drift.

    /// <summary>
    /// Attach one or more clients to a schedule via the link table.
    /// Idempotent: already-attached client ids are silently skipped.
    /// Under the F1 delta model a client keeps its base link and adds
    /// a delta row when it needs an override; there is no exclusivity
    /// between base attach and override anymore.
    /// </summary>
    public async Task<int> AttachClientsAsync(int scheduleId, IEnumerable<int>? clientIds)
    {
        var ids = (clientIds ?? []).Where(v => v > 0).Distinct().ToList();
        if (ids.Count == 0)
        {
            return 0;
        }

        var header = await Context.BulkRunScheduleHeaders
                         .FirstOrDefaultAsync(h => h.ScheduleId == scheduleId && h.RetiredUtc == null)
                     ?? throw new InvalidOperationException($"Schedule id {scheduleId} not found or retired.");

        // Defensive: verify every id resolves to a real client before we
        // attempt the insert. Without this, a stale UI picker sending a
        // deleted client id would surface as an FK violation - the
        // controller catches DbUpdateException but the error message
        // ("...conflicted with FOREIGN KEY constraint...") is opaque.
        var existingIds = await Context.TucClients.AsNoTracking()
            .Where(c => ids.Contains(c.UcclId))
            .Select(c => c.UcclId)
            .ToListAsync();
        var missing = ids.Except(existingIds).ToList();
        if (missing.Count > 0)
        {
            throw new InvalidOperationException(
                $"Client id(s) {string.Join(", ", missing)} do not exist. Refresh and try again.");
        }

        // Skip already-attached rows.
        var existing = await Context.ScheduleClients.AsNoTracking()
            .Where(sc => sc.ScheduleId == scheduleId && ids.Contains(sc.ClientId))
            .Select(sc => sc.ClientId)
            .ToListAsync();
        var already = new HashSet<int>(existing);

        var now = DateTime.UtcNow;
        var toAdd = ids
            .Where(id => !already.Contains(id))
            .Select(id => new ScheduleClient
            {
                ScheduleId = scheduleId,
                ClientId = id,
                CreatedUtc = now,
                CreatedBy = "RoutedOps:attach"
            })
            .ToList();
        if (toAdd.Count == 0)
        {
            return 0;
        }

        Context.ScheduleClients.AddRange(toAdd);
        await ScheduleHeaderStamp.SaveAndStampAsync(Context, [scheduleId], CurrentContactId(), ScheduleHeaderStamp.NowUtc());
        await RefreshListSummaryEntryAsync(scheduleId);
        return toAdd.Count;
    }

    /// <summary>
    /// Full replace of a schedule's link rows. Adds every id not already
    /// linked; removes every current link not in the new set. Under the
    /// F1 delta model there is no per-client exclusivity - a client can
    /// hold a base link and a delta row simultaneously.
    /// </summary>
    public async Task<(int Added, int Removed)> ReplaceClientsAsync(int scheduleId, IEnumerable<int>? clientIds)
    {
        var desired = (clientIds ?? []).Where(v => v > 0).Distinct().ToList();

        var header = await Context.BulkRunScheduleHeaders
            .FirstOrDefaultAsync(h => h.ScheduleId == scheduleId && h.RetiredUtc == null)
            ?? throw new InvalidOperationException($"Schedule id {scheduleId} not found or retired.");

        if (desired.Count > 0)
        {
            var existingIds = await Context.TucClients.AsNoTracking()
                .Where(c => desired.Contains(c.UcclId))
                .Select(c => c.UcclId)
                .ToListAsync();
            var missing = desired.Except(existingIds).ToList();
            if (missing.Count > 0)
            {
                throw new InvalidOperationException(
                    $"Client id(s) {string.Join(", ", missing)} do not exist. Refresh and try again.");
            }
        }

        // Spec 6.1 rule 3, same test as the upsert path. This endpoint can
        // empty the link set outright, which on a non-default schedule leaves
        // it bookable by nobody.
        if (!header.IsDefault && desired.Count == 0 && !header.LegacyClientId.HasValue)
        {
            throw new InvalidOperationException(
                "A schedule for specific clients needs at least one client. "
                + "Keep a client, or set the schedule to all clients first.");
        }

        var current = await Context.ScheduleClients
            .Where(sc => sc.ScheduleId == scheduleId)
            .ToListAsync();
        var currentIds = new HashSet<int>(current.Select(sc => sc.ClientId));
        var desiredSet = new HashSet<int>(desired);

        var toRemove = current.Where(sc => !desiredSet.Contains(sc.ClientId)).ToList();
        if (toRemove.Count > 0)
        {
            Context.ScheduleClients.RemoveRange(toRemove);
        }

        var now = DateTime.UtcNow;
        var toAdd = desired
            .Where(id => !currentIds.Contains(id))
            .Select(id => new ScheduleClient
            {
                ScheduleId = scheduleId,
                ClientId = id,
                CreatedUtc = now,
                CreatedBy = "RoutedOps:replace"
            })
            .ToList();
        if (toAdd.Count > 0)
        {
            Context.ScheduleClients.AddRange(toAdd);
        }

        if (toAdd.Count > 0 || toRemove.Count > 0)
        {
            await ScheduleHeaderStamp.SaveAndStampAsync(Context, [scheduleId], CurrentContactId(), ScheduleHeaderStamp.NowUtc());
        }

        await RefreshListSummaryEntryAsync(scheduleId);

        return (toAdd.Count, toRemove.Count);
    }

    /// <summary>
    /// Detach one client from a schedule. Idempotent - detaching a
    /// non-attached client is a no-op (returns 0).
    /// </summary>
    public async Task<int> DetachClientAsync(int scheduleId, int clientId)
    {
        var row = await Context.ScheduleClients
            .FirstOrDefaultAsync(sc => sc.ScheduleId == scheduleId && sc.ClientId == clientId);
        if (row == null)
        {
            return 0;
        }

        // Spec 6.1 rule 3. Removing the LAST client from a schedule that is
        // not a default leaves it bookable by nobody, and this endpoint is the
        // easiest way to reach that state: the Clients tab's Remove button
        // goes straight here without passing through the upsert guard.
        var header = await Context.BulkRunScheduleHeaders.AsNoTracking()
            .FirstOrDefaultAsync(h => h.ScheduleId == scheduleId);
        if (header is { IsDefault: false, LegacyClientId: null })
        {
            var remaining = await Context.ScheduleClients.AsNoTracking()
                .CountAsync(sc => sc.ScheduleId == scheduleId && sc.ClientId != clientId);
            if (remaining == 0)
            {
                throw new InvalidOperationException(
                    "This is the only client on a schedule for specific clients. "
                    + "Set the schedule to all clients first, or configure another "
                    + "client before removing this one.");
            }
        }

        Context.ScheduleClients.Remove(row);
        await ScheduleHeaderStamp.SaveAndStampAsync(Context, [scheduleId], CurrentContactId(), ScheduleHeaderStamp.NowUtc());
        await RefreshListSummaryEntryAsync(scheduleId);
        return 1;
    }

    // ─── Schedule Bundles writes (Phase 4 per Steve's brief; Kevin
    // asked for these on 2026-09-15 to complete Phase 1 shipping) ──

    /// <summary>
    /// Create a new Schedule Bundle with an initial member list.
    /// Members are validated to exist as live headers. Bundles are
    /// active by default; description is optional.
    /// </summary>
    public async Task<int> CreateBundleAsync(string name, string? description, IEnumerable<int>? scheduleIds)
    {
        if (string.IsNullOrWhiteSpace(name))
        {
            throw new InvalidOperationException("Bundle name is required.");
        }

        var trimmedName = name.Trim();
        if (await Context.BulkRunScheduleBundles.AsNoTracking().AnyAsync(b => b.Name == trimmedName))
        {
            throw new InvalidOperationException($"A bundle named '{trimmedName}' already exists.");
        }

        var memberIds = (scheduleIds ?? []).Where(v => v > 0).Distinct().ToList();
        if (memberIds.Count > 0)
        {
            var liveIds = await Context.BulkRunScheduleHeaders.AsNoTracking()
                .Where(h => memberIds.Contains(h.ScheduleId) && h.RetiredUtc == null)
                .Select(h => h.ScheduleId)
                .ToListAsync();
            var missing = memberIds.Except(liveIds).ToList();
            if (missing.Count > 0)
            {
                throw new InvalidOperationException($"Schedule ids not found or retired: {string.Join(", ", missing)}.");
            }
        }

        var bundle = new BulkRunScheduleBundle
        {
            Name = trimmedName,
            Description = description?.Trim() ?? string.Empty,
            IsActive = true,
            CreatedUtc = DateTime.UtcNow,
            CreatedBy = "RoutedOps:bundle-create"
        };
        StampBundle(bundle);
        Context.BulkRunScheduleBundles.Add(bundle);
        await Context.SaveChangesAsync();
        InvalidateListSummaryCache();

        foreach (var id in memberIds)
        {
            Context.BulkRunScheduleBundleMembers.Add(new BulkRunScheduleBundleMember
            {
                BundleId = bundle.BundleId,
                ScheduleId = id
            });
        }
        if (memberIds.Count > 0) { await Context.SaveChangesAsync(); InvalidateListSummaryCache(); }

        return bundle.BundleId;
    }

    /// <summary>
    /// Hard-delete a Schedule Bundle + all its members (FK is CASCADE
    /// per migration 20260914140000). Does NOT touch the underlying
    /// schedules or their link rows - only the bundle metadata.
    /// </summary>
    public async Task DeleteBundleAsync(int bundleId)
    {
        var bundle = await Context.BulkRunScheduleBundles
            .FirstOrDefaultAsync(b => b.BundleId == bundleId)
            ?? throw new InvalidOperationException($"Bundle {bundleId} not found.");
        Context.BulkRunScheduleBundles.Remove(bundle);
        await Context.SaveChangesAsync();
        InvalidateListSummaryCache();
    }

    /// <summary>Rename / redescribe a Schedule Bundle.</summary>
    public async Task UpdateBundleAsync(int bundleId, string name, string? description)
    {
        if (string.IsNullOrWhiteSpace(name))
        {
            throw new InvalidOperationException("Bundle name is required.");
        }

        var trimmedName = name.Trim();
        var bundle = await Context.BulkRunScheduleBundles
            .FirstOrDefaultAsync(b => b.BundleId == bundleId)
            ?? throw new InvalidOperationException($"Bundle {bundleId} not found.");
        if (bundle.Name != trimmedName
            && await Context.BulkRunScheduleBundles.AsNoTracking()
                .AnyAsync(b => b.Name == trimmedName && b.BundleId != bundleId))
        {
            throw new InvalidOperationException($"A bundle named '{trimmedName}' already exists.");
        }

        var trimmedDescription = description?.Trim() ?? string.Empty;
        if (bundle.Name == trimmedName && bundle.Description == trimmedDescription)
        {
            // Part F: nothing changed, so nothing to save or stamp.
            return;
        }

        bundle.Name = trimmedName;
        bundle.Description = trimmedDescription;
        StampBundle(bundle);
        await Context.SaveChangesAsync();
        InvalidateListSummaryCache();
    }

    /// <summary>
    /// Part F: who last changed a bundle row or its member list. No
    /// ContactID leaves both columns as they were. Client links are not a
    /// bundle change (D8); they stamp the member schedules instead.
    /// </summary>
    private void StampBundle(BulkRunScheduleBundle bundle)
    {
        var contactId = CurrentContactId();
        if (contactId.HasValue)
        {
            bundle.ModifiedDate = ScheduleHeaderStamp.NowUtc();
            bundle.ModifiedBy = contactId;
        }
    }

    /// <summary>Add member schedules to a bundle. Idempotent.</summary>
    /// <param name="linkExistingClients">When true, every client already on the
    /// bundle (linked to at least one live member) is also linked to each
    /// newly added member, so the bundle stays whole
    /// (SCHEDULE-BUNDLES-UI-2026-10-16 section 4). Idempotent. Defaults are
    /// included on both sides since B3 (2026-11-12), the same rule as
    /// AttachClientsToBundleAsync, so adding a default member does not leave
    /// every client at "on n of m".</param>
    public async Task<int> AddBundleMembersAsync(int bundleId, IEnumerable<int>? scheduleIds, bool linkExistingClients = false)
    {
        var ids = (scheduleIds ?? []).Where(v => v > 0).Distinct().ToList();
        if (ids.Count == 0)
        {
            return 0;
        }

        var bundle = await Context.BulkRunScheduleBundles
                .FirstOrDefaultAsync(b => b.BundleId == bundleId)
            ?? throw new InvalidOperationException($"Bundle {bundleId} not found.");

        var liveIds = await Context.BulkRunScheduleHeaders.AsNoTracking()
            .Where(h => ids.Contains(h.ScheduleId) && h.RetiredUtc == null)
            .Select(h => h.ScheduleId)
            .ToListAsync();
        var missing = ids.Except(liveIds).ToList();
        if (missing.Count > 0)
        {
            throw new InvalidOperationException($"Schedule ids not found or retired: {string.Join(", ", missing)}.");
        }

        var existing = await Context.BulkRunScheduleBundleMembers.AsNoTracking()
            .Where(m => m.BundleId == bundleId && ids.Contains(m.ScheduleId))
            .Select(m => m.ScheduleId)
            .ToListAsync();
        var already = new HashSet<int>(existing);

        var toAdd = ids.Where(id => !already.Contains(id))
            .Select(id => new BulkRunScheduleBundleMember { BundleId = bundleId, ScheduleId = id })
            .ToList();
        if (toAdd.Count == 0)
        {
            return 0;
        }

        // Clients on the bundle BEFORE the new members join: anyone linked to
        // an existing live member. Read first so the new members do not
        // count themselves.
        var clientsOnBundle = new List<int>();
        if (linkExistingClients)
        {
            var existingMemberIds = await Context.BulkRunScheduleBundleMembers.AsNoTracking()
                .Where(m => m.BundleId == bundleId)
                .Select(m => m.ScheduleId)
                .ToListAsync();
            var existingLive = await Context.BulkRunScheduleHeaders.AsNoTracking()
                .Where(h => existingMemberIds.Contains(h.ScheduleId) && h.RetiredUtc == null)
                .Select(h => h.ScheduleId)
                .ToListAsync();
            if (existingLive.Count > 0)
            {
                clientsOnBundle = await Context.ScheduleClients.AsNoTracking()
                    .Where(sc => existingLive.Contains(sc.ScheduleId))
                    .Select(sc => sc.ClientId)
                    .Distinct()
                    .ToListAsync();
            }
        }

        Context.BulkRunScheduleBundleMembers.AddRange(toAdd);
        StampBundle(bundle);

        // BE1: membership alone does not stamp; a member that gains client
        // links does.
        var gainedLinks = new HashSet<int>();
        if (clientsOnBundle.Count > 0)
        {
            // toAdd ids are all live (checked above).
            var newIds = toAdd.Select(m => m.ScheduleId).ToList();
            var alreadyLinked = await Context.ScheduleClients.AsNoTracking()
                .Where(sc => newIds.Contains(sc.ScheduleId) && clientsOnBundle.Contains(sc.ClientId))
                .Select(sc => new { sc.ScheduleId, sc.ClientId })
                .ToListAsync();
            var linkedSet = new HashSet<(int, int)>(alreadyLinked.Select(x => (x.ScheduleId, x.ClientId)));
            var now = DateTime.UtcNow;
            foreach (var sid in newIds)
                foreach (var cid in clientsOnBundle)
                    if (!linkedSet.Contains((sid, cid)))
                    {
                        gainedLinks.Add(sid);
                        Context.ScheduleClients.Add(new ScheduleClient
                        {
                            ScheduleId = sid,
                            ClientId = cid,
                            CreatedUtc = now,
                            CreatedBy = $"RoutedOps:bundle-member-link:{bundleId}"
                        });
                    }
        }

        await ScheduleHeaderStamp.SaveAndStampAsync(Context, gainedLinks, CurrentContactId(), ScheduleHeaderStamp.NowUtc());
        InvalidateListSummaryCache();
        return toAdd.Count;
    }

    /// <summary>
    /// One bundle with its live members and the clients linked to them,
    /// for the bundle modal (SCHEDULE-BUNDLES-UI-2026-10-16 section 4).
    /// A client is "on the bundle" when it has a link row on at least one
    /// live member, defaults included since B3 (2026-11-12); OnMembers /
    /// OfMembers carry the coverage.
    /// </summary>
    public async Task<ScheduleBundleDetailDto> GetBundleDetailAsync(int bundleId)
    {
        var bundle = await Context.BulkRunScheduleBundles.AsNoTracking()
            .FirstOrDefaultAsync(b => b.BundleId == bundleId)
            ?? throw new InvalidOperationException($"Bundle {bundleId} not found.");

        var memberIds = await Context.BulkRunScheduleBundleMembers.AsNoTracking()
            .Where(m => m.BundleId == bundleId)
            .Select(m => m.ScheduleId)
            .ToListAsync();

        var headers = memberIds.Count == 0
            ? []
            : await Context.BulkRunScheduleHeaders.AsNoTracking()
                .Where(h => memberIds.Contains(h.ScheduleId) && h.RetiredUtc == null)
                .OrderBy(h => h.Name)
                .ToListAsync();

        // B3 (2026-11-12): every live member counts, defaults included,
        // because AttachClientsToBundleAsync now links defaults too. Reading
        // non-default members only would hide a client attached to a bundle
        // of defaults, so the attach would look like it did nothing.
        var memberLiveIds = headers.Select(h => h.ScheduleId).ToList();
        var links = memberLiveIds.Count == 0
            ? []
            : await Context.ScheduleClients.AsNoTracking()
                .Where(sc => memberLiveIds.Contains(sc.ScheduleId))
                .ToListAsync();

        var linksBySchedule = links.GroupBy(l => l.ScheduleId).ToDictionary(g => g.Key, g => g.Count());

        // Depot / speed / days come from the day rows (tblBulkRunSchedule view),
        // the same source the Schedules tab summary uses.
        var liveIds = headers.Select(h => h.ScheduleId).ToList();
        var dayRows = liveIds.Count == 0
            ? []
            : await Context.TblBulkRunSchedules.AsNoTracking()
                .Where(r => liveIds.Contains(r.ScheduleId))
                .ToListAsync();
        var depotNames = await Context.TblBulkRegions.AsNoTracking()
            .ToDictionaryAsync(r => r.BulkRegionId, r => r.Name);
        var speedNames = await Context.TucJobTypes.AsNoTracking()
            .ToDictionaryAsync(t => t.UcjtId, t => t.UcjtName);
        var rowsBySchedule = dayRows.GroupBy(r => r.ScheduleId).ToDictionary(g => g.Key, g => g.ToList());

        var members = headers
            .Select(h =>
            {
                rowsBySchedule.TryGetValue(h.ScheduleId, out var rows);
                var first = rows?.OrderBy(r => r.DayOfWeek).FirstOrDefault();
                var days = rows == null
                    ? Array.Empty<int>()
                    : rows.Where(r => r.DayOfWeek.HasValue).Select(r => (int)r.DayOfWeek.Value).Distinct().OrderBy(d => d).ToArray();
                return new ScheduleBundleMemberDto(
                    h.ScheduleId, h.Name, h.IsDefault,
                    linksBySchedule.TryGetValue(h.ScheduleId, out var n) ? n : 0,
                    LookupDepot(first?.Region), LookupSpeed(first?.SpeedId), days);
                string LookupDepot(int? id) => id.HasValue && depotNames.TryGetValue(id.Value, out var d) ? d : null;
                string LookupSpeed(int? id) => id.HasValue && speedNames.TryGetValue(id.Value, out var sp) ? sp : null;
            })
            .ToList();

        var clientIds = links.Select(l => l.ClientId).Distinct().ToList();
        var clientLookup = clientIds.Count == 0
            ? []
            : await Context.TucClients.AsNoTracking()
                .Where(c => clientIds.Contains(c.UcclId))
                .Select(c => new TucClientNameCode { Id = c.UcclId, Code = c.UcclCode, Name = c.UcclName })
                .ToListAsync();
        var byId = clientLookup.ToDictionary(c => c.Id);
        var clients = links
            .GroupBy(l => l.ClientId)
            .Select(g => new ScheduleBundleClientDto(
                g.Key,
                byId.TryGetValue(g.Key, out var c) && !string.IsNullOrWhiteSpace(c.Code) ? c.Code : $"#{g.Key}",
                byId.TryGetValue(g.Key, out var c2) ? c2.Name : null,
                g.Select(l => l.ScheduleId).Distinct().Count(),
                memberLiveIds.Count))
            .OrderByDescending(c => c.OnMembers)
            .ThenBy(c => c.Code)
            .ToList();

        return new ScheduleBundleDetailDto(
            bundle.BundleId, bundle.Name, bundle.Description, bundle.IsActive, members, clients,
            AsUtc(bundle.CreatedUtc), bundle.CreatedBy,
            AsUtc(bundle.ModifiedDate), bundle.ModifiedBy,
            AuditNames.Lookup(await AuditNames.ResolveAsync(Context, [bundle.ModifiedBy]), bundle.ModifiedBy));
    }

    /// <summary>
    /// Remove one client from every member of a bundle. Deletes the
    /// tblScheduleClient rows only, the same as DetachClientAsync does for a
    /// single schedule, so the two paths stay consistent. Returns rows removed.
    ///
    /// B3 (2026-11-12): applies DetachClientAsync's spec 6.1 rule 3 guard to
    /// every member. If this client is the only one on a live non-default
    /// member with no LegacyClientId, nothing is removed and the refusal
    /// names those schedules; before, the member was left bookable by nobody.
    /// </summary>
    public async Task<int> DetachClientFromBundleAsync(int bundleId, int clientId)
    {
        if (clientId <= 0)
        {
            return 0;
        }

        var memberIds = await Context.BulkRunScheduleBundleMembers.AsNoTracking()
            .Where(m => m.BundleId == bundleId)
            .Select(m => m.ScheduleId)
            .ToListAsync();
        if (memberIds.Count == 0)
        {
            return 0;
        }

        var rows = await Context.ScheduleClients
            .Where(sc => memberIds.Contains(sc.ScheduleId) && sc.ClientId == clientId)
            .ToListAsync();
        if (rows.Count == 0)
        {
            return 0;
        }

        var linkedIds = rows.Select(r => r.ScheduleId).Distinct().ToList();
        var guarded = await Context.BulkRunScheduleHeaders.AsNoTracking()
            .Where(h => linkedIds.Contains(h.ScheduleId) && h.RetiredUtc == null
                     && !h.IsDefault && h.LegacyClientId == null)
            .Select(h => new { h.ScheduleId, h.Name })
            .ToListAsync();
        if (guarded.Count > 0)
        {
            var guardedIds = guarded.Select(g => g.ScheduleId).ToList();
            var withOthers = await Context.ScheduleClients.AsNoTracking()
                .Where(sc => guardedIds.Contains(sc.ScheduleId) && sc.ClientId != clientId)
                .Select(sc => sc.ScheduleId)
                .Distinct()
                .ToListAsync();
            var last = guarded.Where(g => !withOthers.Contains(g.ScheduleId))
                .OrderBy(g => g.Name)
                .ToList();
            if (last.Count > 0)
            {
                throw new InvalidOperationException(
                    "This is the only client on "
                    + string.Join(", ", last.Select(g => $"'{g.Name}' (#{g.ScheduleId})"))
                    + ", a schedule for specific clients. Set it to all clients, or add another "
                    + "client to it, before removing this one from the bundle.");
            }
        }

        Context.ScheduleClients.RemoveRange(rows);
        await ScheduleHeaderStamp.SaveAndStampAsync(Context, linkedIds, CurrentContactId(), ScheduleHeaderStamp.NowUtc());
        InvalidateListSummaryCache();
        return rows.Count;
    }

    /// <summary>Remove a schedule from a bundle.</summary>
    public async Task<int> RemoveBundleMemberAsync(int bundleId, int scheduleId)
    {
        var row = await Context.BulkRunScheduleBundleMembers
            .FirstOrDefaultAsync(m => m.BundleId == bundleId && m.ScheduleId == scheduleId);
        if (row == null)
        {
            return 0;
        }

        Context.BulkRunScheduleBundleMembers.Remove(row);
        var bundle = await Context.BulkRunScheduleBundles.FirstOrDefaultAsync(b => b.BundleId == bundleId);
        if (bundle != null)
        {
            StampBundle(bundle);
        }

        await Context.SaveChangesAsync();
        InvalidateListSummaryCache();
        return 1;
    }

    /// <summary>Message for a bundle attach when the bundle has no live
    /// member, which is all the operator can act on.</summary>
    /// <summary>
    /// D4 (2026-11-12): whether a copied schedule starts active when the
    /// caller does not say. False, so a copy is not bookable until someone
    /// switches it on (the copy dialog's Activate box).
    /// </summary>
    public const bool CopyStartsActiveDefault = false;

    public const string EmptyBundleAttachMessage =
        "This bundle has no schedules yet. Add a schedule to the bundle before adding clients.";

    /// <summary>
    /// Attach one or more clients to every live member schedule of a
    /// bundle, defaults included. Returns the number of link rows added.
    ///
    /// B3 (Schedules NEW November feedback, 2026-11-12): default members
    /// used to be skipped, so on a bundle of defaults the attach returned 0
    /// and wrote nothing. Under spec 6.1 a link row on a default means
    /// "configured for this client" (it ranks first within its speed and
    /// is the hook an override hangs off), so there is something to link.
    /// </summary>
    public async Task<int> AttachClientsToBundleAsync(int bundleId, IEnumerable<int>? clientIds)
    {
        var ids = (clientIds ?? []).Where(v => v > 0).Distinct().ToList();
        if (ids.Count == 0)
        {
            return 0;
        }

        var memberScheduleIds = await Context.BulkRunScheduleBundleMembers.AsNoTracking()
            .Where(m => m.BundleId == bundleId)
            .Select(m => m.ScheduleId)
            .ToListAsync();

        var liveMembers = memberScheduleIds.Count == 0
            ? []
            : await Context.BulkRunScheduleHeaders.AsNoTracking()
                .Where(h => memberScheduleIds.Contains(h.ScheduleId) && h.RetiredUtc == null)
                .Select(h => h.ScheduleId)
                .ToListAsync();

        if (liveMembers.Count == 0)
        {
            throw new InvalidOperationException(EmptyBundleAttachMessage);
        }

        // Skip pairs that already exist to keep the operation idempotent.
        var existing = await Context.ScheduleClients.AsNoTracking()
            .Where(sc => liveMembers.Contains(sc.ScheduleId) && ids.Contains(sc.ClientId))
            .Select(sc => new { sc.ScheduleId, sc.ClientId })
            .ToListAsync();
        var existingSet = new HashSet<(int, int)>(existing.Select(x => (x.ScheduleId, x.ClientId)));

        var now = DateTime.UtcNow;
        var toAdd = new List<ScheduleClient>();
        foreach (var sid in liveMembers)
        {
            foreach (var cid in ids)
            {
                if (existingSet.Contains((sid, cid)))
                {
                    continue;
                }

                toAdd.Add(new ScheduleClient
                {
                    ScheduleId = sid,
                    ClientId = cid,
                    CreatedUtc = now,
                    CreatedBy = $"RoutedOps:bundle-attach:{bundleId}"
                });
            }
        }

        if (toAdd.Count > 0)
        {
            Context.ScheduleClients.AddRange(toAdd);
            await ScheduleHeaderStamp.SaveAndStampAsync(
                Context, toAdd.Select(a => a.ScheduleId).Distinct().ToList(), CurrentContactId(), ScheduleHeaderStamp.NowUtc());
        InvalidateListSummaryCache();
        }
        return toAdd.Count;
    }

    private sealed class TucClientNameCode
    {
        public int Id { get; set; }
        public string Code { get; set; }
        public string Name { get; set; }
    }

    /// <summary>Snapshot of a schedule's base values used to diff each
    /// override row (Steve nested-override brief 2026-09-24). The
    /// projection carries only the fields BuildOverrideRows consumes -
    /// keeps the helper signature stable if the row projection grows
    /// later.</summary>
    private readonly record struct OverrideBaseSnapshot(
        byte? CutoffDay,
        TimeSpan? CutoffTime,
        TimeSpan? StartTime,
        TimeSpan? EndTime,
        int? PickupDepotId,
        int? PickupRatingSpeed,
        int? PickupPostcodeGroupId,
        int? DeliverySpeedId,
        int? DeliveryPostcodeGroupId,
        // Spec 2026-12-09 M6: the base day's collection end and pickup time mode.
        TimeSpan? PickupWindowEnd = null,
        string? PickupTimeMode = null);

    private static readonly string[] DayNames = ["", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

    /// <summary>
    /// Build one <see cref="ScheduleOverrideRowDto"/> per client that owns
    /// any delta row on a schedule (Steve nested-override brief 2026-09-24).
    /// Each row's DeltaLabels array carries a human-readable label per
    /// scope+field diff so operators can see what the client differs on
    /// without opening the editor. Rows with no meaningful diff labels
    /// are skipped so the list view stays tidy.
    /// </summary>
    private static List<ScheduleOverrideRowDto> BuildOverrideRows(
        List<BulkRunScheduleOverride> rows,
        BulkRunScheduleHeader header,
        OverrideBaseSnapshot baseSnap,
        int[] activeDays,
        IReadOnlyDictionary<int, string> clientCodes,
        IReadOnlyDictionary<int, string> clientNames,
        IReadOnlyDictionary<int, string> speedNames,
        IReadOnlyDictionary<int, string> postcodeGroupNames,
        IReadOnlyDictionary<int, string> depotNames)
    {
        var results = new List<ScheduleOverrideRowDto>();
        foreach (var g in rows.GroupBy(r => r.ClientId).OrderBy(g => clientCodes.TryGetValue(g.Key, out var cc) ? cc : $"#{g.Key}", StringComparer.OrdinalIgnoreCase))
        {
            var labels = new List<string>();
            foreach (var row in g)
            {
                switch (row.Scope)
                {
                    case BulkRunScheduleOverride.ScopeSchedule:
                        AddScheduleScopeLabels(labels, row, header, baseSnap, activeDays);
                        break;
                    case BulkRunScheduleOverride.ScopeCollection:
                        AddLegScopeLabels(labels, row,
                            baseSpeedId: baseSnap.PickupRatingSpeed,
                            baseZoneGroupId: baseSnap.PickupPostcodeGroupId,
                            baseWindowStart: baseSnap.StartTime,
                            // The base pickup window ends at its collection end when the
                            // day has one, else at EndTime as before M6.
                            baseWindowEnd: baseSnap.PickupWindowEnd ?? baseSnap.EndTime,
                            baseTimeMode: baseSnap.PickupTimeMode,
                            legLabel: "Pickup",
                            speedNames: speedNames,
                            groupNames: postcodeGroupNames);
                        break;
                    case BulkRunScheduleOverride.ScopeDelivery:
                        AddLegScopeLabels(labels, row,
                            baseSpeedId: baseSnap.DeliverySpeedId,
                            baseZoneGroupId: baseSnap.DeliveryPostcodeGroupId,
                            baseWindowStart: null,
                            baseWindowEnd: null,
                            baseTimeMode: null,
                            legLabel: "Delivery",
                            speedNames: speedNames,
                            groupNames: postcodeGroupNames);
                        break;
                    case BulkRunScheduleOverride.ScopeDepot:
                        // Depot scope is reserved by the delta table but has
                        // no dedicated column today. The brief still asks
                        // for a "Depot X (base Y)" label - reuse the leg
                        // SpeedId slot as a placeholder for now; when the
                        // depot column ships this branch swaps to that.
                        if (row.SpeedId.HasValue && row.SpeedId != baseSnap.PickupDepotId)
                        {
                            var newName = depotNames.TryGetValue(row.SpeedId.Value, out var nn) ? nn : $"#{row.SpeedId.Value}";
                            var baseName = baseSnap.PickupDepotId.HasValue && depotNames.TryGetValue(baseSnap.PickupDepotId.Value, out var bn) ? bn : "-";
                            labels.Add($"Depot {newName} (base {baseName})");
                        }
                        break;
                }
            }
            if (labels.Count == 0)
            {
                // No meaningful scoped diff. Per Steve, skip so the list
                // view does not carry noise rows.
                continue;
            }
            var code = clientCodes.TryGetValue(g.Key, out var cCode) ? cCode : null;
            var name = clientNames.TryGetValue(g.Key, out var cName) ? cName : null;
            results.Add(new ScheduleOverrideRowDto(g.Key, code, name, [.. labels]));
        }
        return results;
    }

    private static void AddScheduleScopeLabels(
        List<string> labels,
        BulkRunScheduleOverride row,
        BulkRunScheduleHeader header,
        OverrideBaseSnapshot baseSnap,
        int[] activeDays)
    {
        // Cut-off pair diff. Show whenever either component differs; we
        // format the shown value as "<Day> HH:mm" even when only one half
        // moved so operators see the full new state alongside the base.
        var overrideCutoffDay = row.CutoffDay;
        var overrideCutoffTime = row.CutoffTime;
        var basePairSet = baseSnap.CutoffDay.HasValue || baseSnap.CutoffTime.HasValue;
        var overridePairSet = overrideCutoffDay.HasValue || overrideCutoffTime.HasValue;
        if (overridePairSet
            && (overrideCutoffDay != baseSnap.CutoffDay || overrideCutoffTime != baseSnap.CutoffTime))
        {
            var newLabel = FormatDayTime(overrideCutoffDay, overrideCutoffTime);
            var baseLabel = basePairSet
                ? FormatDayTime(baseSnap.CutoffDay, baseSnap.CutoffTime)
                : "-";
            labels.Add($"Cut-off {newLabel} (base {baseLabel})");
        }

        // WeekDays: override stores a 7-char mask, base derives from
        // activeDays (1=Mon..7=Sun).
        if (!string.IsNullOrEmpty(row.WeekDays))
        {
            var baseMask = ActiveDaysToMask(activeDays);
            if (!string.Equals(row.WeekDays, baseMask, StringComparison.Ordinal))
            {
                labels.Add($"Days {row.WeekDays} (base {baseMask})");
            }
        }

        if (!string.IsNullOrEmpty(row.DisplayName)
            && !string.Equals(row.DisplayName, header.DisplayName, StringComparison.Ordinal))
        {
            var baseLabel = string.IsNullOrEmpty(header.DisplayName) ? header.Name : header.DisplayName;
            labels.Add($"Display name {row.DisplayName} (base {baseLabel})");
        }

        if (!string.IsNullOrEmpty(row.DisplayDescription)
            && !string.Equals(row.DisplayDescription, header.DisplayDescription, StringComparison.Ordinal))
        {
            // Long-text: avoid dumping full description text into the
            // hint. Just note that the copy is overridden.
            labels.Add("Display description overridden");
        }

        if (row.IsActive.HasValue && row.IsActive.Value != header.IsActive)
        {
            var newLabel = row.IsActive.Value ? "true" : "false";
            var baseLabel = header.IsActive ? "true" : "false";
            labels.Add($"Active {newLabel} (base {baseLabel})");
        }
    }

    private static void AddLegScopeLabels(
        List<string> labels,
        BulkRunScheduleOverride row,
        int? baseSpeedId,
        int? baseZoneGroupId,
        TimeSpan? baseWindowStart,
        TimeSpan? baseWindowEnd,
        string? baseTimeMode,
        string legLabel,
        IReadOnlyDictionary<int, string> speedNames,
        IReadOnlyDictionary<int, string> groupNames)
    {
        if (row.SpeedId.HasValue && row.SpeedId != baseSpeedId)
        {
            var newName = speedNames.TryGetValue(row.SpeedId.Value, out var nn) ? nn : $"#{row.SpeedId.Value}";
            var baseName = baseSpeedId.HasValue && speedNames.TryGetValue(baseSpeedId.Value, out var bn) ? bn : "-";
            labels.Add($"{legLabel} speed {newName} (base {baseName})");
        }
        if (row.ZoneGroupId.HasValue && row.ZoneGroupId != baseZoneGroupId)
        {
            var newName = groupNames.TryGetValue(row.ZoneGroupId.Value, out var nn) ? nn : $"#{row.ZoneGroupId.Value}";
            var baseName = baseZoneGroupId.HasValue && groupNames.TryGetValue(baseZoneGroupId.Value, out var bn) ? bn : "-";
            labels.Add($"{legLabel} zone group {newName} (base {baseName})");
        }
        // The base day has carried a PickupTimeMode since spec 2026-12-09 M6
        // (migration 20261210180000). Label the override only when it differs
        // from the base, and name the base value ("-" when the base has none).
        if (!string.IsNullOrEmpty(row.PickupTimeMode)
            && !string.Equals(row.PickupTimeMode, baseTimeMode, StringComparison.OrdinalIgnoreCase))
        {
            labels.Add($"{legLabel} mode {row.PickupTimeMode} (base {(string.IsNullOrEmpty(baseTimeMode) ? "-" : baseTimeMode)})");
        }
        if (row.PickupWindowStart.HasValue || row.PickupWindowEnd.HasValue)
        {
            var newStart = FormatTimeOrDash(row.PickupWindowStart);
            var newEnd = FormatTimeOrDash(row.PickupWindowEnd);
            var baseStart = FormatTimeOrDash(baseWindowStart);
            var baseEnd = FormatTimeOrDash(baseWindowEnd);
            if (row.PickupWindowStart != baseWindowStart || row.PickupWindowEnd != baseWindowEnd)
            {
                labels.Add($"{legLabel} window {newStart}-{newEnd} (base {baseStart}-{baseEnd})");
            }
        }
    }

    private static string ActiveDaysToMask(int[] activeDays)
    {
        var buf = new char[7];
        for (var i = 0; i < 7; i++) buf[i] = '0';
        foreach (var d in activeDays)
        {
            if (d is >= 1 and <= 7)
            {
                buf[d - 1] = '1';
            }
        }
        return new string(buf);
    }

    private static string FormatDayTime(byte? day, TimeSpan? time)
    {
        var dayLabel = day is >= 1 and <= 7 ? DayNames[day.Value] : "-";
        var timeLabel = time.HasValue ? time.Value.ToString(@"hh\:mm") : "-";
        return $"{dayLabel} {timeLabel}";
    }

    private static string FormatTimeOrDash(TimeSpan? time)
        => time.HasValue ? time.Value.ToString(@"hh\:mm") : "-";
}
