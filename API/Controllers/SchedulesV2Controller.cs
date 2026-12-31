using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using DeliverDifferent.AccessControl.Authorization;
using Microsoft.EntityFrameworkCore;
using RoutedOperations.Core.Application.Dtos.Schedule;
using RoutedOperations.Core.Application.Services.Schedule;
using RoutedOperations.Core.Application.Utilities;

namespace RoutedOperations.API.Controllers;

/// <summary>
/// v2 read surface for the "Schedules NEW" page (Steve's 2026-09-08
/// KEVIN-NEW-SCHEDULES-VIEW-MULTI-CLIENT brief). Sits alongside the
/// legacy /api/schedules controller which powers the tuple-keyed
/// Schedules page. Both surfaces read the same tblBulkRunSchedule day
/// rows via the same ScheduleService; the difference is the semantic:
///
///   /api/schedules       - default view is "IsDefault only", tuple-keyed
///                          identity (Name + LegacyClientId), used by
///                          the legacy Schedules.tsx page.
///   /api/v2/schedules    - default view is "all live", id-keyed
///                          identity (ScheduleId only), used by the new
///                          SchedulesNew.tsx page with type + q filters
///                          per Steve's brief section 6.
///
/// Write endpoints (POST/PUT/DELETE) added alongside the BaseScheduleId
/// migration (20260914140000). Legacy controller stays live for the old
/// Schedules.tsx page and remains untouched. Both surfaces write through
/// the same ScheduleService.UpsertAsync so the group-shape contract is
/// consistent across paths.
/// </summary>
[ApiController]
[Route("api/v2/schedules")]
[Authorize(Policy = "RouteBuilder.Read")]
// Access Control switch: Schedules (NEW), and Client Overrides which opens the same detail modal.
// Several routes here are absolute (~/api/v2/clients/..., /api/v2/schedule-bundles...),
// so key by caller, not by route prefix (Routed Ops switches spec step 3b).
// Actions other pages call declare their own keys below, which replace this one.
[RequireFeature("ro-schedules-new", "ro-client-overrides")]
public class SchedulesV2Controller(ScheduleService svc, ScheduleOverrideService overrides) : BaseController
{
    /// <summary>
    /// Translate an EF Core DbUpdateException into an operator-facing
    /// 400 message. The underlying SqlException usually names the FK or
    /// check constraint that failed - we surface that verbatim so the
    /// operator can act (e.g. "the client you picked was just deleted;
    /// refresh and try again") instead of an opaque 500.
    /// </summary>
    private IActionResult HandleDbUpdate(DbUpdateException ex)
    {
        var inner = ex.InnerException?.Message ?? ex.Message;
        return BadRequest(new { message = "Save failed: " + inner });
    }
    /// <summary>
    /// List all live schedule headers. Filters:
    ///
    ///   type  = all | default | shared | override
    ///     - all      : every live header (default).
    ///     - default  : IsDefault = 1 only.
    ///     - shared   : IsDefault = 0 AND has >=1 link row.
    ///     - override : reserved. BaseScheduleId column has not shipped
    ///                  yet - always returns empty until the migration
    ///                  lands (Phase 4). Present in the enum so the
    ///                  frontend can select the filter and get an empty
    ///                  list rather than a schema error.
    ///
    ///   q     = substring match on Name, on the legacy per-client code, or on
    ///           the code of any linked client (case-insensitive). S2.
    ///   depots = pipe-separated depot names. Keeps a schedule whose origin
    ///           depot or delivery region has one of the names. Applied before
    ///           paging (S1); it used to run in the browser on one page only.
    ///   hideAllClients = SP2. With clientIds/clientId set, drop the base
    ///           "All clients" schedules before paging. Ignored otherwise.
    ///   active = BE1. active | inactive | all (header IsActive). Missing
    ///           means all, so callers that do not send it are unchanged.
    ///   speedIds = BE1. CSV of speed ids, same style as clientIds. Matches
    ///           the row's SpeedId (first live day row's speed).
    ///   q with * = BE1. * is any run of characters (WildcardMatcher); a q
    ///           of only * is no search.
    ///   q words = BE2. Without * every whitespace-separated word must be
    ///           found in some field (MatchesSearch). With * the whole q is
    ///           one pattern.
    ///   type=overrides = BE2. Schedules with at least one client override.
    ///   sort / dir = BE2. ScheduleListSort keys, asc (default) or desc,
    ///           applied before paging. No sort = the order as before.
    /// Page rows carry linkedClients (BE2), never the cached summary.
    /// </summary>
    [HttpGet]
    public async Task<IActionResult> List(
        [FromQuery] string? type = "all",
        [FromQuery] string q = null,
        [FromQuery] int? clientId = null,
        [FromQuery] string clientIds = null,
        [FromQuery] int page = 0,
        [FromQuery] int pageSize = 0,
        [FromQuery] string depots = null,
        [FromQuery] bool hideAllClients = false,
        [FromQuery] string? active = null,
        [FromQuery] string speedIds = null,
        [FromQuery] string? sort = null,
        [FromQuery] string? dir = null)
    {
        if (ScheduleListSort.Validate(sort, dir) is { } sortError)
        {
            return BadRequest(new { message = sortError });
        }

        try
        {
            // View-as-client resolution. `clientIds` (CSV of int) takes
            // precedence over the single `clientId` legacy param so the
            // multi-client picker on the Schedules NEW page can send
            // multiple ids at once; the backend UNIONs the per-client
            // resolution set (a schedule is bookable if it's bookable
            // for ANY of the selected clients). Empty selection = full
            // live set.
            var parsedIds = ParseClientIds(clientIds);
            List<ScheduleGroupSummaryDto> all;
            if (parsedIds.Count > 0)
            {
                var byId = new Dictionary<int, ScheduleGroupSummaryDto>();
                foreach (var id in parsedIds)
                {
                    var list = await svc.ListSummaryAsync(clientId: id);
                    foreach (var s in list)
                        byId.TryAdd(s.ScheduleId, s);
                }
                all = [.. byId.Values.OrderBy(s => s.Name, StringComparer.OrdinalIgnoreCase)];
            }
            else if (clientId is > 0)
            {
                all = await svc.ListSummaryAsync(clientId: clientId.Value);
            }
            else
            {
                all = await svc.ListSummaryAsync(clientId: null, includeAllLive: true);
            }

            var filtered = type?.ToLowerInvariant() switch
            {
                // Bases (headers with no BaseScheduleId) split into two
                // buckets by the header's own IsDefault flag. Overrides are
                // anything with a BaseScheduleId set - populated as soon as
                // migration 20260914140000 applies. Pre-migration the
                // BaseScheduleId is always null so "override" returns
                // empty which is the correct behaviour.
                //
                // Spec 6.1 rule 4: this used to infer the bucket from
                // "LegacyClientId == null && ClientCount == 0". That is the
                // same mistake the modal made, and it puts a default schedule
                // in the "shared" bucket the moment a client is configured on
                // it, which is a thing 6.1 makes ordinary. Behaviour-neutral
                // on today's data (checked on staging: IsDefault agrees with
                // the old predicate on all 2,059 live headers), and correct
                // from here on.
                "default"  => all.Where(s => s.BaseScheduleId == null && s.IsDefault),
                "shared"   => all.Where(s => s.BaseScheduleId == null && !s.IsDefault),
                "override" => all.Where(s => s.BaseScheduleId != null),
                // BE2: bases with at least one nested client override row.
                "overrides" => all.Where(s => s.Overrides is { Count: > 0 }),
                _          => all
            };

            filtered = active?.Trim().ToLowerInvariant() switch
            {
                null or "" or "all" => filtered,
                "active"   => filtered.Where(s => s.IsActive),
                "inactive" => filtered.Where(s => !s.IsActive),
                _ => throw new InvalidOperationException("active must be active, inactive or all."),
            };

            var wantedSpeeds = ParseClientIds(speedIds);
            if (wantedSpeeds.Count > 0)
            {
                filtered = filtered.Where(s => s.SpeedId is { } sp && wantedSpeeds.Contains(sp));
            }

            if (!WildcardMatcher.IsMatchAll(q))
            {
                var needle = q.Trim();
                var linkedByWord = await svc.ScheduleIdsLinkedToClientWordsAsync(WildcardMatcher.Words(needle));
                // SP1: legacy RunBuilder and Bulk Import name a schedule by its
                // day-row id, so that id finds the schedule that owns the row.
                // A header id wins: most header ids are also the day-row id of
                // a different schedule, so the day row is only a fallback when
                // no live header has that id, in this list or (checked in the
                // service, F5) anywhere in the tenant.
                var idHits = new HashSet<int>();
                if (ParseIdNeedle(needle) is { } idNeedle && !all.Any(s => s.ScheduleId == idNeedle))
                {
                    idHits.UnionWith(await svc.ScheduleIdsOwningDayRowAsync(idNeedle));
                }

                filtered = filtered.Where(s => MatchesSearch(s, needle, linkedByWord, idHits));
            }

            // SP2: only a client view hides the "All clients" schedules; the
            // unfiltered list keeps them whatever the flag says.
            var clientView = parsedIds.Count > 0 || clientId is > 0;
            if (HidesAllClients(clientView, hideAllClients, type))
            {
                filtered = filtered.Where(s => KeepInClientView(s.IsDefault, s.BaseScheduleId, hideAllClients));
            }

            var wantedDepots = ParseDepots(depots);
            if (wantedDepots.Count > 0)
            {
                filtered = filtered.Where(s => MatchesDepots(s.PickupDepotName, s.RegionName, wantedDepots));
            }

            // Server-side pagination. `pageSize <= 0` means "return
            // everything" (back-compat with the pre-2026-09-15 shape:
            // the SchedulesTable will page client-side across the full
            // set). `pageSize > 0` triggers the paged shape which the
            // frontend now consumes so tenants with 10k+ schedules do
            // not fetch the whole list on every filter change.
            var full = ScheduleListSort.Apply(filtered.ToList(), sort, dir);
            var total = full.Count;
            List<ScheduleGroupSummaryDto> pageRows = pageSize <= 0
                ? full
                : [.. full.Skip(Math.Max(0, page) * pageSize).Take(pageSize)];
            // BE2: every linked client, for the returned rows only. `with`
            // copies, so the cached summary rows are left untouched.
            var linked = await svc.LinkedClientsForAsync([.. pageRows.Select(s => s.ScheduleId)]);
            pageRows = [.. pageRows.Select(s => s with { LinkedClients = linked.GetValueOrDefault(s.ScheduleId) ?? [] })];
            return Ok(new { response = new
            {
                rows = pageRows,
                total,
                page = Math.Max(0, page),
                pageSize
            }});
        }
        catch (InvalidOperationException ex)
        {
            return BadRequest(new { message = ex.Message });
        }
    }

    private static List<int> ParseClientIds(string csv)
    {
        if (string.IsNullOrWhiteSpace(csv))
        {
            return [];
        }

        return
        [
            .. csv.Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries)
                .Select(s => int.TryParse(s, out var v) ? v : 0)
                .Where(v => v > 0)
                .Distinct()
        ];
    }

    /// <summary>S2 / BE2: list search. Every word of the query
    /// (<see cref="WildcardMatcher.Words"/>) must be found in a field: name,
    /// display name, description, speed name (#1119), origin depot, delivery
    /// region, legacy client code, or a linked client's code or name
    /// (<paramref name="linkedByWord"/>, per word from the link table). SP1:
    /// the whole query as an id (<see cref="ParseIdNeedle"/>) matches the
    /// header id exactly, or the owners of that day-row id (<paramref name="idHits"/>).</summary>
    public static bool MatchesSearch(
        ScheduleGroupSummaryDto s, string needle, IReadOnlyDictionary<string, HashSet<int>> linkedByWord, ISet<int> idHits) =>
        ParseIdNeedle(needle) == s.ScheduleId
        || idHits.Contains(s.ScheduleId)
        || WildcardMatcher.MatchesAllWords(needle, w =>
            WildcardMatcher.Matches(s.Name, w)
            || WildcardMatcher.Matches(s.DisplayName, w)
            || WildcardMatcher.Matches(s.Description, w)
            || WildcardMatcher.Matches(s.SpeedName, w)
            || WildcardMatcher.Matches(s.PickupDepotName, w)
            || WildcardMatcher.Matches(s.RegionName, w)
            || WildcardMatcher.Matches(s.LegacyClientCode, w)
            || (linkedByWord.TryGetValue(w, out var ids) && ids.Contains(s.ScheduleId)));

    /// <summary>SP1: a needle that is only digits, optionally prefixed with
    /// one <c>#</c> ("2746" or "#2746"), is also a schedule id. Anything else,
    /// zero, or a number past int range is not.</summary>
    public static int? ParseIdNeedle(string? needle)
    {
        var text = needle?.Trim() ?? "";
        if (text.StartsWith('#'))
        {
            text = text[1..];
        }

        return text.Length > 0 && text.All(char.IsAsciiDigit) && int.TryParse(text, out var id) && id > 0
            ? id
            : null;
    }

    /// <summary>S1: pipe-separated depot names from the list's depot filter.
    /// Pipe, not comma, because depot names are free text.</summary>
    public static HashSet<string> ParseDepots(string depots) =>
        string.IsNullOrWhiteSpace(depots)
            ? new HashSet<string>(StringComparer.OrdinalIgnoreCase)
            : depots.Split('|', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries)
                .ToHashSet(StringComparer.OrdinalIgnoreCase);

    /// <summary>S1: same rule the page used to apply client-side: the origin
    /// depot or the delivery region has one of the chosen names. An empty
    /// choice keeps every row.</summary>
    public static bool MatchesDepots(string? pickupDepotName, string? regionName, HashSet<string> wanted) =>
        wanted.Count == 0
        || (pickupDepotName != null && wanted.Contains(pickupDepotName))
        || (regionName != null && wanted.Contains(regionName));

    /// <summary>SP2 / REVIEW3 C-7: hiding applies only in a client view, and
    /// never with the "default" type filter, which lists nothing else and
    /// would come back empty.</summary>
    public static bool HidesAllClients(bool clientView, bool hideAllClients, string? type) =>
        clientView && hideAllClients && !string.Equals(type, "default", StringComparison.OrdinalIgnoreCase);

    /// <summary>SP2: viewing as a client with <paramref name="hideAllClients"/>
    /// set drops the base "All clients" schedules (header IsDefault, not an
    /// override). Shared schedules and overrides stay: those are the ones the
    /// client was set up with. Without the flag every row stays.</summary>
    public static bool KeepInClientView(bool isDefault, int? baseScheduleId, bool hideAllClients) =>
        !hideAllClients || baseScheduleId != null || !isDefault;

    /// <summary>
    /// Full detail for one schedule header. Used by the edit modal's
    /// Clients / Route / Operating days / Roster tabs. Read-only for
    /// Phase 1; the write endpoints land in Phase 3 (Steve's brief
    /// section 7 phases 4 and 5).
    ///
    /// Reuses ScheduleService.GetDetailAsync so this stays byte-for-byte
    /// identical with the legacy /api/schedules/detail response. When
    /// override support ships the DTO will grow BaseScheduleId + a
    /// derived overriddenFields list; consumers already reading via
    /// ScheduleId keep working.
    /// </summary>
    [HttpGet("{scheduleId:int}")]
    public async Task<IActionResult> GetOne(int scheduleId)
    {
        try
        {
            var detail = await svc.GetDetailAsync(scheduleId);
            return Ok(new { response = detail });
        }
        catch (InvalidOperationException ex)
        {
            return NotFound(new { message = ex.Message });
        }
    }

    /// <summary>
    /// GET /api/v2/schedules/{id}/overrides - every client's delta on
    /// this schedule. Grouped by client with three scope blocks
    /// (schedule / collection / delivery). Clients with no delta rows
    /// are excluded. Backed by tblBulkRunScheduleOverride from the
    /// 2026-09-22 delta migration; supersedes the clone-based
    /// BaseScheduleId model (Steve F1 2026-09-20).
    /// </summary>
    /// <summary>
    /// GET /api/v2/schedules/{id}/occurrences?n= - the next runs this
    /// schedule would offer. Feeds the preview under the "occurrences
    /// ahead" field so a number the operator types turns into dates they
    /// can read. Read-only.
    ///
    /// `n` is optional and lets the preview track an UNSAVED edit: the
    /// modal passes what is in the box, not what is in the database.
    /// Omitted, it falls back to the schedule's own value.
    /// </summary>
    [HttpGet("{scheduleId:int}/occurrences")]
    public async Task<IActionResult> PreviewOccurrences(int scheduleId, [FromQuery] int? n)
    {
        try
        {
            var list = await svc.PreviewOccurrencesAsync(scheduleId, n);
            return Ok(new { response = list });
        }
        catch (InvalidOperationException ex)
        {
            return BadRequest(new { message = ex.Message });
        }
    }

    [HttpGet("{scheduleId:int}/overrides")]
    public async Task<IActionResult> ListOverrides(int scheduleId)
    {
        try
        {
            var list = await overrides.ListForScheduleAsync(scheduleId);
            return Ok(new { response = list });
        }
        catch (InvalidOperationException ex)
        {
            return BadRequest(new { message = ex.Message });
        }
    }

    /// <summary>
    /// GET /api/v2/clients/{clientId}/overrides - every schedule this
    /// client owns a delta on. Compact list feeding the client-first
    /// "you differ from N schedules" view.
    /// </summary>
    [HttpGet("~/api/v2/clients/{clientId:int}/overrides")]
    // Only the Client Overrides page.
    [RequireFeature("ro-client-overrides")]
    public async Task<IActionResult> ListClientOverrides(int clientId)
    {
        try
        {
            var list = await overrides.ListForClientAsync(clientId);
            return Ok(new { response = list });
        }
        catch (InvalidOperationException ex)
        {
            return BadRequest(new { message = ex.Message });
        }
    }

    // ─── Writes (Phase 3) ──────────────────────────────────────────

    /// <summary>
    /// POST /api/v2/schedules/{id}/clients - attach one or more clients
    /// to the schedule. Body `{ clientIds: int[] }`. Idempotent -
    /// already-attached client ids are silently skipped. Blocks
    /// attaching a client that has its own override of this base per
    /// Steve's section 5 invariant.
    /// </summary>
    [HttpPost("{scheduleId:int}/clients")]
    [Authorize(Policy = "RouteBuilder.Admin")]
    public async Task<IActionResult> AttachClients(int scheduleId, [FromBody] AttachClientsRequest? req)
    {
        try
        {
            var added = await svc.AttachClientsAsync(scheduleId, req?.ClientIds ?? []);
            return Ok(new { response = new { added } });
        }
        catch (InvalidOperationException ex)
        {
            return BadRequest(new { message = ex.Message });
        }
        catch (DbUpdateException ex) { return HandleDbUpdate(ex); }
    }

    /// <summary>
    /// DELETE /api/v2/schedules/{id}/clients/{clientId} - detach one
    /// client from the schedule.
    /// </summary>
    [HttpDelete("{scheduleId:int}/clients/{clientId:int}")]
    [Authorize(Policy = "RouteBuilder.Admin")]
    public async Task<IActionResult> DetachClient(int scheduleId, int clientId)
    {
        try
        {
            var removed = await svc.DetachClientAsync(scheduleId, clientId);
            return Ok(new { response = new { removed } });
        }
        catch (InvalidOperationException ex)
        {
            return BadRequest(new { message = ex.Message });
        }
        catch (DbUpdateException ex) { return HandleDbUpdate(ex); }
    }

    /// <summary>
    /// PUT /api/v2/schedules/{id}/overrides/{clientId} - full replace of
    /// this client's delta on this schedule. Every scope in the request
    /// wipes and re-writes its row (or deletes the row when the scope is
    /// null / wholly-null). An empty body deletes the client's override
    /// entirely (client returns to the base schedule). Steve F1
    /// 2026-09-20.
    /// </summary>
    [HttpPut("{scheduleId:int}/overrides/{clientId:int}")]
    [Authorize(Policy = "RouteBuilder.Admin")]
    public async Task<IActionResult> PutOverride(int scheduleId, int clientId, [FromBody] ScheduleOverridePutRequest? req)
    {
        try
        {
            var payload = req ?? new ScheduleOverridePutRequest(null, null, null);
            var actor = ScheduleHeaderStamp.UserName(User);
            await overrides.PutAsync(scheduleId, clientId, payload, actor, ScheduleHeaderStamp.ContactId(User));
            var list = await overrides.ListForScheduleAsync(scheduleId);
            var entry = list.FirstOrDefault(o => o.ClientId == clientId);
            return Ok(new { response = entry });
        }
        catch (InvalidOperationException ex)
        {
            return BadRequest(new { message = ex.Message });
        }
        catch (DbUpdateException ex) { return HandleDbUpdate(ex); }
    }

    /// <summary>
    /// DELETE /api/v2/schedules/{id}/overrides/{clientId} - remove every
    /// delta row for this client on this schedule. The client returns to
    /// the base schedule in full. Steve F1 2026-09-20.
    /// </summary>
    [HttpDelete("{scheduleId:int}/overrides/{clientId:int}")]
    [Authorize(Policy = "RouteBuilder.Admin")]
    public async Task<IActionResult> DeleteOverride(int scheduleId, int clientId)
    {
        try
        {
            await overrides.DeleteAsync(scheduleId, clientId, ScheduleHeaderStamp.UserName(User), ScheduleHeaderStamp.ContactId(User));
            return Ok(new { response = new { deleted = true } });
        }
        catch (InvalidOperationException ex)
        {
            return BadRequest(new { message = ex.Message });
        }
        catch (DbUpdateException ex) { return HandleDbUpdate(ex); }
    }

    /// <summary>
    /// POST /api/v2/schedules - create a new schedule header + day rows
    /// + junctions in one shot. Body is the same ScheduleGroupUpsertRequest
    /// the legacy PUT accepts, with `scheduleId = null`. Returns the fresh
    /// ScheduleGroupDto (including its new scheduleId) so the caller can
    /// open it in the detail modal without a round-trip.
    /// </summary>
    [HttpPost]
    [Authorize(Policy = "RouteBuilder.Admin")]
    public async Task<IActionResult> Create([FromBody] ScheduleGroupUpsertRequest? req)
    {
        if (req == null)
        {
            return BadRequest(new { message = "Body is required." });
        }

        req.ScheduleId = null;
        try
        {
            var saved = await svc.UpsertAsync(req);
            return Ok(new { response = saved });
        }
        catch (InvalidOperationException ex) { return BadRequest(ScheduleSaveRefusal.Body(ex)); }
        catch (DbUpdateException ex) { return HandleDbUpdate(ex); }
    }

    /// <summary>
    /// PUT /api/v2/schedules/{id} - update an existing schedule header +
    /// day rows + junctions. Path scheduleId wins; body's scheduleId (if
    /// any) is overridden.
    /// </summary>
    [HttpPut("{scheduleId:int}")]
    [Authorize(Policy = "RouteBuilder.Admin")]
    public async Task<IActionResult> Update(int scheduleId, [FromBody] ScheduleGroupUpsertRequest? req)
    {
        if (req == null)
        {
            return BadRequest(new { message = "Body is required." });
        }

        if (scheduleId <= 0)
        {
            return BadRequest(new { message = "scheduleId is required." });
        }

        req.ScheduleId = scheduleId;
        try
        {
            var saved = await svc.UpsertAsync(req);
            return Ok(new { response = saved });
        }
        // F1: when the reference check could not run, the body carries the
        // MessageId its real error was logged under (ScheduleSaveRefusal).
        catch (InvalidOperationException ex) { return BadRequest(ScheduleSaveRefusal.Body(ex)); }
        catch (DbUpdateException ex) { return HandleDbUpdate(ex); }
    }

    /// <summary>
    /// PUT /api/v2/schedules/{id}/clients - full replace of the schedule's
    /// link rows in one call. Body `{ clientIds: int[] }`. Adds missing,
    /// removes any not in the list; blocks any client that has its own
    /// override of this base per Steve's section 5 invariant.
    /// </summary>
    [HttpPut("{scheduleId:int}/clients")]
    [Authorize(Policy = "RouteBuilder.Admin")]
    public async Task<IActionResult> ReplaceClients(int scheduleId, [FromBody] AttachClientsRequest? req)
    {
        try
        {
            var (added, removed) = await svc.ReplaceClientsAsync(scheduleId, req?.ClientIds ?? []);
            return Ok(new { response = new { added, removed } });
        }
        catch (InvalidOperationException ex) { return BadRequest(new { message = ex.Message }); }
        catch (DbUpdateException ex) { return HandleDbUpdate(ex); }
    }

    /// <summary>
    /// POST /api/v2/schedules/{id}/retire - soft-delete the schedule
    /// header (sets RetiredUtc). Bookings + history preserved; live
    /// paths stop returning the schedule immediately. Wraps the
    /// existing ScheduleService.DeleteAsync retire path.
    /// </summary>
    [HttpPost("{scheduleId:int}/retire")]
    [RequireFeature("ro-schedules-new")]
    [Authorize(Policy = "RouteBuilder.Admin")]
    public async Task<IActionResult> Retire(int scheduleId)
    {
        try
        {
            await svc.DeleteAsync(scheduleId);
            return Ok(new { response = "ok" });
        }
        catch (InvalidOperationException ex)
        {
            return BadRequest(new { message = ex.Message });
        }
        catch (DbUpdateException ex) { return HandleDbUpdate(ex); }
    }

    /// <summary>
    /// POST /api/v2/schedules/{id}/is-active - flip the header's IsActive
    /// flag. Body `{ isActive: bool }`. Independent of AutoBook (which
    /// controls book-immediately vs stage); IsActive gates whether the
    /// schedule can be booked at all (Steve F21 2026-09-22).
    /// </summary>
    [HttpPost("{scheduleId:int}/is-active")]
    [RequireFeature("ro-schedules-new")]
    [Authorize(Policy = "RouteBuilder.Admin")]
    public async Task<IActionResult> SetIsActive(int scheduleId, [FromBody] SetIsActiveRequest? req)
    {
        if (req == null)
        {
            return BadRequest(new { message = "Body is required." });
        }

        try
        {
            var next = await svc.ToggleIsActiveAsync(scheduleId, req.IsActive);
            return Ok(new { response = new { isActive = next } });
        }
        catch (InvalidOperationException ex) { return BadRequest(new { message = ex.Message }); }
        catch (DbUpdateException ex) { return HandleDbUpdate(ex); }
    }

    /// <summary>
    /// POST /api/v2/schedules/{id}/copy - clone a schedule under a new
    /// name. Body `{ newName, clientIds?, copyClientLinks?, isDefault? }`. Wraps
    /// ScheduleService.CopyAsync. Copy carries the source's day rows +
    /// zones + polygons; client link rows are set to `clientIds` (or
    /// empty for a "default" copy).
    /// </summary>
    [HttpPost("{scheduleId:int}/copy")]
    [RequireFeature("ro-schedules-new")]
    [Authorize(Policy = "RouteBuilder.Admin")]
    public async Task<IActionResult> Copy(int scheduleId, [FromBody] CopyScheduleRequest? req)
    {
        try
        {
            if (req == null || string.IsNullOrWhiteSpace(req.NewName))
            {
                return BadRequest(new { message = "newName is required." });
            }

            var group = await svc.CopyAsync(req.ToServiceRequest(scheduleId));
            return Ok(new { response = new { scheduleId = group.ScheduleId } });
        }
        catch (InvalidOperationException ex)
        {
            return BadRequest(new { message = ex.Message });
        }
        catch (DbUpdateException ex) { return HandleDbUpdate(ex); }
    }

    /// <summary>
    /// GET /api/v2/schedule-bundles - Dane's Schedule Bundles.
    /// Read-only for Phase 1; POST /PUT /DELETE + client-attach land
    /// in Phase 3. Returns empty until migration 20260914140000
    /// applies (Steve's brief section 5). Renamed 2026-09-22 by
    /// Steve F18 - was /api/v2/schedule-groups.
    /// </summary>
    [HttpGet("/api/v2/schedule-bundles")]
    public async Task<IActionResult> ListBundles()
    {
        try
        {
            var list = await svc.ListScheduleBundlesAsync();
            return Ok(new { response = list });
        }
        catch (InvalidOperationException ex)
        {
            return BadRequest(new { message = ex.Message });
        }
    }

    /// <summary>
    /// GET /api/v2/schedule-bundles/{bundleId} - one bundle with its live
    /// members and the clients linked to them (bundle modal,
    /// SCHEDULE-BUNDLES-UI-2026-10-16).
    /// </summary>
    [HttpGet("/api/v2/schedule-bundles/{bundleId:int}")]
    public async Task<IActionResult> GetBundle(int bundleId)
    {
        try
        {
            var dto = await svc.GetBundleDetailAsync(bundleId);
            return Ok(new { response = dto });
        }
        catch (InvalidOperationException ex)
        {
            return NotFound(new { message = ex.Message });
        }
    }

    /// <summary>
    /// DELETE /api/v2/schedule-bundles/{bundleId}/clients/{clientId} - take
    /// one client off every member of the bundle (link rows only, same as a
    /// single-schedule detach). Returns rows removed.
    /// </summary>
    [HttpDelete("/api/v2/schedule-bundles/{bundleId:int}/clients/{clientId:int}")]
    [RequireFeature("ro-schedules-new")]
    [Authorize(Policy = "RouteBuilder.Admin")]
    public async Task<IActionResult> DetachClientFromBundle(int bundleId, int clientId)
    {
        try
        {
            var removed = await svc.DetachClientFromBundleAsync(bundleId, clientId);
            return Ok(new { response = new { removed } });
        }
        catch (InvalidOperationException ex)
        {
            return BadRequest(new { message = ex.Message });
        }
        catch (DbUpdateException ex) { return HandleDbUpdate(ex); }
    }

    /// <summary>
    /// POST /api/v2/schedule-bundles - create a Schedule Bundle with an
    /// initial member list. Body `{ name, description, scheduleIds[] }`.
    /// Returns the new bundleId.
    /// </summary>
    [HttpPost("/api/v2/schedule-bundles")]
    [RequireFeature("ro-schedules-new")]
    [Authorize(Policy = "RouteBuilder.Admin")]
    public async Task<IActionResult> CreateBundle([FromBody] CreateBundleRequest? req)
    {
        try
        {
            if (req == null)
            {
                return BadRequest(new { message = "Body is required." });
            }

            var id = await svc.CreateBundleAsync(req.Name, req.Description, req.ScheduleIds ?? []);
            return Ok(new { response = new { bundleId = id } });
        }
        catch (InvalidOperationException ex)
        {
            return BadRequest(new { message = ex.Message });
        }
        catch (DbUpdateException ex) { return HandleDbUpdate(ex); }
    }

    /// <summary>PUT /api/v2/schedule-bundles/{bundleId} - rename / redescribe.</summary>
    [HttpPut("/api/v2/schedule-bundles/{bundleId:int}")]
    [RequireFeature("ro-schedules-new")]
    [Authorize(Policy = "RouteBuilder.Admin")]
    public async Task<IActionResult> UpdateBundle(int bundleId, [FromBody] CreateBundleRequest? req)
    {
        try
        {
            if (req == null)
            {
                return BadRequest(new { message = "Body is required." });
            }

            await svc.UpdateBundleAsync(bundleId, req.Name, req.Description);
            return Ok(new { response = "ok" });
        }
        catch (InvalidOperationException ex)
        {
            return BadRequest(new { message = ex.Message });
        }
        catch (DbUpdateException ex) { return HandleDbUpdate(ex); }
    }

    /// <summary>
    /// GET /api/v2/clients/{clientId}/schedules - the resolution rule
    /// made visible per Steve's brief §5. Returns one row per schedule
    /// the client can actually book, tagged with why ("override" |
    /// "shared" | "default"). Feeds the "View as client" chip strip on
    /// the Schedules NEW tab.
    /// </summary>
    [HttpGet("/api/v2/clients/{clientId:int}/schedules")]
    [RequireFeature("ro-schedules-new")]
    public async Task<IActionResult> ClientSchedules(int clientId)
    {
        try
        {
            var rows = await svc.GetSchedulesForClientAsync(clientId);
            return Ok(new { response = rows });
        }
        catch (InvalidOperationException ex)
        {
            return BadRequest(new { message = ex.Message });
        }
    }

    /// <summary>
    /// POST /api/v2/schedule-bundles/{bundleId}/members - add schedules
    /// to a bundle. Body `{ scheduleIds: int[] }`. Idempotent.
    /// </summary>
    [HttpPost("/api/v2/schedule-bundles/{bundleId:int}/members")]
    [RequireFeature("ro-schedules-new")]
    [Authorize(Policy = "RouteBuilder.Admin")]
    public async Task<IActionResult> AddBundleMembers(int bundleId, [FromBody] AddBundleMembersRequest? req)
    {
        try
        {
            var added = await svc.AddBundleMembersAsync(bundleId, req?.ScheduleIds ?? [], req?.LinkExistingClients ?? false);
            return Ok(new { response = new { added } });
        }
        catch (InvalidOperationException ex)
        {
            return BadRequest(new { message = ex.Message });
        }
        catch (DbUpdateException ex) { return HandleDbUpdate(ex); }
    }

    /// <summary>DELETE /api/v2/schedule-bundles/{bundleId}/members/{scheduleId}.</summary>
    [HttpDelete("/api/v2/schedule-bundles/{bundleId:int}/members/{scheduleId:int}")]
    [RequireFeature("ro-schedules-new")]
    [Authorize(Policy = "RouteBuilder.Admin")]
    public async Task<IActionResult> RemoveBundleMember(int bundleId, int scheduleId)
    {
        try
        {
            var removed = await svc.RemoveBundleMemberAsync(bundleId, scheduleId);
            return Ok(new { response = new { removed } });
        }
        catch (InvalidOperationException ex)
        {
            return BadRequest(new { message = ex.Message });
        }
        catch (DbUpdateException ex) { return HandleDbUpdate(ex); }
    }

    /// <summary>DELETE /api/v2/schedule-bundles/{bundleId} - hard-delete.</summary>
    [HttpDelete("/api/v2/schedule-bundles/{bundleId:int}")]
    [RequireFeature("ro-schedules-new")]
    [Authorize(Policy = "RouteBuilder.Admin")]
    public async Task<IActionResult> DeleteBundle(int bundleId)
    {
        try
        {
            await svc.DeleteBundleAsync(bundleId);
            return Ok(new { response = "ok" });
        }
        catch (InvalidOperationException ex)
        {
            return BadRequest(new { message = ex.Message });
        }
        catch (DbUpdateException ex) { return HandleDbUpdate(ex); }
    }

    /// <summary>
    /// POST /api/v2/schedule-bundles/{bundleId}/clients - attach clients
    /// to every live member schedule of the bundle, defaults included (B3). Body
    /// `{ clientIds: int[] }`. Idempotent (already-attached pairs
    /// skipped). Returns the total number of link rows added.
    /// </summary>
    [HttpPost("/api/v2/schedule-bundles/{bundleId:int}/clients")]
    [RequireFeature("ro-schedules-new")]
    [Authorize(Policy = "RouteBuilder.Admin")]
    public async Task<IActionResult> AttachClientsToBundle(int bundleId, [FromBody] AttachClientsRequest? req)
    {
        try
        {
            var added = await svc.AttachClientsToBundleAsync(bundleId, req?.ClientIds ?? []);
            return Ok(new { response = new { added } });
        }
        catch (InvalidOperationException ex)
        {
            return BadRequest(new { message = ex.Message });
        }
        catch (DbUpdateException ex) { return HandleDbUpdate(ex); }
    }
}

public class AttachClientsRequest
{
    public int[] ClientIds { get; set; } = [];
}

public class CreateBundleRequest
{
    public string Name { get; set; }
    public string Description { get; set; }
    public int[] ScheduleIds { get; set; } = [];
}

public class AddBundleMembersRequest
{
    public int[] ScheduleIds { get; set; } = [];
    /// <summary>Also link every client already on the bundle to the new
    /// non-default members (bundle modal "link the N clients too?").</summary>
    public bool LinkExistingClients { get; set; }
}

public class CopyScheduleRequest
{
    public string NewName { get; set; }
    public int[] ClientIds { get; set; } = [];
    /// <summary>Bring the source's client links across. Only consulted when
    /// ClientIds is empty. Off unless the operator ticks it.</summary>
    public bool CopyClientLinks { get; set; }
    /// <summary>Null or false: the copy is client-specific. True: a default.</summary>
    public bool? IsDefault { get; set; }
    /// <summary>D4: null or false, the copy starts inactive. True: active.</summary>
    public bool? IsActive { get; set; }

    public ScheduleCopyRequest ToServiceRequest(int sourceScheduleId) => new()
    {
        SourceScheduleId = sourceScheduleId,
        NewName = NewName,
        ClientCodes = [],   // link-row semantics: copy uses ClientIds directly.
        ClientIds = [.. ClientIds ?? []],
        // An empty ClientIds means "no client links" unless the operator
        // ticked "copy client links" (M2 / B2, 2026-11-10). This used to be
        // hardcoded false, so the source's clients could never come along.
        // Defaulting to false keeps the 2026-10-05 fix: an empty list alone
        // never inherits a 40-client source's links.
        CopyClientLinks = CopyClientLinks,
        IsDefault = IsDefault,
        IsActive = IsActive
    };
}

public class SetIsActiveRequest
{
    public bool IsActive { get; set; }
}