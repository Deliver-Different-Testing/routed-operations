using System.ComponentModel.DataAnnotations;

namespace RoutedOperations.Core.Application.Dtos.Schedule;

/// <summary>
/// Request body for POST /api/schedules and PUT /api/schedules/{name}.
/// A schedule group is identified by Name. Save syncs:
///   * N tblBulkRunSchedule rows against the DayWindows array
///     (insert new, update existing by Id, delete rows not in the array)
///   * The three junctions (client / postcode / polygon) against the
///     three id-list arrays
///   * BulkZoneSchedule + TblBulkScheduleLinehaul as before
///
/// LegacyClientId is a read-only echo of the current group's per-row
/// ClientId (nullable). Rewriting it isn't supported here; to migrate
/// a legacy per-client group to the new junction pattern, save under a
/// new name and delete the old.
/// </summary>
public class ScheduleGroupUpsertRequest
{
    /// <summary>
    /// Existing header id when updating; null when creating a new group.
    /// Introduced 2026-09-08 alongside the header table. Present = update
    /// path (loads header, syncs day rows via header FK, renames header
    /// Name if needed). Absent = create path (fresh IsDefault=1 header +
    /// day rows).
    /// </summary>
    public int? ScheduleId { get; set; }
    [Required, StringLength(200)] public string Name { get; set; } = string.Empty;
    public string Description { get; set; }
    [Required] public int RegionId { get; set; }
    public int? PickupDepotId { get; set; }

    /// <summary>
    /// 'depot' (default, every schedule today), 'client' when the chain
    /// starts at the client's own address, or 'direct' when the goods go
    /// from the pickup address the BOOKING declares straight to the
    /// delivery address with no depot touched. Defaulted rather than
    /// required so the legacy POST /api/schedules contract keeps working: a
    /// caller that never heard of origin types gets today's behaviour.
    ///
    /// 'direct' is 6 characters, so the existing StringLength(6) already
    /// admits it; the length is left alone deliberately so an unknown
    /// longer value still fails validation rather than silently folding to
    /// 'depot'.
    /// </summary>
    [StringLength(6)] public string OriginType { get; set; } = "depot";

    /// <summary>
    /// Origin branch, required when OriginType is 'client' and ignored
    /// otherwise. Counterpart of PickupDepotId, not of RegionId, which
    /// stays the delivery branch taken from the Delivery leg.
    ///
    /// Forced to NULL for OriginType 'direct': a Direct schedule has no
    /// origin branch of its own, because the pickup address arrives with
    /// the booking. Its dispatch/reporting region is RegionId, the same
    /// Delivery-leg value every other schedule uses.
    /// </summary>
    public int? OriginRegionId { get; set; }

    public int? SpeedId { get; set; }
    public int? ParentSpeedId { get; set; }
    public bool? AutoBook { get; set; }
    public bool? BookPickup { get; set; }
    public bool? ApplyPickupCutoff { get; set; }
    public int? PickupCutoff { get; set; }
    public int? PostcodeGroupId { get; set; }
    public int? PickupPostcodeGroupId { get; set; }
    public int? PickupRatingSpeed { get; set; }
    public int? StorageState { get; set; }
    public int? DeliveryState { get; set; }
    public int? PickupBoxDiscount { get; set; }
    public int? DropOffLocationId { get; set; }
    public List<DayWindowUpsertRequest> DayWindows { get; set; } = [];
    /// <summary>F7 preservation (Steve 2026-09-20): nullable so an absent
    /// or explicit-null field is distinguishable from an explicit empty
    /// array. Null = "leave existing zones alone"; [] = "clear all zones";
    /// [...] = "replace". Prior shape (non-nullable List with = new()
    /// default) coerced absent to [], wiping live zone rows on saves that
    /// did not repopulate them.</summary>
    public List<ScheduleZoneUpsertRequest>? Zones { get; set; }

    /// <summary>
    /// M4 / B4 (2026-11-10): the operator's explicit choice to write Zones to
    /// every day. Only consulted when the schedule's live days currently hold
    /// different active zone sets; there, a request that sends Zones without
    /// this is refused rather than silently flattening the days.
    /// </summary>
    public bool? ApplyZonesToAllDays { get; set; }

    /// <summary>
    /// Zones the collection leg collects from (schedule-origin spec 3.2),
    /// persisted to BulkPickupZoneSchedule. Same null-means-leave-alone
    /// contract as Zones: a payload that omits it does not wipe the rows.
    /// </summary>
    public List<ScheduleZoneUpsertRequest>? PickupZones { get; set; }
    /// <summary>F7 preservation (Steve 2026-09-20): see Zones. Same
    /// null-vs-empty semantics.</summary>
    public List<ScheduleLinehaulUpsertRequest>? Linehauls { get; set; }
    /// <summary>Legacy id-based fallback. Only consulted when ClientCodes
    /// is absent (null) from the request payload - i.e. an API caller that
    /// does not have code strings handy. Operator writes from the React UI
    /// always send ClientCodes and this field is ignored.
    /// Nullable so binding an absent JSON field stays null (fall-through
    /// to this path); an explicit empty array reads as "no clients".</summary>
    public List<int>? ClientIds { get; set; }
    /// <summary>Operator-facing path AND authoritative desired set. When
    /// present in the payload (non-null, even as an empty array) this
    /// REPLACES the client link set wholesale - anything not in this array
    /// is unbound. Chip picker toggles by code. Unknown codes throw.
    /// Nullable so an absent JSON field remains null and the ClientIds
    /// fallback fires; explicit empty means "no clients".</summary>
    public List<string>? ClientCodes { get; set; }
    /// <summary>Individual postcodes bound to this schedule (M:N via tblSchedulePostcode).</summary>
    public List<int> PostcodeIds { get; set; } = [];
    /// <summary>Coverage polygons bound to this schedule (M:N via tblSchedulePolygon).</summary>
    public List<int> PolygonIds { get; set; } = [];
    /// <summary>Client-facing display name shown on the customer booking
    /// page. Empty string from the form is normalised to NULL on write so
    /// "cleared" and "unset" are distinguishable. Added 2026-09-22 (Steve F13).</summary>
    public string DisplayName { get; set; }
    /// <summary>Long-form description that pairs with DisplayName on the
    /// customer booking page. Empty string normalises to NULL on write.
    /// Added 2026-09-22 (Steve F13).</summary>
    public string DisplayDescription { get; set; }
    /// <summary>Whether the schedule can be booked at all (independent of
    /// AutoBook). Optional; unset defaults to true on both create and
    /// update paths so callers that don't know about the field keep the
    /// pre-F21 behaviour. Added 2026-09-22 (Steve F21).</summary>
    public bool? IsActive { get; set; }

    /// <summary>
    /// Whether every client can book this schedule (spec 6.1, Steve
    /// 2026-10-16). Writes tblBulkRunScheduleHeader.IsDefault, which until
    /// now no caller could set: create hardcoded true and update never
    /// touched it, so the modal's "Who can book this schedule" radio pair
    /// was decoration.
    ///
    /// Null means leave it alone on update, and true on create. That keeps
    /// every pre-6.1 caller on today's behaviour: the legacy POST
    /// /api/schedules contract still makes a default schedule, and a PUT
    /// that does not mention the field does not flip it.
    ///
    /// IsDefault is deliberately NOT the same thing as "has no client link
    /// rows". A default schedule may have clients configured on it; that is
    /// what section 6.1 rule 2 means by "configured for this client". The
    /// one tie between them is rule 3, enforced in ScheduleService: a
    /// non-default schedule needs at least one client, because a schedule
    /// neither default nor configured for anybody is bookable by nobody.
    /// </summary>
    public bool? IsDefault { get; set; }

    /// <summary>
    /// How many upcoming runs the booking page should offer for this
    /// schedule, 1 to 60. Null leaves it alone: on a schedule that has just
    /// collapsed the converter has already written one week's worth, which
    /// is the count of days in the mask, and on an old-shape schedule there
    /// is nowhere to store it.
    ///
    /// Writes the SCHEDULE's value. A client that needs a different number
    /// gets an override row instead, which this never touches.
    /// </summary>
    public byte? OccurrencesAhead { get; set; }

    /// <summary>
    /// D2: hide same-lane default schedules (same delivery depot, origin
    /// depot and speed) from the clients linked to this schedule. Null
    /// leaves it alone on update and means false on create. Only kept on a
    /// non-default schedule; a save that leaves the schedule default
    /// clears it.
    /// </summary>
    public bool? BlockDefaults { get; set; }

    /// <summary>
    /// UC #1206: the operator's answer to a duplicate-day-row refusal. Null
    /// on every ordinary save. See <see cref="DuplicateDayRowPickRequest"/>.
    /// </summary>
    public DuplicateDayRowPickRequest? RowPick { get; set; }
}

/// <summary>
/// UC #1206: which live day row to keep on each weekday that has rows booking
/// differently, chosen from the sets a refused save returned
/// (DuplicateDayRowConflictDto). The other rows on those weekdays are dropped
/// through the ordinary dropped-day path. Token is the conflict's Token, so a
/// pick made against rows that have changed since is refused.
/// </summary>
public class DuplicateDayRowPickRequest
{
    public List<int> RowIds { get; set; } = [];
    public string Token { get; set; } = string.Empty;
}

/// <summary>
/// Copy a schedule group. Source is identified by (SourceName +
/// SourceLegacyClientId). New group's identity: (NewName + LegacyClientId=null,
/// clients bound via the junction from ClientIds / ClientCodes).
///
/// Everything else - day-windows, zones, linehauls, polygon bindings,
/// individual postcode bindings - is duplicated verbatim. The new group
/// starts owning its own copies so subsequent edits on either don't leak
/// across.
/// </summary>
public class ScheduleCopyRequest
{
    /// <summary>
    /// Preferred: source header id (from ScheduleGroupDto.ScheduleId). If set,
    /// SourceName + SourceLegacyClientId below are ignored. Introduced
    /// 2026-09-08 alongside the header table.
    /// </summary>
    public int? SourceScheduleId { get; set; }
    /// <summary>Legacy tuple fallback (Name + LegacyClientId) - retained for one release.</summary>
    [StringLength(200)] public string SourceName { get; set; } = string.Empty;
    /// <summary>Null = the default source group. Set = a legacy per-client override source.</summary>
    public int? SourceLegacyClientId { get; set; }
    [Required, StringLength(200)] public string NewName { get; set; } = string.Empty;
    /// <summary>Client codes for the copy's new client link set. Empty
    /// AND ClientIds empty falls through to CopyClientLinks below. Non-empty
    /// resolves each code -> id, throws on unknown.</summary>
    public List<string> ClientCodes { get; set; } = [];
    /// <summary>Client ids for the copy. Empty AND ClientCodes empty falls
    /// through to CopyClientLinks below. Non-empty takes priority over that
    /// fall-through when ClientCodes is empty.</summary>
    public List<int> ClientIds { get; set; } = [];
    /// <summary>
    /// Only consulted when ClientCodes AND ClientIds are both empty, i.e.
    /// when the caller named no clients. True (the default) inherits the
    /// source's junction rows; false gives the copy no client links at all.
    ///
    /// The default is true because that is the documented contract of the
    /// legacy POST /api/schedules/copy endpoint, whose modal seeds the
    /// picker from the source's clients. POST /api/v2/schedules/{id}/copy
    /// sets it false: its own modal tells the operator "Client link rows are
    /// NOT copied", and before 2026-10-05 an empty list silently inherited
    /// them anyway, so copying a 40-client schedule produced a second
    /// 40-client schedule.
    /// </summary>
    public bool CopyClientLinks { get; set; } = true;
    /// <summary>
    /// M2 / B2 (2026-11-10): null or false makes the copy a client-specific
    /// (non-default) schedule; only an explicit true makes it a default. A
    /// copy used to be a default unconditionally, so every client in the
    /// region could book a half-edited copy (#2910 on Urgent prod).
    /// </summary>
    public bool? IsDefault { get; set; }
    /// <summary>
    /// D4: whether the copy starts active. Null falls back to
    /// ScheduleService.CopyStartsActiveDefault (false), so a half-edited copy
    /// is not bookable until someone switches it on.
    /// </summary>
    public bool? IsActive { get; set; }
}

public class DayWindowUpsertRequest
{
    /// <summary>Existing BulkRunScheduleId; null for a fresh window.</summary>
    public int? Id { get; set; }
    /// <summary>1 = Monday, 7 = Sunday (ISO).</summary>
    public short DayOfWeek { get; set; }
    /// <summary>"HH:mm" e.g. "08:30". Required.</summary>
    [Required] public string StartTime { get; set; } = string.Empty;
    [Required] public string EndTime { get; set; } = string.Empty;
    /// <summary>F11 Phase C (2026-09-24). Absolute cutoff day-of-week
    /// (1=Mon..7=Sun). NULL leaves the row on the legacy CutoffHours
    /// offset, which the service derives on write.</summary>
    public int? CutoffDay { get; set; }
    /// <summary>F11 Phase C (2026-09-24). Absolute cutoff wall-clock time
    /// as "HH:mm". NULL leaves the row on the legacy CutoffHours
    /// offset.</summary>
    public string CutoffTime { get; set; }
    /// <summary>End of the collection window as "HH:mm". Optional, and not
    /// compared with StartTime, which is the delivery window start.</summary>
    public string? PickupWindowEnd { get; set; }
    /// <summary>Spec 2026-12-09 M6. window / fixed / on_demand, or null.</summary>
    public string? PickupTimeMode { get; set; }
}

public class ScheduleZoneUpsertRequest
{
    public int Zone { get; set; }
    public bool? Active { get; set; }
}

public class ScheduleLinehaulUpsertRequest
{
    public string Name { get; set; }
    public bool? Active { get; set; }
    public decimal? Amount { get; set; }
    public decimal? AmountPercentage { get; set; }
    public int? FromDepotId { get; set; }
    public int? ToDepotId { get; set; }
    public int? Minutes { get; set; }
    public int? LinehaulRunId { get; set; }
    public bool? InsertToBulk { get; set; }
    public bool? ApplyDiscount { get; set; }
    public bool? ApplyAddOnPercentage { get; set; }
    public int[] WeekDay { get; set; } = [0, 0, 0, 0, 0, 0, 0];
    public int? DepartureAdvanceDays { get; set; }
    public bool? FromClientAddress { get; set; }
    public int? DropOffLocationId { get; set; }
    /// <summary>Per-leg service class override. Null = inherit from run / schedule.</summary>
    public int? SpeedId { get; set; }

    /// <summary>
    /// 1-based travel order of this leg within the schedule. The chain editor
    /// sends the leg's position in the chain. When a caller omits it the
    /// service falls back to this leg's position in the Linehauls array, so
    /// any client that sends legs in chain order gets the right answer without
    /// having to know about this field.
    /// </summary>
    public int? LegOrder { get; set; }

    /// <summary>Cartons once: pallets per unit, all cartons charged as one.</summary>
    public bool ChargePerConsignment { get; set; }
}
