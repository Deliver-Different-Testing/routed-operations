using RoutedOperations.Core.Domain.Despatch;

namespace RoutedOperations.Core.Application.Services.Schedule;

/// <summary>
/// The one "which schedules can this client book" rule, shared by the
/// Schedules screens (ScheduleService) and Bulk Import (BookableSchedules,
/// BulkImportJobFactory, AddressService through BookableSchedules).
///
/// Header level (card bulk-import-schedule-client-links, 2026-12-01):
///   a client can book every live header it has a tblScheduleClient link
///   row for, PLUS every live IsDefault header. This is the UNION rule the
///   booking functions use (DD_fncJob_GetClientAvailableBulkRunSchedule /
///   UTL_fncJob_GetClientAvailableBulkRunScheduleAt: "link OR IsDefault");
///   it is NOT "defaults only when there are no links".
///
///   Optional (hideClonedDefaults): also drop a default the client owns a
///   clone of (a linked header whose BaseScheduleId points at it). Bulk
///   Import and the client's schedule list (GetSchedulesForClientAsync) do
///   this so the clone replaces the default; the booking functions do NOT
///   read BaseScheduleId, and the Schedules screen's client filter keeps
///   listing both.
///
/// Lane level (day rows only, see <see cref="BlockedLaneKey"/>): a live,
/// active, non-default schedule linked to the client with BlockDefaults set
/// hides the client's UNLINKED default day rows on the same lane (delivery
/// depot, origin depot, speed), as the booking functions do (D2,
/// 2026-11-12). Like the booking functions, the day row's ClientId plays
/// no part in it.
/// </summary>
public static class ScheduleClientResolver
{
    /// <summary>
    /// Live header ids the client can book. <paramref name="headers"/> may
    /// include retired headers; they are ignored. With
    /// <paramref name="hideClonedDefaults"/> a default the client owns a
    /// linked clone of is left out.
    /// </summary>
    public static HashSet<int> BookableHeaderIds(
        IEnumerable<BulkRunScheduleHeader> headers,
        IReadOnlySet<int> linkedScheduleIds,
        bool hideClonedDefaults)
    {
        var live = headers.Where(h => h.RetiredUtc == null).ToList();

        // A client's own clone of a default replaces the default for that
        // client (ScheduleService.GetSchedulesForClientAsync, brief §5).
        var replacedBaseIds = hideClonedDefaults
            ? live
                .Where(h => linkedScheduleIds.Contains(h.ScheduleId) && h.BaseScheduleId.HasValue)
                .Select(h => h.BaseScheduleId!.Value)
                .ToHashSet()
            : [];

        return live
            .Where(h => linkedScheduleIds.Contains(h.ScheduleId)
                || (h.IsDefault && !replacedBaseIds.Contains(h.ScheduleId)))
            .Select(h => h.ScheduleId)
            .ToHashSet();
    }

    /// <summary>
    /// Lane key for BlockDefaults, the same resolution as the booking
    /// functions: origin is the header's OriginRegionId for a client-origin
    /// schedule, the delivery Region for a direct one, otherwise the day
    /// row's PickupDepotId (or Region when that is 0 / NULL). A NULL origin
    /// matches nothing. Speeds compare through ISNULL(SpeedId, -1).
    /// </summary>
    public static (int? Region, int? OriginDepotId, int SpeedKey) BlockedLaneKey(
        BulkRunScheduleHeader header, int? region, int? pickupDepotId, int? speedId)
    {
        var originType = header.OriginType ?? "depot";
        int? origin = originType switch
        {
            "client" => header.OriginRegionId,
            "direct" => region,
            _ => pickupDepotId is null or 0 ? region : pickupDepotId,
        };
        return (region, origin, speedId ?? -1);
    }
}
