namespace RoutedOperations.Core.Application.Dtos.RecurringRoute;

/// <summary>Feature 5.1 Routes.Direction values. A byte rather than an enum
/// because the column is tinyint and CK_Routes_Direction is the authority on
/// what is valid; an enum would invite a third member that the database
/// rejects.</summary>
// NOTE: plural on purpose. "RouteDirection" collides with
// Microsoft.AspNetCore.Routing.RouteDirection, which the implicit usings pull
// in, and the collision is a hard CS0104 at every use site. Do not "fix" the
// name back to the singular.
public static class RouteDirections
{
    /// <summary>Collect from the customer. Every pre-existing route.</summary>
    public const byte FirstMile = 1;

    /// <summary>Fan out from one origin to the drop.</summary>
    public const byte FinalMile = 2;

    public static bool IsValid(byte value) => value is FirstMile or FinalMile;
}

/// <summary>Where a final-mile route fans out from when the origin is an
/// ADDRESS rather than a depot. Grouped instead of six loose fields because
/// they move together: CK_Routes_Direction accepts a final-mile route with a
/// depot OR with a complete coordinate pair, so "has an address origin" is one
/// decision, not six.
///
/// RadiusM is METRES and may be null, in which case the resolver applies its
/// own documented 5000 m default.</summary>
public record RouteOriginDto(
    string? Name,
    string? Address,
    string? Zip,
    decimal? Latitude,
    decimal? Longitude,
    int? RadiusM);

/// <summary>Zip code attached to a route (via the RouteZipcodes junction).</summary>
public record RouteZipcodeDto(int ZipPolygonId, string Zip);

/// <summary>Bulk polygon summary attached to a route (id + name + centroid; full points list via /api/bulk-polygons/{id}).</summary>
public record RouteBulkPolygonDto(int PolygonId, string Name, decimal CentroidLatitude, decimal CentroidLongitude);

/// <summary>Schedule attached to a route (via the tblRouteSchedule junction).
/// Days is the list of ISO days-of-week (1=Mon...7=Sun) the schedule covers.
/// ScheduleId is the bound DAY-ROW id; HeaderId is the schedule header it
/// belongs to, which is what a header-keyed screen (the Roster tab) compares.</summary>
public record RouteScheduleDto(int ScheduleId, string Name, string Window, List<int> Days, int HeaderId);

/// <summary>
/// Read shape for a Route. Mirrors the Configurator TenantRouteDto contract
/// so operators moving between the two apps see identical fields.
/// TargetType: 1=Courier, 2=Agent, 3=NetworkPartner.
///
/// 2026-08-03: Schedule became M:N. The single ScheduleId/ScheduleName/
/// ScheduleWindow fields are kept for backwards-compat display (they show
/// the FIRST bound schedule so pre-migration UIs stay readable) but the
/// authoritative list lives in Schedules.
/// </summary>
public record RouteDto(
    int RouteId,
    string Name,
    string Area,
    byte? DefaultTargetType,
    int? DefaultTargetId,
    string DefaultTargetName,
    int? ScheduleId,
    string ScheduleName,
    string ScheduleWindow,
    List<RouteScheduleDto> Schedules,
    bool Active,
    List<RouteZipcodeDto> Zipcodes,
    List<RouteBulkPolygonDto> BulkPolygons,
    int RosterEntryCount,
    int BookingCount,
    int MappedStopsCount,
    DateTime CreatedAt,
    DateTime? UpdatedAt,
    // Feature 5.1. Appended rather than slotted in beside Area so the
    // positional arity change is confined to the tail and every existing
    // reader keeps reading the same field at the same index.
    byte Direction,
    int? DepotId,
    string DepotName,
    RouteOriginDto? Origin,
    // Final-mile tote scanning (spec 4.1 and 4.7). Appended for the same
    // reason Feature 5.1's three were: a positional reader keeps reading the
    // same field at the same index.
    //
    // Only meaningful on a final-mile route (Direction = 2). The master is the
    // booking whose realised job the driver opens to scan totes on and off.
    // A master is optional: it is set only when the route uses tote scanning,
    // and a route without one gets each delivery as its own job (final-mile
    // route setup spec 3.1). The editor shows the picker only for
    // Direction = 2.
    int? MasterBookingId = null,
    // "P5372BIO - Burbank to Lab" style label for the picker's selected state,
    // so the editor does not have to fetch the booking again to render it.
    string MasterBookingLabel = null,
    // 1 = the lab accepts sealed totes, 2 = every item is scanned out. Lives
    // on the master booking; defaults to 1 when the route has no master yet.
    byte FinalMileDeliveryMode = 1,
    bool LinkedSchedulesOnly = false,
    // Part F: who made the route and who last saved it. Routes.CreatedBy /
    // UpdatedBy hold the signed-in user's email (CurrentUser), "system" only
    // when there is no user. CreatedAt / UpdatedAt above are UTC.
    string CreatedBy = null,
    string UpdatedBy = null);

/// <summary>One live recurring booking bound to a route. Populated by the
/// read-only "Bookings on this route" list in the Route editor modal.</summary>
public record RouteBookingDto(
    int Id,
    string ClientName,
    string PickupWindow,
    string Days,
    DateTime? NextDue);

/// <summary>One booking the Route editor's master picker can offer. Mirrors
/// RecurringLinehaulBookingLookupDto, which does the same job for a linehaul
/// run; the only difference is that "linked" here means linked to a ROUTE.
///
/// Deliberately NOT sourced from RouteBookingDto / GetBookingsAsync: that
/// lists bookings already carrying this RouteId, and a final-mile master has
/// to be found and promoted before it carries one. Checked on Medical 21 Oct -
/// no booking anywhere carries RouteId = 15, so a picker fed from that list
/// would be empty on the one route this feature exists for.</summary>
public class RouteLinkableBookingDto
{
    public int BookingId { get; set; }
    public string JobNumber { get; set; } = string.Empty;
    public string? JobName { get; set; }
    public string? ClientName { get; set; }
    public string? PickupSummary { get; set; }
    public string? DeliverySummary { get; set; }
    /// <summary>The route this booking is already the master of, if any.</summary>
    public int? LinkedRouteId { get; set; }
    public bool IsMaster { get; set; }
    public bool LinkedToThisRoute { get; set; }
    /// <summary>True when this booking is a LINEHAUL master. Promoting it to a
    /// final-mile master would take it off its run, so the picker warns.</summary>
    public bool IsLinehaulMasterElsewhere { get; set; }
}

/// <summary>Create or replace-in-full payload. Empty BulkPolygonIds clears
/// all attached bulk polygons; omit the field entirely to keep them untouched.
/// ScheduleIds replaces the legacy single ScheduleId - empty list clears
/// all bound schedules.</summary>
public record UpsertRouteRequest(
    string Name,
    string Area,
    byte? DefaultTargetType,
    int? DefaultTargetId,
    List<int> ScheduleIds,
    bool Active,
    List<int> ZipPolygonIds,
    List<int>? BulkPolygonIds = null,
    // Feature 5.1. Defaulted so every existing caller and test keeps
    // compiling and keeps creating first-mile routes, which is what they
    // have always created.
    byte Direction = RouteDirections.FirstMile,
    int? DepotId = null,
    RouteOriginDto? Origin = null,
    // Final-mile tote scanning. Null means "leave the master alone", which is
    // what every caller that predates this sends, so an unrelated save cannot
    // demote a route's master by omission. Passing 0 clears it.
    int? MasterBookingId = null,
    // Null means "leave the mode alone". Only written when the route has a
    // master to write it to, since the column lives on the booking.
    byte? FinalMileDeliveryMode = null,
    // Null means "leave it alone", so a caller that predates the switch cannot
    // turn it off by omission.
    bool? LinkedSchedulesOnly = null);

/// <summary>Change only the tote scanning of a final-mile route: its master
/// booking and delivery mode. Used by the schedule drawer's delivery leg, so a
/// tote change there cannot replace the rest of the route the way the full PUT
/// does.
///
/// ExpectedMasterBookingId is the master the caller saw (null or 0 = none).
/// When the route has another master by now, nothing is changed.
/// MasterBookingId follows the PUT's rules: 0 clears, a booking id promotes it.
/// Null FinalMileDeliveryMode leaves the mode alone.</summary>
public record SetRouteMasterBookingRequest(
    int? ExpectedMasterBookingId,
    int MasterBookingId,
    byte? FinalMileDeliveryMode = null);

/// <summary>Copy an existing route's geometry + defaults into a new route.
/// Null ScheduleIds means "keep the source's schedules"; empty list means
/// "start with no schedules".</summary>
public record CopyRouteRequest(
    string Name,
    byte? DefaultTargetType,
    int? DefaultTargetId,
    List<int>? ScheduleIds,
    bool CopyZipcodes);

/// <summary>K6: one suggestion for the final-mile origin address box. Built
/// from pickup addresses this tenant has actually used, so the operator picks
/// instead of typing, and picks something already geocoded.
///
/// Coordinates come from the MOST RECENT job at that address rather than an
/// aggregate. Measured on medical-prod: the same company + zip carries several
/// different points across jobs, because a linehaul child leg stores its own
/// leg's pickup point rather than the family's. Averaging them would invent a
/// location that no job ever used; "where we collected from last time" is a
/// statement that can be checked.
///
/// UsageCount is how many non-void jobs share the address, so a one-off
/// mistyped address sorts below a real depot.</summary>
public record PickupAddressSuggestionDto(
    string Label,
    string? Company,
    string? Address,
    string? City,
    string? Zip,
    decimal? Latitude,
    decimal? Longitude,
    int UsageCount,
    DateTime? LastUsedUtc);

/// <summary>Autocomplete result for the zip search picker.</summary>
public record ZipcodeLookupDto(int ZipPolygonId, string Zip, decimal? Latitude, decimal? Longitude);

/// <summary>
/// One row of the recurring-route modal's Coverage lookup (polygons spec
/// part 1). Postcodes and custom polygons share a box now, so they share a
/// result shape: Kind tells the chip which colour and icon to use, and Id
/// means ZipPolygonId or PolygonId accordingly.
/// </summary>
public record CoverageLookupDto(
    /// <summary>"postcode" or "polygon".</summary>
    string Kind,
    int Id,
    string Label,
    /// <summary>Polygon's own colour, so the chip is visibly not a postcode.
    /// Null for postcodes.</summary>
    string ColorHex,
    decimal? Latitude,
    decimal? Longitude);

/// <summary>Segmented list of assignable targets (couriers / agents / NPs).</summary>
public record AssignableTargetDto(int Id, string Name, string Hint);
public record AssignableTargetsResponse(
    List<AssignableTargetDto> Couriers,
    List<AssignableTargetDto> Agents,
    List<AssignableTargetDto> Nps);

/// <summary>Roster entry attached to a route (Dispatch_RouteRoster row).</summary>
public record RouteRosterEntryDto(
    int RouteRosterId,
    int RouteId,
    byte? TargetType,
    int? TargetId,
    string TargetName,
    DateTime? RosterDate,
    byte? DayOfWeek,
    bool IsActive,
    DateTime CreatedAt);

/// <summary>Create a new roster entry. Exactly one of RosterDate / DayOfWeek must be set.</summary>
public record UpsertRouteRosterRequest(
    byte TargetType,
    int TargetId,
    DateTime? RosterDate,
    byte? DayOfWeek);

/// <summary>Schedule picker entry, one per live (non-retired) schedule header.
/// Id is a DAY-ROW id (the header's lowest live day row), because that is what
/// tblRouteSchedule stores; HeaderId is for display and matching only and must
/// never be submitted as a schedule id. ClientCodes come from tblScheduleClient.</summary>
public record ScheduleLookupDto(
    int Id,
    string Name,
    string StartTime,
    string EndTime,
    List<int> Days,
    int HeaderId,
    bool IsActive,
    List<string> ClientCodes);

/// <summary>POST schedules/coverage-match body (final-mile route setup spec
/// 4.2). The editor's coverage, usually unsaved, hence a body and not a route
/// id. Null lists read as empty.</summary>
public record CoverageMatchRequest(
    byte Direction,
    List<int> ZipPolygonIds,
    List<int> BulkPolygonIds);

/// <summary>One live schedule header that covers at least one route postcode
/// at its delivery end. ScheduleId is the same DAY-ROW id the lookup returns
/// for that header, so the editor can join on it; HeaderId is for matching a
/// ticked schedule whose bound day row is not the lookup's.</summary>
public record CoverageMatchRowDto(
    int ScheduleId,
    int HeaderId,
    int MatchedCount,
    bool DepotWide);

public record CoverageMatchResponse(
    int RoutePostcodeCount,
    List<CoverageMatchRowDto> Rows);

/// <summary>Full polygon shape for the map layer - one row per zip.</summary>
public record ZipPolygonShapeDto(
    int ZipPolygonId,
    string Zip,
    decimal? Latitude,
    decimal? Longitude,
    string Wkt);

/// <summary>
/// What points at a route, used to refuse a permanent delete with a
/// reason instead of letting it fail as a raw constraint error.
///
/// SEVEN counts for EIGHT references, and the asymmetry is deliberate:
///
///   * Five come from foreign keys on dbo.Routes (tucJob,
///     Dispatch_RouteRoster, RouteZipcodes, tblRouteSchedule,
///     tblBulkRunPolygonRoute). Counting them is only to produce a
///     readable message - the FK is what actually prevents the orphan.
///   * Two have NO foreign key at all: tucJobBooking.RouteId and
///     tblBulkJob.RouteId. Nothing in the database stops a delete from
///     stranding those, so counting them IS the protection. Steve's rule
///     was "no jobs, no bookings", and bookings are in this unprotected
///     pair.
///   * The eighth, tblLinehaulTote.FinalMileRouteId, is NOT counted. The
///     application has no SELECT grant on tblLinehaulTote - that table
///     and tblLinehaulToteItem carry no permissions at all, and the MARS
///     procedures reach them through ownership chaining - so a direct
///     read fails with "SELECT permission was denied". Its foreign key
///     still blocks the delete, and the 547 handler in HardDeleteAsync
///     turns that into the same refusal.
/// </summary>
public record RouteUsageDto(
    int Jobs,
    int Bookings,
    int BulkJobs,
    int RosterEntries,
    int Zipcodes,
    int Schedules,
    int Polygons)
{
    /// <summary>True when nothing we can see references the route. Totes
    /// are not included; see the type remarks.</summary>
    public bool IsUnused =>
        Jobs == 0 && Bookings == 0 && BulkJobs == 0 && RosterEntries == 0
        && Zipcodes == 0 && Schedules == 0 && Polygons == 0;

    /// <summary>
    /// Why the route cannot be removed, naming EVERY blocker rather than
    /// the first one found. An operator who clears one reference and is
    /// then refused for a second is being made to discover the list one
    /// round trip at a time.
    /// </summary>
    public string BlockReason()
    {
        if (IsUnused)
        {
            return null;
        }

        var parts = new List<string>();
        Add(Jobs, "job", "jobs");
        Add(Bookings, "recurring booking", "recurring bookings");
        Add(BulkJobs, "bulk job", "bulk jobs");
        Add(RosterEntries, "roster entry", "roster entries");
        Add(Zipcodes, "bound postcode", "bound postcodes");
        Add(Schedules, "bound schedule", "bound schedules");
        Add(Polygons, "bound polygon", "bound polygons");
        var total = Jobs + Bookings + BulkJobs + RosterEntries + Zipcodes + Schedules + Polygons;
        return $"This route still has {string.Join(", ", parts)}. "
            + (total == 1 ? "Remove it first, " : "Remove them first, ")
            + "or deactivate the route instead.";

        void Add(int n, string one, string many)
        {
            if (n > 0)
            {
                parts.Add($"{n} {(n == 1 ? one : many)}");
            }
        }
    }
}

/// <summary>
/// Result of dbo.UTL_stpRouteRoster_ApplyToJobs for one route: jobs whose
/// courier changed, and jobs the call did not reach within its time budget
/// (the nightly run does those).
/// </summary>
public record RosterApplyResult(int JobsUpdated, int JobsPending);
