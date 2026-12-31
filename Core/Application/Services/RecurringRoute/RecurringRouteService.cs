using System.Security.Claims;
using Dapper;
using Microsoft.Data.SqlClient;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Storage;
using RoutedOperations.Core.Application.Dtos.RecurringRoute;
using RoutedOperations.Core.Application.Services.BulkPolygon;
using RoutedOperations.Core.Application.Services.Courier;
using RoutedOperations.Core.Domain;
using RoutedOperations.Core.Domain.Despatch;
using Serilog;
using RouteEntity = RoutedOperations.Core.Domain.Despatch.Route;

namespace RoutedOperations.Core.Application.Services.RecurringRoute;

/// <summary>The route's master booking is not the one the caller saw, so a
/// tote change was refused with nothing written. The controller answers 409.</summary>
public sealed class RouteMasterChangedException(string message) : InvalidOperationException(message);

/// <summary>
/// Recurring routes module. Reuses the Configurator's existing Route /
/// ZipPolygon / Dispatch_RouteRoster tables so a route created here shows
/// up cleanly in DF Admin + drives the downstream prebook cron the same
/// way Configurator does.
///
/// TargetType convention (same as Configurator):
///   1 = Courier (DefaultCourierId set)
///   2 = Agent   (DefaultAgentId set, agent.IsNetworkPartner=0)
///   3 = Network Partner (DefaultAgentId set, agent.IsNetworkPartner=1)
/// </summary>
public class RecurringRouteService(
    IDbContextFactory<DynamicDespatchDbContext> contextFactory,
    IHttpContextAccessor httpContextAccessor,
    Branches.IBranchScopeGuard? branchGuard = null)
    : BaseService(contextFactory)
{
    // ─── ROUTES ────────────────────────────────────────────────────────────

    public async Task<List<RouteDto>> GetAllAsync()
    {
        var rows = await Context.Routes
            .AsNoTracking()
            .Include(r => r.ZipPolygons)
            .Include(r => r.BulkRunPolygons)
            .Include(r => r.DispatchRouteRosters)
            .Include(r => r.Schedules)
            .OrderByDescending(r => r.Active)
            .ThenBy(r => r.Name)
            .ToListAsync();

        // Resolve default-target names + schedule names + counts in parallel
        // via multiple DbContexts. Sequential the 5 enrichment queries were
        // 5x the round-trip latency of the slowest one; parallel we pay
        // roughly the slowest single query. Each Task uses its own context
        // because a single DbContext isn't thread-safe.
        var courierIds = rows.Where(r => r is { DefaultTargetType: 1, DefaultCourierId: not null })
            .Select(r => r.DefaultCourierId!.Value).Distinct().ToList();
        var agentIds = rows.Where(r => r.DefaultTargetType is 2 or 3 && r.DefaultAgentId.HasValue)
            .Select(r => r.DefaultAgentId!.Value).Distinct().ToList();
        var scheduleIds = rows
            .SelectMany(r => r.Schedules.Select(s => s.BulkRunScheduleId))
            .Distinct().ToList();
        var routeIds = rows.Select(r => r.RouteId).ToList();
        // Feature 5.1. Route.DepotId is a bare scalar with no navigation
        // property on purpose (see Route.Direction.cs), so the name is
        // resolved here the same way courier and agent names already are.
        var depotIds = rows.Where(r => r.DepotId.HasValue)
            .Select(r => r.DepotId!.Value).Distinct().ToList();

        var couriersTask = Task.Run(async () =>
        {
            if (courierIds.Count == 0)
            {
                return new Dictionary<int, string>();
            }

            await using var ctx = await contextFactory.CreateDbContextAsync();
            return await ctx.TucCouriers.AsNoTracking()
                .Where(c => courierIds.Contains(c.UccrId))
                .ToDictionaryAsync(c => c.UccrId, c => $"{c.Code} {c.UccrName}".Trim());
        });
        var agentsTask = Task.Run(async () =>
        {
            if (agentIds.Count == 0)
            {
                return new Dictionary<int, string>();
            }

            await using var ctx = await contextFactory.CreateDbContextAsync();
            return await ctx.TucAgents.AsNoTracking()
                .Where(a => agentIds.Contains(a.UcagId))
                .ToDictionaryAsync(a => a.UcagId, a => a.UcagName ?? string.Empty);
        });
        var depotsTask = Task.Run(async () =>
        {
            if (depotIds.Count == 0)
            {
                return new Dictionary<int, string>();
            }

            await using var ctx = await contextFactory.CreateDbContextAsync();
            return await ctx.TblBulkRegions.AsNoTracking()
                .Where(d => depotIds.Contains(d.BulkRegionId))
                .ToDictionaryAsync(d => d.BulkRegionId, d => d.Name ?? string.Empty);
        });
        var scheduleMapTask = BuildScheduleLookupAsync(scheduleIds);
        var bookingCountsTask = Task.Run(async () =>
        {
            if (routeIds.Count == 0)
            {
                return new Dictionary<int, int>();
            }

            await using var ctx = await contextFactory.CreateDbContextAsync();
            return await ctx.TucJobBookings.AsNoTracking()
                // No UcbkDone term: Done = 1 only means this cycle's job has been created.
                .Where(b => b.RouteId != null && routeIds.Contains(b.RouteId.Value)
                            && b.UcbkActive == true)
                .GroupBy(b => b.RouteId!.Value)
                .Select(g => new { RouteId = g.Key, Count = g.Count() })
                .ToDictionaryAsync(x => x.RouteId, x => x.Count);
        });
        var mappedStopsTask = Task.Run(async () =>
        {
            if (routeIds.Count == 0)
            {
                return new Dictionary<int, int>();
            }

            await using var ctx = await contextFactory.CreateDbContextAsync();
            return await ctx.TblBulkJobs.AsNoTracking()
                .Where(j => j.RouteId != null && routeIds.Contains(j.RouteId.Value) && !j.Void)
                .GroupBy(j => j.RouteId!.Value)
                .Select(g => new { RouteId = g.Key, Count = g.Count() })
                .ToDictionaryAsync(x => x.RouteId, x => x.Count);
        });

        // Final-mile masters, one query for the whole page. A final-mile master
        // is the route-keyed twin of a linehaul one: IsLinehaulMaster with a
        // RouteId and NO LinehaulRunId. The flag is reused rather than renamed
        // (spec 4.1), and that NULL run id is the only thing separating the two
        // kinds, so it is in every predicate that touches them.
        var mastersTask = Task.Run(async () =>
        {
            if (routeIds.Count == 0)
            {
                return new Dictionary<int, (int Id, string Label, byte Mode)>();
            }

            await using var ctx = await contextFactory.CreateDbContextAsync();
            var rows = await ctx.TucJobBookings.AsNoTracking()
                .Where(b => b.RouteId != null && routeIds.Contains(b.RouteId.Value)
                            && b.IsLinehaulMaster && b.LinehaulRunId == null)
                .Select(b => new
                {
                    RouteId = b.RouteId!.Value,
                    b.UcbkId,
                    b.UcbkJobNumber,
                    b.CustomJobName,
                    ClientName = b.UcbkClient != null ? b.UcbkClient.UcclName : null,
                    b.FinalMileDeliveryMode
                })
                .ToListAsync();
            return rows
                .GroupBy(x => x.RouteId)
                .ToDictionary(g => g.Key, g =>
                {
                    var m = g.OrderBy(x => x.UcbkId).First();
                    var name = m.CustomJobName ?? m.ClientName;
                    var label = string.IsNullOrWhiteSpace(name)
                        ? (m.UcbkJobNumber ?? $"Booking #{m.UcbkId}")
                        : $"{m.UcbkJobNumber} - {name}";
                    return (Id: m.UcbkId, Label: label, Mode: m.FinalMileDeliveryMode);
                });
        });

        await Task.WhenAll(couriersTask, agentsTask, depotsTask, scheduleMapTask, bookingCountsTask, mappedStopsTask, mastersTask);
        var couriers = couriersTask.Result;
        var agents = agentsTask.Result;
        var depots = depotsTask.Result;
        var scheduleMap = scheduleMapTask.Result;
        var bookingCounts = bookingCountsTask.Result;
        var mappedStopsCounts = mappedStopsTask.Result;
        var masters = mastersTask.Result;

        return
        [
            .. rows.Select(r =>
            {
                var (targetId, targetName) = ResolveTarget(r, couriers, agents);
                var schedules = r.Schedules
                    .Select(s => scheduleMap.GetValueOrDefault(s.BulkRunScheduleId))
                    .Where(x => x is not null)
                    .Select(x => x!)
                    .OrderBy(x => x.Name)
                    .ToList();
                var primary = schedules.FirstOrDefault();
                return new RouteDto(
                    r.RouteId,
                    r.Name ?? string.Empty,
                    r.Area ?? string.Empty,
                    r.DefaultTargetType,
                    targetId,
                    targetName,
                    primary?.ScheduleId,
                    primary?.Name ?? string.Empty,
                    primary?.Window ?? string.Empty,
                    schedules,
                    r.Active,
                    [
                        .. r.ZipPolygons
                            .OrderBy(z => z.Zip)
                            .Select(z => new RouteZipcodeDto(z.ZipPolygonId, z.Zip ?? string.Empty))
                    ],
                    [
                        .. r.BulkRunPolygons
                            .Where(p => p.Active)
                            .OrderBy(p => p.Name)
                            .Select(p => new RouteBulkPolygonDto(
                                p.PolygonId, p.Name ?? string.Empty,
                                p.CentroidLatitude, p.CentroidLongitude))
                    ],
                    r.DispatchRouteRosters.Count(rr => rr.IsActive),
                    bookingCounts.GetValueOrDefault(r.RouteId),
                    mappedStopsCounts.GetValueOrDefault(r.RouteId),
                    // Written with DateTime.UtcNow; the column carries no kind.
                    DateTime.SpecifyKind(r.CreatedAt, DateTimeKind.Utc),
                    r.UpdatedAt is { } updated ? DateTime.SpecifyKind(updated, DateTimeKind.Utc) : null,
                    // Feature 5.1
                    r.Direction,
                    r.DepotId,
                    r.DepotId.HasValue
                        ? depots.GetValueOrDefault(r.DepotId.Value, string.Empty)
                        : string.Empty,
                    BuildOrigin(r),
                    masters.TryGetValue(r.RouteId, out var fm) ? fm.Id : null,
                    masters.TryGetValue(r.RouteId, out var fml) ? fml.Label : null,
                    // 1 when the route has no master yet, which is what the column
                    // defaults to anyway, so the editor opens on "accept sealed
                    // totes" rather than on an empty radio pair.
                    masters.TryGetValue(r.RouteId, out var fmm) ? fmm.Mode : (byte)1,
                    r.LinkedSchedulesOnly,
                    r.CreatedBy,
                    r.UpdatedBy);
            })
        ];
    }

    /// <summary>Live jobs materialised on this route (Mapped Stops drill-down
    /// list). Same not-void rule as the Linehaul equivalent so the count
    /// + drill-down agree. Reuses the existing BulkJobListItemDto shape so
    /// the frontend can share the drill-down component with Linehaul.</summary>
    public async Task<List<Dtos.RecurringLinehaul.BulkJobListItemDto>> GetMappedStopsAsync(int routeId)
    {
        var q =
            // Bug 3: this shares BulkJobListItemDto and the MappedStopsDrilldown
            // component with the Linehaul tab, so it has to stamp Source even
            // though it only reads one table. Route stops are keyed on RouteId,
            // not LinehaulRunId, and every tenant currently has zero rows with a
            // RouteId in tucJob / tucJobArchive (checked on all four 2026-09-30),
            // so there is no second source to union here yet. If route stamping
            // ever reaches tucJob, this needs the same treatment as the linehaul
            // list. Note Bug 2 deliberately nulls RouteId on linehaul legs, so LH
            // legs are expected to be absent from this list.
            from j in Context.TblBulkJobs.AsNoTracking()
            where j.RouteId == routeId && !j.Void
            join t in Context.TucJobTypes.AsNoTracking() on j.Speed equals t.UcjtId into ts
            from t in ts.DefaultIfEmpty()
            join g in Context.TucJobTypeGroupings.AsNoTracking() on t.GroupingId equals g.GroupingId into gs
            from g in gs.DefaultIfEmpty()
            join s in Context.Set<TucJobStatus>().AsNoTracking() on j.JobStatus equals s.UcjsId into ss
            from s in ss.DefaultIfEmpty()
            orderby j.BookDate descending, j.BookTime descending
            select new Dtos.RecurringLinehaul.BulkJobListItemDto
            {
                Id = j.BulkJobId,
                Source = Dtos.RecurringLinehaul.JobSources.Bulk,
                JobNumber = j.JobNumber ?? string.Empty,
                Pickup = j.FromAddress,
                Drop = j.ToAddress,
                SpeedId = j.Speed,
                SpeedShortName = t == null ? string.Empty : (t.ShortName ?? string.Empty),
                SpeedName = t == null ? string.Empty : (t.UcjtName ?? string.Empty),
                SpeedGroupingId = t == null ? null : t.GroupingId,
                SpeedGroupingName = g == null ? null : g.GroupingName,
                BookDate = j.BookDate.ToString("yyyy-MM-dd"),
                BookTime = j.BookTime.ToString("HH:mm"),
                StatusName = s == null ? null : s.UcjsName
            };
        return await q.ToListAsync();
    }

    /// <summary>Live recurring bookings bound to this route (read-only).
    /// Powers the collapsible "Bookings on this route" section in the Route
    /// editor modal. Mirrors Configurator's TenantRouteService.GetBookingsAsync.</summary>
    public async Task<List<RouteBookingDto>> GetBookingsAsync(int routeId)
    {
        return await Context.TucJobBookings.AsNoTracking()
            // No UcbkDone term: Done = 1 only means this cycle's job has been created.
            .Where(b => b.RouteId == routeId && b.UcbkActive == true)
            .OrderBy(b => b.UcbkNextDue ?? b.UcbkFirstDue ?? b.UcbkTime)
            .Take(200)
            .Select(b => new RouteBookingDto(
                b.UcbkId,
                b.UcbkClient != null ? (b.UcbkClient.UcclName ?? string.Empty) : string.Empty,
                string.Empty,   // pickup window: no start-of-window column on tucJobBooking; fill from Days/UcbkTime downstream if needed
                b.UcbkDays ?? string.Empty,
                b.UcbkNextDue ?? b.UcbkFirstDue))
            .ToListAsync();
    }

    /// <summary>Groups tblBulkRunSchedule rows (one per DoW) into a
    /// per-representative-id lookup that also aggregates the days list
    /// under each group's representative id. Mirrors the group-by used in
    /// GetSchedulesLookupAsync so the picker and the read-side agree on
    /// which id represents which group.</summary>
    private async Task<Dictionary<int, RouteScheduleDto>> BuildScheduleLookupAsync(List<int> scheduleIds)
    {
        if (scheduleIds.Count == 0)
        {
            return new Dictionary<int, RouteScheduleDto>();
        }

        // Load the identity fields for the specific schedule ids so we can
        // find each one's peer rows (same schedule, other days-of-week).
        var reps = await Context.TblBulkRunSchedules
            .AsNoTracking()
            .Where(s => scheduleIds.Contains(s.BulkRunScheduleId))
            .Select(s => new
            {
                s.BulkRunScheduleId, s.Name, s.StartTime, s.EndTime,
                s.ClientId, s.Region, s.SpeedId, s.DayOfWeek, s.ScheduleId
            })
            .ToListAsync();

        // Second pass: pull EVERY row that matches any representative's
        // group so we can list all bound days-of-week per schedule.
        var repKeys = reps
            .Select(s => new { s.Name, s.StartTime, s.EndTime, s.ClientId, s.Region, s.SpeedId })
            .Distinct()
            .ToList();
        var names = repKeys.Select(k => k.Name).Distinct().ToList();
        var siblings = await Context.TblBulkRunSchedules
            .AsNoTracking()
            .Where(s => names.Contains(s.Name))
            .Select(s => new
            {
                s.BulkRunScheduleId, s.Name, s.StartTime, s.EndTime,
                s.ClientId, s.Region, s.SpeedId, s.DayOfWeek
            })
            .ToListAsync();
        var siblingsByKey = siblings
            .GroupBy(s => new { s.Name, s.StartTime, s.EndTime, s.ClientId, s.Region, s.SpeedId })
            .ToDictionary(
                g => g.Key,
                g => g.Where(x => x.DayOfWeek.HasValue).Select(x => (int)x.DayOfWeek!.Value).OrderBy(x => x).ToList());

        var result = new Dictionary<int, RouteScheduleDto>();
        foreach (var s in reps)
        {
            var days = siblingsByKey.GetValueOrDefault(
                new { s.Name, s.StartTime, s.EndTime, s.ClientId, s.Region, s.SpeedId },
                []);
            result[s.BulkRunScheduleId] = new RouteScheduleDto(
                s.BulkRunScheduleId,
                s.Name ?? string.Empty,
                FormatWindow(s.StartTime, s.EndTime),
                days,
                s.ScheduleId);
        }
        return result;
    }

    // ── Final-mile master job (spec 4.1 / 4.7) ──────────────────────────
    //
    // The route-keyed twin of RecurringLinehaulService.ApplyMasterBookingAsync,
    // and deliberately the same shape so the two read as one idea: demote any
    // current master for this route, then promote the chosen booking.
    //
    // Three things differ from the linehaul version, each because a route is
    // not a run:
    //   * The key is RouteId with LinehaulRunId left NULL. That NULL is what
    //     stops a final-mile master ever being picked up by a linehaul query
    //     and vice versa.
    //   * Promoting a booking that is currently a LINEHAUL master would quietly
    //     take it off its run, so that is refused here rather than silently
    //     done. The picker warns, but the API is what has to be unfoolable.
    //   * The courier is NOT inherited. A linehaul master takes the run's
    //     courier; a final-mile master gets its driver from the route's roster
    //     through uspPrebookSet like any other route booking, so writing one
    //     here would fight the roster.
    private async Task ApplyMasterBookingAsync(int routeId, int? masterBookingId, byte? deliveryMode)
    {
        // Null means "leave it alone", so a save that never mentions the master
        // cannot demote one. 0 is the explicit clear.
        if (masterBookingId is null && deliveryMode is null)
        {
            return;
        }

        var current = await Context.TucJobBookings
            .Where(b => b.RouteId == routeId && b.IsLinehaulMaster && b.LinehaulRunId == null)
            .ToListAsync();

        if (masterBookingId is null)
        {
            // Mode only. Nothing to write it to without a master.
            if (current.Count == 0)
            {
                return;
            }

            foreach (var b in current) b.FinalMileDeliveryMode = deliveryMode!.Value;
            return;
        }

        var wanted = masterBookingId.Value;

        if (wanted == 0)
        {
            // TODO(fmr-Q1): this is also the path the Route editor's "Use tote
            // scanning on this route" switch takes when it is turned off. The
            // demoted booking keeps building jobs with no courier or route.
            // Whether it should also stop is open with Steve; keep today's
            // demote exactly until he answers.
            foreach (var b in current) Demote(b);
            return;
        }

        var booking = current.FirstOrDefault(b => b.UcbkId == wanted)
                      ?? await Context.TucJobBookings.FirstOrDefaultAsync(b => b.UcbkId == wanted);
        if (booking is null)
        {
            throw new InvalidOperationException($"Booking {wanted} not found.");
        }

        if (booking is { IsLinehaulMaster: true, LinehaulRunId: not null })
        {
            throw new InvalidOperationException(
                $"Booking {wanted} is the master job of a linehaul run. "
                + "Clear it there first, or choose a different booking.");
        }

        foreach (var b in current.Where(b => b.UcbkId != wanted))
            Demote(b);

        booking.RouteId = routeId;
        booking.IsLinehaulMaster = true;
        booking.LinehaulRunId = null;
        if (deliveryMode is not null)
        {
            booking.FinalMileDeliveryMode = deliveryMode.Value;
        }

        return;

        // Demoting clears RouteId as well as the flag, which is what makes the
        // operation reversible from the UI. Promoting SETS RouteId (spec 4.1),
        // and the Route editor's only booking list is read-only, so a demote
        // that left the binding behind would be a field this app can set and
        // never unset - which is exactly how the 21 Oct browser test left a
        // test booking stuck on a route with no way back.
        //
        // The cost, stated rather than hidden: a booking that was ALREADY
        // bound to this route before it was promoted loses that binding when
        // it is demoted. Rare, and the symmetric behaviour is worth more than
        // preserving it, but it is a real trade and not an oversight. The
        // linehaul twin makes the same one with LinehaulRunId.
        void Demote(TucJobBooking b)
        {
            b.IsLinehaulMaster = false;
            b.RouteId = null;
        }
    }

    /// <summary>Bookings the Route editor's master picker can offer, searched
    /// by text the way the linehaul picker searches.
    ///
    /// NOT the same thing as GetBookingsAsync, which lists bookings already
    /// carrying this RouteId. A final-mile master has to be found and promoted
    /// before it carries one, and on Medical no booking carries route 15 at
    /// all, so a picker fed from that list would be empty on the one route
    /// this feature exists for.</summary>
    public async Task<List<RouteLinkableBookingDto>> SearchLinkableBookingsAsync(int routeId, string? q)
    {
        var term = (q ?? string.Empty).Trim();
        if (term.Length < 2)
        {
            return [];
        }

        return await Context.TucJobBookings.AsNoTracking()
            .Where(b => b.UcbkActive == true && b.ParentId == null)
            .Where(b =>
                b.UcbkJobNumber.Contains(term) ||
                (b.CustomJobName != null && b.CustomJobName.Contains(term)) ||
                (b.UcbkClient != null && b.UcbkClient.UcclName != null && b.UcbkClient.UcclName.Contains(term)) ||
                (b.FromAddressStreetName != null && b.FromAddressStreetName.Contains(term)) ||
                (b.ToAddressStreetName != null && b.ToAddressStreetName.Contains(term)) ||
                (b.PickupAddressLine1 != null && b.PickupAddressLine1.Contains(term)) ||
                (b.DeliveryAddressLine1 != null && b.DeliveryAddressLine1.Contains(term)))
            .OrderByDescending(b => b.UcbkJobNumber == term)
            .ThenByDescending(b => b.UcbkJobNumber.StartsWith(term))
            .ThenByDescending(b => b.UcbkTime)
            .Take(50)
            .Select(b => new RouteLinkableBookingDto
            {
                BookingId = b.UcbkId,
                JobNumber = b.UcbkJobNumber ?? string.Empty,
                JobName = b.CustomJobName,
                ClientName = b.UcbkClient != null ? b.UcbkClient.UcclName : null,
                PickupSummary = b.PickupAddressLine1,
                DeliverySummary = b.DeliveryAddressLine1,
                LinkedRouteId = b.IsLinehaulMaster && b.LinehaulRunId == null ? b.RouteId : null,
                IsMaster = b.IsLinehaulMaster,
                LinkedToThisRoute = b.IsLinehaulMaster && b.LinehaulRunId == null && b.RouteId == routeId,
                IsLinehaulMasterElsewhere = b.IsLinehaulMaster && b.LinehaulRunId != null
            })
            .ToListAsync();
    }

    public async Task<RouteDto?> GetByIdAsync(int id)
    {
        var route = await Context.Routes
            .AsNoTracking()
            .Include(r => r.ZipPolygons)
            .Include(r => r.DispatchRouteRosters)
            .FirstOrDefaultAsync(r => r.RouteId == id);
        if (route is null)
        {
            return null;
        }

        // Fall through to the resolve-target logic used by GetAll by re-using
        // a single-item pass through the collective resolver - low volume,
        // simpler than duplicating the follow-up-lookup dance inline.
        var all = await GetAllAsync();
        return all.FirstOrDefault(r => r.RouteId == id);
    }

    public async Task<RouteDto> CreateAsync(UpsertRouteRequest req)
    {
        ValidateUpsert(req);
        var (courierId, agentId) = SplitTarget(req.DefaultTargetType, req.DefaultTargetId);
        await EnsureNotClientDriverAsync(courierId);

        var route = new RouteEntity
        {
            Name = req.Name.Trim(),
            Area = req.Area?.Trim() ?? string.Empty,
            DefaultTargetType = req.DefaultTargetType,
            DefaultCourierId = courierId,
            DefaultAgentId = agentId,
            Active = req.Active,
            LinkedSchedulesOnly = req.LinkedSchedulesOnly ?? false,
            CreatedAt = DateTime.UtcNow,
            CreatedBy = CurrentUser()
        };
        ApplyDirection(route, req.Direction, req.DepotId, req.Origin);
        await AttachZipsAsync(route, req.ZipPolygonIds);
        await AttachBulkPolygonsAsync(route, req.BulkPolygonIds ?? []);
        await AttachSchedulesAsync(route, req.ScheduleIds ?? []);
        EnsureLinkedScheduleWhenRequired(route);
        Context.Routes.Add(route);
        await Context.SaveChangesAsync();
        // After the save, because the route needs an id before a booking can
        // point at it.
        await ApplyMasterBookingAsync(route.RouteId, req.MasterBookingId, req.FinalMileDeliveryMode);
        await Context.SaveChangesAsync();
        Log.Information("Route {Id} ({Name}) created with {Zips} zip(s), {Custom} bulk polygon(s), {Scheds} schedule(s)",
            route.RouteId, route.Name, route.ZipPolygons.Count, route.BulkRunPolygons.Count, route.Schedules.Count);
        return (await GetByIdAsync(route.RouteId))!;
    }

    public async Task<RouteDto?> UpdateAsync(int id, UpsertRouteRequest req)
    {
        ValidateUpsert(req);
        var route = await Context.Routes
            .Include(r => r.ZipPolygons)
            .Include(r => r.BulkRunPolygons)
            .Include(r => r.Schedules)
            .FirstOrDefaultAsync(r => r.RouteId == id);
        if (route is null)
        {
            return null;
        }

        var (courierId, agentId) = SplitTarget(req.DefaultTargetType, req.DefaultTargetId);
        await EnsureNotClientDriverAsync(courierId);

        route.Name = req.Name.Trim();
        route.Area = req.Area?.Trim() ?? string.Empty;
        route.DefaultTargetType = req.DefaultTargetType;
        route.DefaultCourierId = courierId;
        route.DefaultAgentId = agentId;
        route.Active = req.Active;
        route.LinkedSchedulesOnly = req.LinkedSchedulesOnly ?? route.LinkedSchedulesOnly;
        route.UpdatedAt = DateTime.UtcNow;
        route.UpdatedBy = CurrentUser();
        ApplyDirection(route, req.Direction, req.DepotId, req.Origin);

        // Replace zip coverage wholesale (matches Configurator UPDATE contract).
        route.ZipPolygons.Clear();
        await AttachZipsAsync(route, req.ZipPolygonIds);
        // Bulk polygons: only replace if the caller sent a non-null list.
        // Null means "don't touch them" (backwards-compat with pre-Stage-3 callers).
        if (req.BulkPolygonIds is not null)
        {
            route.BulkRunPolygons.Clear();
            await AttachBulkPolygonsAsync(route, req.BulkPolygonIds);
        }
        // Schedules: same replace-wholesale semantics. Empty list clears
        // every bound schedule.
        route.Schedules.Clear();
        await AttachSchedulesAsync(route, req.ScheduleIds ?? []);
        EnsureLinkedScheduleWhenRequired(route);

        // Throws on a booking that is already a linehaul master, so this sits
        // before the save: the route edit and the master move land together or
        // not at all.
        await ApplyMasterBookingAsync(id, req.MasterBookingId, req.FinalMileDeliveryMode);

        await Context.SaveChangesAsync();
        Log.Information("Route {Id} updated ({Zips} zip(s), {Custom} bulk polygon(s), {Scheds} schedule(s))",
            id, route.ZipPolygons.Count, route.BulkRunPolygons.Count, route.Schedules.Count);
        return await GetByIdAsync(id);
    }

    /// <summary>Tote scanning only: the master booking and delivery mode of a
    /// final-mile route, through the same ApplyMasterBookingAsync rules the
    /// full update uses. The route row itself gets nothing but UpdatedAt and
    /// UpdatedBy; zips, polygons, schedules, depot, origin, target and Active
    /// are not loaded for writing, so they cannot change.
    ///
    /// Refused, with nothing written: a first-mile route
    /// (InvalidOperationException), and a route whose master is no longer the
    /// one the caller saw (RouteMasterChangedException). Null when the route
    /// does not exist.</summary>
    public async Task<RouteDto?> SetMasterBookingAsync(int id, SetRouteMasterBookingRequest req)
    {
        var route = await Context.Routes.FirstOrDefaultAsync(r => r.RouteId == id);
        if (route is null)
        {
            return null;
        }

        if (route.Direction != RouteDirections.FinalMile)
        {
            throw new InvalidOperationException(
                "Tote scanning is only for final-mile routes. This route collects from customers.");
        }

        // The master the list shows is the lowest booking id (GetAllAsync), so
        // the stale check compares against the same one.
        var currentMaster = await Context.TucJobBookings.AsNoTracking()
            .Where(b => b.RouteId == id && b.IsLinehaulMaster && b.LinehaulRunId == null)
            .OrderBy(b => b.UcbkId)
            .Select(b => (int?)b.UcbkId)
            .FirstOrDefaultAsync();
        if ((currentMaster ?? 0) != (req.ExpectedMasterBookingId ?? 0))
        {
            throw new RouteMasterChangedException(
                "Tote scanning on this route was changed by someone else after you opened it. "
                + "Nothing was saved. Close the schedule and open it again to see the route as it is now.");
        }

        // Throws on a booking that is a linehaul master, before anything is saved.
        await ApplyMasterBookingAsync(id, req.MasterBookingId, req.FinalMileDeliveryMode);

        route.UpdatedAt = DateTime.UtcNow;
        route.UpdatedBy = CurrentUser();
        await Context.SaveChangesAsync();
        Log.Information("Route {Id} tote scanning set (master {Master}, mode {Mode})",
            id, req.MasterBookingId, req.FinalMileDeliveryMode);
        return await GetByIdAsync(id);
    }

    public async Task<RouteDto?> CopyAsync(int sourceRouteId, CopyRouteRequest req)
    {
        var source = await Context.Routes
            .AsNoTracking()
            .Include(r => r.ZipPolygons)
            .Include(r => r.Schedules)
            .FirstOrDefaultAsync(r => r.RouteId == sourceRouteId);
        if (source is null)
        {
            return null;
        }

        // Feature 5.1 / pre-existing gap: CopyAsync never validated anything.
        // CreateAsync and UpdateAsync both call ValidateUpsert as their first
        // statement; this path did not, so a copy could persist a shape the
        // other two reject. Validating the shape the copy is ABOUT to take -
        // which inherits Direction and the origin from the source - closes it
        // and, more importantly, stops a copy of a final-mile route silently
        // becoming first-mile or tripping CK_Routes_Direction at SaveChanges.
        ValidateDirection(source.Direction, source.DepotId, BuildOrigin(source));

        var (courierId, agentId) = SplitTarget(req.DefaultTargetType, req.DefaultTargetId);
        // Checks the effective default, so a copy cannot carry a Client Driver over from the source.
        await EnsureNotClientDriverAsync(courierId ?? source.DefaultCourierId);

        var copy = new RouteEntity
        {
            Name = req.Name.Trim(),
            Area = source.Area ?? string.Empty,
            DefaultTargetType = req.DefaultTargetType ?? source.DefaultTargetType,
            DefaultCourierId = courierId ?? source.DefaultCourierId,
            DefaultAgentId = agentId ?? source.DefaultAgentId,
            Active = true,
            CreatedAt = DateTime.UtcNow,
            CreatedBy = CurrentUser()
        };
        // Direction and origin come from the SOURCE, not from the request.
        // CopyRouteRequest deliberately has no direction fields: a copy of a
        // final-mile route that quietly became first-mile would be a worse
        // surprise than not offering the choice, and the two must move
        // together anyway or CK_Routes_Direction rejects the row.
        ApplyDirection(copy, source.Direction, source.DepotId, BuildOrigin(source));
        if (req.CopyZipcodes && source.ZipPolygons.Count > 0)
        {
            var zipIds = source.ZipPolygons.Select(z => z.ZipPolygonId).ToList();
            await AttachZipsAsync(copy, zipIds);
        }
        // Null ScheduleIds = inherit source's bound schedules; empty list
        // = start with no schedules; non-empty = start with those.
        var scheduleIds = req.ScheduleIds
            ?? [.. source.Schedules.Select(s => s.BulkRunScheduleId)];
        await AttachSchedulesAsync(copy, scheduleIds);
        // A copy that starts with no schedules would otherwise take no jobs.
        copy.LinkedSchedulesOnly = source.LinkedSchedulesOnly && copy.Schedules.Count > 0;
        Context.Routes.Add(copy);
        await Context.SaveChangesAsync();
        Log.Information("Route {SourceId} copied to {CopyId} ({Name})",
            sourceRouteId, copy.RouteId, copy.Name);
        return await GetByIdAsync(copy.RouteId);
    }

    /// <summary>Soft-delete: sets Active=0. Physical delete is intentionally
    /// unsupported (tucJobBooking.RouteId FK dependency).</summary>
    public async Task<bool> SoftDeleteAsync(int id)
    {
        var route = await Context.Routes.FindAsync(id);
        if (route is null)
        {
            return false;
        }

        route.Active = false;
        route.UpdatedAt = DateTime.UtcNow;
        route.UpdatedBy = CurrentUser();
        await Context.SaveChangesAsync();
        Log.Information("Route {Id} soft-deleted", id);
        return true;
    }

    private static async Task<RouteUsageDto> CountUsageAsync(
        int id, System.Data.Common.DbConnection conn, System.Data.Common.DbTransaction tx)
    {
        if (conn.State != System.Data.ConnectionState.Open)
        {
            await conn.OpenAsync();
        }

        return await conn.QuerySingleAsync<RouteUsageDto>(
            """
            SELECT
              (SELECT COUNT(*) FROM dbo.tucJob               WHERE RouteId = @id)          AS Jobs,
              (SELECT COUNT(*) FROM dbo.tucJobBooking        WHERE RouteId = @id)          AS Bookings,
              (SELECT COUNT(*) FROM dbo.tblBulkJob           WHERE RouteId = @id)          AS BulkJobs,
              (SELECT COUNT(*) FROM dbo.Dispatch_RouteRoster WHERE RouteId = @id)          AS RosterEntries,
              -- tblLinehaulTote is deliberately absent: the app has no SELECT
              -- grant on it (see RouteUsageDto). Its FK still blocks, and the
              -- 547 handler below turns that into the same refusal.
              (SELECT COUNT(*) FROM dbo.RouteZipcodes        WHERE RouteId = @id)          AS Zipcodes,
              (SELECT COUNT(*) FROM dbo.tblRouteSchedule     WHERE RouteId = @id)          AS Schedules,
              (SELECT COUNT(*) FROM dbo.tblBulkRunPolygonRoute WHERE RouteId = @id)        AS Polygons
            """,
            new { id }, tx);
    }

    /// <summary>
    /// Remove a route permanently. Only for one that was never used -
    /// a mistake or a test - which is the case Steve approved on 22 Oct.
    /// Everything else deactivates (<see cref="SoftDeleteAsync"/>).
    ///
    /// The counts are taken AGAIN inside the transaction that does the
    /// delete, not trusted from whatever the UI saw when it decided to
    /// show the button. Between the page loading and the operator
    /// clicking, a prebook run can stamp this route onto a job; without
    /// the re-check under the same transaction that row is orphaned,
    /// and two of the eight tables have no foreign key to stop it.
    ///
    /// Nothing cascades. A route with any reference is refused, with the
    /// reference named, so the operator clears it deliberately.
    /// </summary>
    /// <returns>false when the route does not exist.</returns>
    /// <exception cref="InvalidOperationException">The route is in use.</exception>
    public async Task<bool> HardDeleteAsync(int id)
    {
        var route = await Context.Routes.FirstOrDefaultAsync(r => r.RouteId == id);
        if (route is null)
        {
            return false;
        }

        await using var tx = await Context.Database.BeginTransactionAsync();
        var usage = await CountUsageAsync(
            id,
            Context.Database.GetDbConnection(),
            tx.GetDbTransaction());

        if (!usage.IsUnused)
        {
            Log.Warning("Route {Id} hard delete refused: {Reason}", id, usage.BlockReason());
            throw new InvalidOperationException(usage.BlockReason());
        }

        Context.Routes.Remove(route);
        try
        {
            await Context.SaveChangesAsync();
        }
        catch (DbUpdateException ex) when (ex.InnerException is SqlException { Number: 547 } sql)
        {
            // A foreign key caught something the count above could not see -
            // either a tote (no SELECT grant, so it is never counted) or a row
            // that appeared between the count and the delete. Either way the
            // database refused and nothing is orphaned; translate it into the
            // same refusal the counted cases give rather than a raw 500.
            await tx.RollbackAsync();
            Log.Warning("Route {Id} hard delete blocked by {Constraint}", id, sql.Message);
            throw new InvalidOperationException(
                "This route is still referenced by another record "
                + (sql.Message.Contains("tblLinehaulTote", StringComparison.OrdinalIgnoreCase)
                    ? "(a linehaul tote). "
                    : "that appeared while the delete was running. ")
                + "Remove it first, or deactivate the route instead.");
        }
        await tx.CommitAsync();
        Log.Information("Route {Id} ({Name}) hard-deleted by {User}", id, route.Name, CurrentUser());
        return true;
    }

    // ─── ROSTER ────────────────────────────────────────────────────────────

    // #1168: removed rows are soft-deleted (IsActive = false). Only the Routes
    // tab roster modal ("show inactive") asks for them.
    public async Task<List<RouteRosterEntryDto>> GetRosterAsync(int routeId, bool includeInactive = false)
    {
        var rows = await Context.DispatchRouteRosters
            .AsNoTracking()
            .Where(rr => rr.RouteId == routeId && (includeInactive || rr.IsActive))
            .OrderBy(rr => rr.IsActive ? 0 : 1)
            .ThenBy(rr => rr.DayOfWeek)
            .ThenBy(rr => rr.RosterDate)
            .ToListAsync();

        // Branches B2c: a roster entry for a courier outside the caller's branches is not shown (agent and network partner entries are not branch data).
        if (branchGuard is { IsRestricted: true })
        {
            var rosterCouriers = await branchGuard.VisibleCourierIdsAsync([
                .. rows.Where(r => r is { TargetType: 1, CourierId: not null }).Select(r => r.CourierId!.Value).Distinct()
            ]);
            rows = [.. rows.Where(r => !(r is { TargetType: 1, CourierId: not null }) || rosterCouriers.Contains(r.CourierId!.Value))];
        }

        var courierIds = rows.Where(r => r is { TargetType: 1, CourierId: not null })
            .Select(r => r.CourierId!.Value).Distinct().ToList();
        var couriers = courierIds.Count == 0
            ? new Dictionary<int, string>()
            : await Context.TucCouriers.AsNoTracking()
                .Where(c => courierIds.Contains(c.UccrId))
                .ToDictionaryAsync(c => c.UccrId, c => $"{c.Code} {c.UccrName}".Trim());
        var agentIds = rows.Where(r => r.TargetType is 2 or 3 && r.AgentId.HasValue)
            .Select(r => r.AgentId!.Value).Distinct().ToList();
        var agents = agentIds.Count == 0
            ? new Dictionary<int, string>()
            : await Context.TucAgents.AsNoTracking()
                .Where(a => agentIds.Contains(a.UcagId))
                .ToDictionaryAsync(a => a.UcagId, a => a.UcagName ?? string.Empty);

        return
        [
            .. rows.Select(r =>
            {
                var targetId = r.TargetType == 1 ? r.CourierId : r.AgentId;
                var targetName = r is { TargetType: 1, CourierId: not null }
                    ? couriers.GetValueOrDefault(r.CourierId.Value, string.Empty)
                    : r.TargetType is 2 or 3 && r.AgentId.HasValue
                        ? agents.GetValueOrDefault(r.AgentId.Value, string.Empty)
                        : string.Empty;
                return new RouteRosterEntryDto(
                    r.RouteRosterId, r.RouteId, r.TargetType, targetId, targetName,
                    r.RosterDate, r.DayOfWeek, r.IsActive, r.CreatedAt);
            })
        ];
    }

    public async Task<RouteRosterEntryDto?> AddRosterAsync(int routeId, UpsertRouteRosterRequest req)
    {
        if (req.RosterDate.HasValue == req.DayOfWeek.HasValue)
        {
            throw new InvalidOperationException(
                "Exactly one of RosterDate or DayOfWeek must be set.");
        }

        // Route roster DayOfWeek is 0-6 with Sunday = 0, the convention every
        // SQL reader uses. ISO 7 would be stored but never match.
        if (req.DayOfWeek > 6)
        {
            throw new InvalidOperationException(
                "DayOfWeek must be 0-6 (0 = Sunday).");
        }

        // Guard: the controller returns NotFound when this method returns null,
        // so surface unknown-route as null rather than orphaning a roster row.
        if (!await Context.Routes.AnyAsync(r => r.RouteId == routeId))
        {
            return null;
        }

        // Deactivate any existing active row that would collide with the new
        // (route, date-or-dow) slot. Matches the unique filtered indexes on
        // the table (UX_DispatchRouteRoster_RouteDate_Active / _RouteDow_Active).
        var colliding = await Context.DispatchRouteRosters
            .Where(rr => rr.RouteId == routeId && rr.IsActive
                && (req.RosterDate.HasValue
                    ? rr.RosterDate == req.RosterDate
                    : rr.RosterDate == null && rr.DayOfWeek == req.DayOfWeek))
            .ToListAsync();
        foreach (var c in colliding) c.IsActive = false;

        var (courierId, agentId) = SplitTarget(req.TargetType, req.TargetId);
        await EnsureNotClientDriverAsync(courierId);
        var entry = new DispatchRouteRoster
        {
            RouteId = routeId,
            TargetType = req.TargetType,
            CourierId = courierId,
            AgentId = agentId,
            RosterDate = req.RosterDate,
            DayOfWeek = req.DayOfWeek,
            IsActive = true,
            CreatedAt = DateTime.UtcNow,
            CreatedBy = CurrentUser()
        };
        Context.DispatchRouteRosters.Add(entry);
        await Context.SaveChangesAsync();
        Log.Information("Roster {Id} added to route {RouteId}",
            entry.RouteRosterId, routeId);
        var all = await GetRosterAsync(routeId);
        return all.FirstOrDefault(r => r.RouteRosterId == entry.RouteRosterId);
    }

    public async Task<bool> DeleteRosterAsync(int routeId, int rosterId)
    {
        var row = await Context.DispatchRouteRosters
            .FirstOrDefaultAsync(rr => rr.RouteId == routeId && rr.RouteRosterId == rosterId);
        if (row is null)
        {
            return false;
        }

        // #1168: removing an already-removed row is a success (repeat click, retry).
        if (!row.IsActive)
        {
            return true;
        }

        row.IsActive = false;
        try
        {
            await Context.SaveChangesAsync();
        }
        catch (DbUpdateException ex)
        {
            Log.Error(ex, "Roster {Id} soft-delete failed on route {RouteId}", rosterId, routeId);
            throw;
        }
        Log.Information("Roster {Id} soft-deleted from route {RouteId}",
            rosterId, routeId);
        return true;
    }

    /// <summary>
    /// Puts the route's roster driver on the route's open jobs from tenant
    /// tomorrow to the booking horizon (dbo.UTL_stpRouteRoster_ApplyToJobs).
    /// Today's jobs are left to the nightly run and the dispatcher, so a roster
    /// edit never re-despatches a job a driver may already have on the phone.
    /// Never throws: the roster write has already been saved, so a failure or
    /// timeout returns null and the overnight run catches the jobs up. The proc
    /// commits per job, so a timeout keeps the jobs it already did. Slow on
    /// large routes because every courier change runs the legacy clear-list
    /// trigger (about 0.2-0.6 s per job), so the proc is given a time budget
    /// (ApplyRosterBudgetSeconds) and returns the jobs it did not reach as
    /// JobsPending for the nightly run (fix round 1, review R3).
    /// adoptOnly = true is the call made BEFORE a roster write: it only records
    /// which jobs the old roster already owns and changes no job, so a roster
    /// change costs one courier change per job, not two.
    /// </summary>
    public async Task<RosterApplyResult?> ApplyRosterToJobsAsync(int routeId, bool adoptOnly = false)
    {
        try
        {
            // Plain EXEC, not INSERT...EXEC: INSERT...EXEC would wrap the whole
            // proc in one statement transaction and a timeout would undo every job.
            RosterApplyResult result;
            using (var reader = await Context.Database.GetDbConnection().ExecuteReaderAsync(
                """
                DECLARE @From date = DATEADD(day, 1, CONVERT(date, dbo.UTL_GetTenantLocalDateTime()));
                EXEC dbo.UTL_stpRouteRoster_ApplyToJobs @RouteId = @RouteId, @FromDate = @From,
                     @AdoptOnly = @AdoptOnly, @MaxSeconds = @MaxSeconds;
                """,
                new { RouteId = routeId, AdoptOnly = adoptOnly, MaxSeconds = ApplyRosterBudgetSeconds },
                commandTimeout: ApplyRosterTimeoutSeconds))
            {
                result = await ReadApplyResultAsync(reader);
            }
            Log.Information("Roster applied to jobs for route {RouteId} (adoptOnly {AdoptOnly}): {JobsUpdated} job(s) updated, {JobsPending} left for the nightly",
                routeId, adoptOnly, result.JobsUpdated, result.JobsPending);
            return result;
        }
        catch (Exception ex)
        {
            Log.Warning(ex, "Roster apply to jobs failed for route {RouteId}; the overnight run will catch up", routeId);
            return null;
        }
    }

    /// <summary>
    /// Nested legacy procs may emit their own result sets, so the counts come
    /// from whichever set carries JobsUpdated. JobsPending is absent on a proc
    /// body older than fix round 1; that means nothing was left.
    /// </summary>
    public static async Task<RosterApplyResult> ReadApplyResultAsync(System.Data.Common.DbDataReader reader)
    {
        var result = new RosterApplyResult(0, 0);
        do
        {
            var updated = Col("JobsUpdated");
            if (updated < 0 || !await reader.ReadAsync())
            {
                continue;
            }

            var pending = Col("JobsPending");
            result = new RosterApplyResult(reader.GetInt32(updated), pending >= 0 && !reader.IsDBNull(pending) ? reader.GetInt32(pending) : 0);
            continue;
            int Col(string name) => Enumerable.Range(0, reader.FieldCount).FirstOrDefault(i => reader.GetName(i) == name, -1);
        } while (await reader.NextResultAsync());
        return result;
    }

    // The proc stops starting new jobs after this many seconds (one job takes
    // well under a second), so the HTTP call stays bounded. The command timeout
    // is only a backstop above it.
    private const int ApplyRosterBudgetSeconds = 20;
    private const int ApplyRosterTimeoutSeconds = 60;

    // ─── LOOKUPS ───────────────────────────────────────────────────────────

    /// <summary>
    /// Returns every zip's lightweight identity + centroid. Used by
    /// Polygon Builder to seed the on-map marker layer client-side so the
    /// operator can see every postcode at a glance without paying the
    /// per-zip WKT cost (that comes on-demand via GetPolygonShapesAsync
    /// when a marker is clicked).
    ///
    /// Payload shape matches the existing search endpoint so the
    /// frontend can reuse the ZipcodeLookup client type. On US DFRNT
    /// this is ~33k rows, roughly 400KB gzipped over the wire.
    ///
    /// Some tenants (e.g. NZ Urgent staging) have ZipPolygon rows where
    /// the Latitude / Longitude columns were never backfilled but the
    /// GeographyData column is populated. Fall back to the geography
    /// envelope centre in that case so those tenants still show
    /// postcodes on the map instead of "no postcodes on this tenant".
    /// </summary>
    public async Task<List<ZipcodeLookupDto>> GetAllZipcodeCentroidsAsync()
    {
        var rows = await Context.Database
            .SqlQueryRaw<ZipCentroidRow>(
                """
                SELECT
                    ZipPolygonID AS ZipPolygonId,
                    Zip,
                    CAST(COALESCE(Latitude,  GeographyData.EnvelopeCenter().Lat)  AS decimal(18,8)) AS Latitude,
                    CAST(COALESCE(Longitude, GeographyData.EnvelopeCenter().Long) AS decimal(18,8)) AS Longitude
                FROM dbo.ZipPolygon
                WHERE Zip IS NOT NULL
                  AND ((Latitude IS NOT NULL AND Longitude IS NOT NULL) OR GeographyData IS NOT NULL)
                ORDER BY Zip;
                """)
            .ToListAsync();

        return
        [
            .. rows
                .Select(r => new ZipcodeLookupDto(r.ZipPolygonId, r.Zip, r.Latitude, r.Longitude))
        ];
    }

    /// <summary>Row shape for the raw centroid query. Must have a parameterless
    /// constructor + settable properties for SqlQueryRaw column mapping to work
    /// (records with primary constructors are unsupported).</summary>
    public class ZipCentroidRow
    {
        public int ZipPolygonId { get; set; }
        public string Zip { get; set; } = string.Empty;
        public decimal? Latitude { get; set; }
        public decimal? Longitude { get; set; }
    }

    public async Task<List<ZipcodeLookupDto>> SearchZipcodesAsync(string q, int max = 25)
    {
        if (string.IsNullOrWhiteSpace(q))
        {
            return [];
        }

        var needle = q.Trim();
        return await Context.ZipPolygons
            .AsNoTracking()
            .Where(z => z.Zip != null && z.Zip.StartsWith(needle))
            .OrderBy(z => z.Zip)
            .Take(max)
            .Select(z => new ZipcodeLookupDto(z.ZipPolygonId, z.Zip!, z.Latitude, z.Longitude))
            .ToListAsync();
    }

    /// <summary>
    /// One lookup behind the recurring-route modal's Coverage box (polygons
    /// spec part 1). Postcodes and custom polygons were two separate inputs
    /// for one idea: which ground this route covers. The postcode half is the
    /// same prefix seek SearchZipcodesAsync does; the polygon half is a
    /// contains match on the name, active shapes only.
    ///
    /// Results are returned postcodes-first so the box behaves exactly as it
    /// did for someone typing digits; a name match only appears when the
    /// query is not a bare postcode prefix.
    /// </summary>
    public async Task<List<CoverageLookupDto>> SearchCoverageAsync(string q, int max = 25)
    {
        if (string.IsNullOrWhiteSpace(q))
        {
            return [];
        }

        var needle = q.Trim();

        var zips = await Context.ZipPolygons
            .AsNoTracking()
            .Where(z => z.Zip != null && z.Zip.StartsWith(needle))
            .OrderBy(z => z.Zip)
            .Take(max)
            .Select(z => new CoverageLookupDto("postcode", z.ZipPolygonId, z.Zip!, null, z.Latitude, z.Longitude))
            .ToListAsync();

        // Route coverage picker: only polygons available to Routes (perimeter
        // spec 4.5). Shapes already on the route are shown by the modal from
        // the route itself, so they need no exception here.
        var polygons = await Context.BulkRunPolygons
            .AsNoTracking()
            .Where(p => p.Active && p.Name != null && p.Name.Contains(needle)
                && p.Apps.Any(a => a.AppCode == PolygonApps.Routes))
            .OrderBy(p => p.Name)
            .Take(max)
            .Select(p => new CoverageLookupDto(
                "polygon", p.PolygonId, p.Name, p.ColorHex, p.CentroidLatitude, p.CentroidLongitude))
            .ToListAsync();

        return [.. zips, .. polygons];
    }

    public async Task<List<ZipPolygonShapeDto>> GetPolygonShapesAsync(IEnumerable<int> zipPolygonIds)
    {
        var ids = zipPolygonIds.Distinct().ToList();
        if (ids.Count == 0)
        {
            return [];
        }

        return await Context.ZipPolygons
            .AsNoTracking()
            .Where(z => ids.Contains(z.ZipPolygonId))
            .Select(z => new ZipPolygonShapeDto(z.ZipPolygonId, z.Zip!, z.Latitude, z.Longitude, z.Wkt))
            .ToListAsync();
    }

    public async Task<AssignableTargetsResponse> GetAssignableTargetsAsync()
    {
        var active = Context.TucCouriers.AsNoTracking().Where(c => c.Active).ExcludeClientDrivers(Context);   // M4d
        var couriers = await (branchGuard is null ? active : await branchGuard.WhereCourierVisibleAsync(active))   // Branches B2c
            .OrderBy(c => c.Code)
            .Select(c => new AssignableTargetDto(c.UccrId, $"{c.Code} {c.UccrName}".Trim(), c.Code ?? string.Empty))
            .ToListAsync();

        // M8: active agents / NPs only (NULL = active, as UTL_stpJob_AssignAgent
        // reads it), the same filter as the Route Viewer pickers. The roster
        // name lookups stay unfiltered so an existing row still shows its name.
        var agentsRaw = await Context.TucAgents
            .AsNoTracking()
            .Where(a => a.IsActive != false)
            .OrderBy(a => a.UcagName)
            .Select(a => new { a.UcagId, a.UcagName, a.IsNetworkPartner })
            .ToListAsync();

        var agents = agentsRaw
            .Where(a => !a.IsNetworkPartner)
            .Select(a => new AssignableTargetDto(a.UcagId, a.UcagName ?? "(unnamed agent)", "Agent"))
            .ToList();
        var nps = agentsRaw
            .Where(a => a.IsNetworkPartner)
            .Select(a => new AssignableTargetDto(a.UcagId, a.UcagName ?? "(unnamed NP)", "Network Partner"))
            .ToList();

        return new AssignableTargetsResponse(couriers, agents, nps);
    }

    public async Task<List<ScheduleLookupDto>> GetSchedulesLookupAsync()
    {
        // One entry per live schedule header (M1, 2026-11-10).
        //
        // Was: day rows grouped by (Name, Start, End, ClientId, Region,
        // SpeedId) with AutoBook rows filtered out. The AutoBook filter hid
        // most of the estate although nothing downstream treats an auto-book
        // schedule differently for routing: Medical prod's existing bindings
        // are on AutoBook day rows. The Route Builder cockpit
        // keeps its own AutoBook filters (RunService, JobService); this one
        // is the recurring-route picker only.
        //
        // Id stays a DAY-ROW id: the header's lowest live day-row id. That is
        // what tblRouteSchedule stores and what the resolver matches on, and
        // every existing binding on Urgent and Medical prod is exactly that
        // id (checked 2026-11-10). Submitting the header id instead would bind
        // the wrong schedule wherever a header id equals another schedule's
        // day-row id. A live row is one the view emits with a window; rows a
        // save blanked have none.
        //
        // Retired headers are excluded. Inactive ones are included and
        // flagged: the resolver does not read IsActive, so binding a route
        // ahead of activation does no harm.
        var rows = await (
                from s in Context.TblBulkRunSchedules.AsNoTracking()
                join h in Context.BulkRunScheduleHeaders.AsNoTracking()
                    on s.ScheduleId equals h.ScheduleId
                where h.RetiredUtc == null && s.StartTime != null
                select new
                {
                    s.BulkRunScheduleId, s.ScheduleId, HeaderName = h.Name, h.IsActive,
                    s.StartTime, s.EndTime, s.DayOfWeek
                })
            .ToListAsync();

        // The view's ClientId is NULL on schedules created since the junction,
        // so client codes come from tblScheduleClient.
        var clientCodesByHeader = (await (
                from sc in Context.ScheduleClients.AsNoTracking()
                join c in Context.TucClients.AsNoTracking() on sc.ClientId equals c.UcclId
                join h in Context.BulkRunScheduleHeaders.AsNoTracking()
                    on sc.ScheduleId equals h.ScheduleId
                where h.RetiredUtc == null
                select new { sc.ScheduleId, c.UcclCode })
            .ToListAsync())
            .Where(x => !string.IsNullOrWhiteSpace(x.UcclCode))
            .GroupBy(x => x.ScheduleId)
            .ToDictionary(
                g => g.Key,
                g => g.Select(x => x.UcclCode.Trim()).Distinct().OrderBy(c => c).ToList());

        return
        [
            .. rows
                .GroupBy(s => s.ScheduleId)
                .Select(g =>
                {
                    var rep = g.OrderBy(x => x.BulkRunScheduleId).First();
                    return new ScheduleLookupDto(
                        rep.BulkRunScheduleId,
                        rep.HeaderName ?? string.Empty,
                        rep.StartTime.HasValue ? rep.StartTime.Value.ToString(@"hh\:mm") : string.Empty,
                        rep.EndTime.HasValue ? rep.EndTime.Value.ToString(@"hh\:mm") : string.Empty,
                        [
                            .. g.Where(x => x.DayOfWeek.HasValue).Select(x => (int)x.DayOfWeek!.Value)
                                .Distinct().OrderBy(x => x)
                        ],
                        g.Key,
                        rep.IsActive,
                        clientCodesByHeader.GetValueOrDefault(g.Key, []));
                })
                .OrderBy(s => s.Name)
                .ThenBy(s => s.HeaderId)
        ];
    }

    // ── Coverage match (final-mile route setup spec 4.2) ────────────────
    //
    // Which live schedules cover at least one of the route's postcodes at
    // their DELIVERY end. The rule itself is not written here: it is the
    // shared inline TVF per region (Kevin K2, 18 Nov), so the editor's filter
    // and availability cannot drift apart. This method only collects the
    // route's postcodes and aggregates the TVF rows per header.

    /// <summary>NZ zips are numeric and may carry a leading zero ('0602');
    /// the NZ TVF TRY_CASTs to int, so 0602 and 602 are one postcode and are
    /// sent once, without the zero. US ZIPs are compared as text, zero-padded
    /// to five digits by the TVF, so a short all-digit ZIP is padded here to
    /// count the same way. Anything else is kept as typed (trimmed). The
    /// result is distinct, which is what routePostcodeCount counts.</summary>
    public static List<string> NormaliseRoutePostcodes(IEnumerable<string?> zips, bool isUs)
    {
        var result = new List<string>();
        var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var raw in zips)
        {
            var z = raw?.Trim();
            if (string.IsNullOrEmpty(z))
            {
                continue;
            }

            var allDigits = z.All(char.IsAsciiDigit);
            var key = !allDigits ? z
                : isUs ? (z.Length < 5 ? z.PadLeft(5, '0') : z)
                : int.TryParse(z, out var n) ? n.ToString(System.Globalization.CultureInfo.InvariantCulture) : z;
            if (seen.Add(key))
            {
                result.Add(key);
            }
        }
        return result;
    }

    /// <summary>One TVF aggregate per header, as the SQL returns it.</summary>
    public sealed class CoverageMatchSqlRow
    {
        public int HeaderId { get; set; }
        public int? ScheduleId { get; set; }
        public int MatchedCount { get; set; }
        public bool DepotWide { get; set; }
    }

    /// <summary>Drops what the editor must never see (no overlap, or a header
    /// the lookup would not list because it has no live day row) and orders by
    /// overlap, largest first, so the response reads the way the list does.</summary>
    public static List<CoverageMatchRowDto> ToCoverageMatchRows(IEnumerable<CoverageMatchSqlRow> rows) =>
    [
        .. rows
            .Where(r => r is { MatchedCount: > 0, ScheduleId: not null })
            .OrderByDescending(r => r.MatchedCount)
            .ThenBy(r => r.HeaderId)
            .Select(r => new CoverageMatchRowDto(r.ScheduleId!.Value, r.HeaderId, r.MatchedCount, r.DepotWide))
    ];

    /// <summary>NZ vs US, read the same way ScheduleService and the zone
    /// lookups read it: the CountryCode claim. tblSetting.CountryCode is NULL
    /// on both US tenants, so a database-side test would answer NZ.</summary>
    private bool IsUsTenant() =>
        string.Equals(
            httpContextAccessor.HttpContext?.User.FindFirstValue("CountryCode"),
            "US",
            StringComparison.OrdinalIgnoreCase);

    // The TVFs are created by dbmigrationsv2 20261118200100. One shape per
    // region; the name is the only thing that differs in the call.
    internal const string NzCoverageFunction = "dbo.UTL_fncScheduleDeliveryCoverage";
    internal const string UsCoverageFunction = "dbo.DD_fncScheduleDeliveryCoverage";

    /// <summary>Set-based: one statement per call, no per-schedule loop. The
    /// day-row id is the header's lowest live day row, the same rule
    /// GetSchedulesLookupAsync uses, and only non-retired headers are kept,
    /// the same scope the lookup lists.</summary>
    internal static string CoverageMatchSql(bool isUs) => $"""
        SELECT c.ScheduleId AS HeaderId,
               (SELECT MIN(s.BulkRunScheduleId)
                  FROM dbo.tblBulkRunSchedule s
                 WHERE s.ScheduleId = c.ScheduleId
                   AND s.StartTime IS NOT NULL) AS ScheduleId,
               COUNT(DISTINCT c.PostCode) AS MatchedCount,
               CAST(MAX(CASE WHEN c.How = 'U' THEN 1 ELSE 0 END) AS bit) AS DepotWide
          FROM {(isUs ? UsCoverageFunction : NzCoverageFunction)}(@PostcodesJson) c
          JOIN dbo.tblBulkRunScheduleHeader h
            ON h.ScheduleId = c.ScheduleId
           AND h.RetiredUtc IS NULL
         GROUP BY c.ScheduleId
        """;

    public async Task<CoverageMatchResponse> MatchScheduleCoverageAsync(CoverageMatchRequest req)
    {
        var zipIds = (req.ZipPolygonIds ?? []).Distinct().ToList();
        var polygonIds = (req.BulkPolygonIds ?? []).Distinct().ToList();
        if (zipIds.Count == 0 && polygonIds.Count == 0)
        {
            return new CoverageMatchResponse(0, []);
        }

        var zips = new List<string>();
        if (zipIds.Count > 0)
        {
            zips.AddRange(await Context.ZipPolygons.AsNoTracking()
                .Where(z => zipIds.Contains(z.ZipPolygonId))
                .Select(z => z.Zip)
                .ToListAsync());
        }

        if (polygonIds.Count > 0)
            // Any overlap counts, IsFull or not (16 Nov rule: a touched
            // postcode is assessed). Inactive polygons do not cover anything.
        {
            zips.AddRange(await (
                    from pz in Context.BulkRunPolygonZips.AsNoTracking()
                    join p in Context.BulkRunPolygons.AsNoTracking() on pz.PolygonId equals p.PolygonId
                    where polygonIds.Contains(pz.PolygonId) && p.Active
                    select pz.Zip)
                .ToListAsync());
        }

        var isUs = IsUsTenant();
        var postcodes = NormaliseRoutePostcodes(zips, isUs);
        if (postcodes.Count == 0)
        {
            return new CoverageMatchResponse(0, []);
        }

        // TODO(fmr-Q3): first-mile routes would compare the schedule's PICKUP
        // end. Not offered until Steve answers, so the editor keeps today's
        // unfiltered list for them.
        if (req.Direction != RouteDirections.FinalMile)
        {
            return new CoverageMatchResponse(postcodes.Count, []);
        }

        var json = System.Text.Json.JsonSerializer.Serialize(postcodes);
        var rows = await Context.Database.GetDbConnection().QueryAsync<CoverageMatchSqlRow>(
            CoverageMatchSql(isUs),
            new { PostcodesJson = new DbString { Value = json, IsAnsi = false, Length = -1 } });

        return new CoverageMatchResponse(postcodes.Count, ToCoverageMatchRows(rows));
    }

    // ─── HELPERS ───────────────────────────────────────────────────────────

    private static (int? CourierId, int? AgentId) SplitTarget(byte? targetType, int? targetId)
    {
        return targetType switch
        {
            1 => (targetId, null),
            2 => (null, targetId),
            3 => (null, targetId),
            _ => (null, null)
        };
    }

    private static (int? TargetId, string TargetName) ResolveTarget(
        RouteEntity r,
        Dictionary<int, string> couriers,
        Dictionary<int, string> agents)
    {
        return r.DefaultTargetType switch
        {
            1 when r.DefaultCourierId.HasValue =>
                (r.DefaultCourierId, couriers.GetValueOrDefault(r.DefaultCourierId.Value, string.Empty)),
            2 or 3 when r.DefaultAgentId.HasValue =>
                (r.DefaultAgentId, agents.GetValueOrDefault(r.DefaultAgentId.Value, string.Empty)),
            _ => (null, string.Empty)
        };
    }

    private async Task AttachZipsAsync(RouteEntity route, List<int> zipPolygonIds)
    {
        var distinct = zipPolygonIds.Distinct().ToList();
        if (distinct.Count == 0)
        {
            return;
        }

        var found = await Context.ZipPolygons
            .Where(z => distinct.Contains(z.ZipPolygonId))
            .ToListAsync();
        foreach (var z in found) route.ZipPolygons.Add(z);
    }

    private async Task AttachBulkPolygonsAsync(RouteEntity route, List<int> bulkPolygonIds)
    {
        var distinct = bulkPolygonIds.Distinct().ToList();
        if (distinct.Count == 0)
        {
            return;
        }

        var found = await Context.BulkRunPolygons
            .Where(p => distinct.Contains(p.PolygonId) && p.Active)
            .ToListAsync();
        foreach (var p in found) route.BulkRunPolygons.Add(p);
        // Attaching a shape as route coverage makes it a Routes polygon, in the
        // same save as the attach (perimeter spec 4.5, Q1).
        await PolygonAppTags.EnsureAsync(Context, found.Select(p => p.PolygonId), PolygonApps.Routes);
    }

    /// <summary>Attach schedules to a route via the M:N junction. Silently
    /// drops ids that don't resolve to a real tblBulkRunSchedule row - the
    /// FK would fail at SaveChanges anyway, and the picker should never
    /// hand us a stale id in normal flow.</summary>
    private static void EnsureLinkedScheduleWhenRequired(RouteEntity route)
    {
        if (route.LinkedSchedulesOnly && route.Schedules.Count == 0)
        {
            throw new InvalidOperationException("Link at least one schedule, or turn this off.");
        }
    }

    private async Task AttachSchedulesAsync(RouteEntity route, List<int> scheduleIds)
    {
        var distinct = scheduleIds.Distinct().ToList();
        if (distinct.Count == 0)
        {
            return;
        }

        var found = await Context.TblBulkRunSchedules
            .Where(s => distinct.Contains(s.BulkRunScheduleId))
            .ToListAsync();
        foreach (var s in found) route.Schedules.Add(s);
    }

    /// <summary>K6: recent pickup addresses, for the final-mile origin box.
    ///
    /// Two passes on purpose. The first groups by the address text to get a
    /// usage count and the id of the most recent job at each address; the
    /// second reads the coordinates off exactly those jobs. Doing it in one
    /// grouped query would force an aggregate over the coordinates, and on
    /// medical-prod a single company + zip carries several distinct points
    /// because a linehaul child leg stores its own leg's pickup point. An
    /// averaged point would be somewhere no job has ever been.
    ///
    /// Scoped to the last 180 days: an address nobody has collected from in
    /// six months is not a suggestion, it is clutter.
    /// </summary>
    public async Task<List<PickupAddressSuggestionDto>> GetPickupAddressSuggestionsAsync(
        string? q, int max = 15)
    {
        var since = DateTime.UtcNow.AddDays(-180);
        var term = (q ?? string.Empty).Trim();

        var baseQuery = Context.TucJobs.AsNoTracking()
            .Where(j => !j.UcjbVoid
                        && j.CreatedTimeUtc >= since
                        && j.PickupAddressLine1 != null && j.PickupAddressLine1 != ""
                        && j.PickUpLatitude != null && j.PickUpLongitude != null);

        if (term.Length > 0)
        {
            baseQuery = baseQuery.Where(j =>
                j.PickupAddressLine1!.Contains(term)
                || (j.PickupAddressLine5 != null && j.PickupAddressLine5.Contains(term))
                || (j.PickupAddressLine7 != null && j.PickupAddressLine7.Contains(term)));
        }

        var grouped = await baseQuery
            .GroupBy(j => new
            {
                Company = j.PickupAddressLine1,
                Street3 = j.PickupAddressLine3,
                Street4 = j.PickupAddressLine4,
                City = j.PickupAddressLine5,
                Zip = j.PickupAddressLine7
            })
            .Select(g => new
            {
                g.Key,
                UsageCount = g.Count(),
                LatestJobId = g.Max(x => x.UcjbId)
            })
            // Frequency first so a real depot outranks a one-off, recency as
            // the tiebreak.
            .OrderByDescending(x => x.UsageCount)
            .ThenByDescending(x => x.LatestJobId)
            .Take(max)
            .ToListAsync();

        if (grouped.Count == 0)
        {
            return [];
        }

        var latestIds = grouped.Select(x => x.LatestJobId).ToList();
        var points = await Context.TucJobs.AsNoTracking()
            .Where(j => latestIds.Contains(j.UcjbId))
            .Select(j => new { j.UcjbId, j.PickUpLatitude, j.PickUpLongitude, j.CreatedTimeUtc })
            .ToDictionaryAsync(x => x.UcjbId);

        return
        [
            .. grouped.Select(g =>
            {
                var pt = points.GetValueOrDefault(g.LatestJobId);
                var street = string.Join(" ",
                    new[] { g.Key.Street3, g.Key.Street4 }
                        .Where(x => !string.IsNullOrWhiteSpace(x))
                        .Select(x => x!.Trim()));
                var label = string.Join(", ",
                    new[] { g.Key.Company?.Trim(), street, g.Key.City?.Trim(), g.Key.Zip?.Trim() }
                        .Where(x => !string.IsNullOrWhiteSpace(x)));
                return new PickupAddressSuggestionDto(
                    label,
                    Trimmed(g.Key.Company),
                    string.IsNullOrWhiteSpace(street) ? null : street,
                    Trimmed(g.Key.City),
                    Trimmed(g.Key.Zip),
                    pt?.PickUpLatitude,
                    pt?.PickUpLongitude,
                    g.UsageCount,
                    pt?.CreatedTimeUtc);
            })
        ];
    }

    /// <summary>M4d. Route auto-assign stamps COALESCE(roster.CourierId, Routes.DefaultCourierId)
    /// with no courier check, so refusing these writes is what keeps Client Drivers off tenant work.</summary>
    private async Task EnsureNotClientDriverAsync(int? courierId)
    {
        if (courierId is { } id && await Context.IsClientDriverCourierAsync(id))
        {
            throw new InvalidOperationException(CourierCandidateFilter.RefusalMessage + ".");
        }
    }

    private static void ValidateUpsert(UpsertRouteRequest req)
    {
        if (string.IsNullOrWhiteSpace(req.Name))
        {
            throw new InvalidOperationException("Route name is required.");
        }

        if (req.DefaultTargetType is not (null or 1 or 2 or 3))
        {
            throw new InvalidOperationException("DefaultTargetType must be 1, 2 or 3.");
        }

        if (req is { DefaultTargetType: not null, DefaultTargetId: null })
        {
            throw new InvalidOperationException("DefaultTargetId is required when DefaultTargetType is set.");
        }

        ValidateDirection(req.Direction, req.DepotId, req.Origin);
    }

    /// <summary>Feature 5.1. Mirrors CK_Routes_Direction so the operator gets a
    /// sentence instead of "The UPDATE statement conflicted with the CHECK
    /// constraint" (Msg 547), which names the constraint and nothing useful.
    ///
    /// Deliberately NOT stricter than the constraint. The database accepts a
    /// final-mile route carrying BOTH a depot and coordinates, because the
    /// resolver's attempt order already makes the depot win, and it accepts a
    /// first-mile route that still has leftover origin values, because no code
    /// path reads them when Direction = 1. Adding rules here that the database
    /// does not enforce would mean the API rejects rows that Configurator,
    /// which shares this table and knows nothing about these columns, can
    /// still write.</summary>
    private static void ValidateDirection(byte direction, int? depotId, RouteOriginDto? origin)
    {
        if (!RouteDirections.IsValid(direction))
        {
            throw new InvalidOperationException(
                $"Direction must be {RouteDirections.FirstMile} (first mile) or {RouteDirections.FinalMile} (final mile).");
        }

        if (direction != RouteDirections.FinalMile)
        {
            return;
        }

        var hasDepot = depotId.HasValue;
        var hasPoint = origin?.Latitude is not null && origin?.Longitude is not null;
        if (!hasDepot && !hasPoint)
        {
            throw new InvalidOperationException(
                "A final-mile route needs an origin to fan out from: choose a depot, " +
                "or set an origin address and geocode it so it has coordinates.");
        }

        // Half a coordinate pair is the mistake an operator actually makes -
        // typing a latitude and tabbing away. CK_Routes_Direction would let it
        // through whenever a depot is also set, and the resolver would then
        // silently never use the address side.
        var halfPoint = (origin?.Latitude is null) != (origin?.Longitude is null);
        if (halfPoint)
        {
            throw new InvalidOperationException(
                "An origin address needs both a latitude and a longitude. Geocode the address again.");
        }

        if (origin?.RadiusM is <= 0)
        {
            throw new InvalidOperationException("Origin radius must be greater than zero metres.");
        }
    }

    /// <summary>Feature 5.1. Copies the direction + origin shape onto the
    /// entity. One place, so Create, Update and Copy cannot drift.</summary>
    private static void ApplyDirection(RouteEntity route, byte direction, int? depotId, RouteOriginDto? origin)
    {
        route.Direction = direction;

        if (direction == RouteDirections.FirstMile)
        {
            // Clear the origin rather than leave it behind. The CHECK permits
            // stale values on a first-mile route, but a later flip back to
            // final mile would then silently inherit an address the operator
            // has long forgotten. The migration header calls this out as the
            // UI's job; this is the UI's server side.
            route.DepotId = null;
            route.OriginName = null;
            route.OriginAddress = null;
            route.OriginZip = null;
            route.OriginLatitude = null;
            route.OriginLongitude = null;
            route.OriginRadiusM = null;
            return;
        }

        route.DepotId = depotId;
        route.OriginName = Trimmed(origin?.Name);
        route.OriginAddress = Trimmed(origin?.Address);
        route.OriginZip = Trimmed(origin?.Zip);
        route.OriginLatitude = origin?.Latitude;
        route.OriginLongitude = origin?.Longitude;
        route.OriginRadiusM = origin?.RadiusM;
    }

    private static string? Trimmed(string? s) =>
        string.IsNullOrWhiteSpace(s) ? null : s.Trim();

    /// <summary>Feature 5.1. Null when the route carries no address origin, so
    /// the frontend can treat "has an address origin" as one test rather than
    /// six null checks.</summary>
    private static RouteOriginDto? BuildOrigin(RouteEntity r)
    {
        var any = r.OriginName is not null || r.OriginAddress is not null
                  || r.OriginZip is not null || r.OriginLatitude is not null
                  || r.OriginLongitude is not null || r.OriginRadiusM is not null;
        return any
            ? new RouteOriginDto(r.OriginName, r.OriginAddress, r.OriginZip,
                                 r.OriginLatitude, r.OriginLongitude, r.OriginRadiusM)
            : null;
    }

    private static string FormatWindow(TimeSpan? start, TimeSpan? end)
    {
        if (!start.HasValue && !end.HasValue)
        {
            return string.Empty;
        }

        var s = start.HasValue ? start.Value.ToString(@"hh\:mm") : "-";
        var e = end.HasValue ? end.Value.ToString(@"hh\:mm") : "-";
        return $"{s}-{e}";
    }

    private string CurrentUser()
    {
        var user = httpContextAccessor.HttpContext?.User;
        return user?.FindFirstValue(ClaimTypes.Email)
            ?? user?.FindFirstValue(ClaimTypes.Name)
            ?? "system";
    }
}
