using Microsoft.EntityFrameworkCore;
using RoutedOperations.Core.Application.Services.Schedule;
using RoutedOperations.Core.Domain;
using RoutedOperations.Core.Domain.Despatch;

namespace RoutedOperations.Core.Application.Services.BulkImport;

/// <summary>
/// Day-row projection of tblBulkRunSchedule used by the Bulk Import wizard
/// (service / schedule pickers and depot bucketing). IsClientOwn is true
/// when the client is linked to the schedule (or the day row names the
/// client); false for a default it is offered only as a default.
/// </summary>
public sealed record BookableScheduleRow(
    int BulkRunScheduleId,
    int ScheduleId,
    string Name,
    int? Region,
    int? SpeedId,
    short? DayOfWeek,
    TimeSpan? StartTime,
    int CutoffHours,
    int? ClientId = null,
    bool IsClientOwn = false);

/// <summary>
/// Loads the schedule day rows a client can actually book.
///
/// Which schedules (card bulk-import-schedule-client-links, 2026-12-01):
///   - the live headers <see cref="ScheduleClientResolver.BookableHeaderIds"/>
///     returns: linked (tblScheduleClient) plus defaults, minus a default
///     the client owns a clone of (Bulk Import only; the booking functions
///     do not read BaseScheduleId);
///   - plus legacy day rows whose ClientId names this client, so an old
///     per-client schedule with no link row is not lost.
/// The day-row ClientId is no longer a filter. Every schedule built in
/// Schedules NEW leaves it NULL, so "ClientId IS NULL" offered every new
/// schedule to every client (Cheetah: EFW was offered Hub Group's).
/// A header-less day row is bookable only for the client it names.
///
/// Then, unchanged, the same header + client-override rules as
/// dbo.fnScheduleForClient for the fields the wizard cares about:
///   - retired headers (RetiredUtc set) are excluded;
///   - IsActive resolves as COALESCE(override.IsActive, header.IsActive);
///   - a client WeekDays mask (7 chars, Mon..Sun, '1' = runs) removes day
///     rows for days the client does not run.
/// And BlockDefaults, as the booking functions apply it: an active linked
/// non-default schedule with BlockDefaults hides the client's unlinked
/// default day rows on the same lane.
/// </summary>
public static class BookableSchedules
{
    public static async Task<List<BookableScheduleRow>> LoadAsync(
        DynamicDespatchDbContext context,
        int clientId,
        CancellationToken ct = default)
    {
        // Retired headers are loaded too, only so a legacy client-named day
        // row on a retired header can be told apart from a header-less one.
        var allHeaders = await context.BulkRunScheduleHeaders
            .AsNoTracking()
            .ToListAsync(ct);
        var headers = allHeaders.Where(h => h.RetiredUtc == null).ToList();
        var headersById = headers.ToDictionary(h => h.ScheduleId);
        var retiredIds = allHeaders.Where(h => h.RetiredUtc != null).Select(h => h.ScheduleId).ToHashSet();

        var linkedIds = (await context.ScheduleClients
                .AsNoTracking()
                .Where(sc => sc.ClientId == clientId)
                .Select(sc => sc.ScheduleId)
                .ToListAsync(ct))
            .ToHashSet();

        var bookableIds = ScheduleClientResolver.BookableHeaderIds(headers, linkedIds, hideClonedDefaults: true);
        var bookableIdList = bookableIds.ToList();

        var dayRows = await context.TblBulkRunSchedules
            .AsNoTracking()
            .Where(s => bookableIdList.Contains(s.ScheduleId) || s.ClientId == clientId)
            .Select(s => new
            {
                s.BulkRunScheduleId,
                s.ScheduleId,
                s.Name,
                s.Region,
                s.SpeedId,
                s.DayOfWeek,
                s.StartTime,
                s.CutoffHours,
                s.ClientId,
                s.PickupDepotId
            })
            .ToListAsync(ct);

        if (dayRows.Count == 0)
        {
            return [];
        }

        var headerIds = dayRows.Select(r => r.ScheduleId).Distinct().ToList();

        // Schedule-scope rows only. LegOrdinal / DayOfWeek are always 0
        // today; prefer the whole-week (DayOfWeek 0) row if more appear.
        var overrides = (await context.BulkRunScheduleOverrides
                .AsNoTracking()
                .Where(o => o.ClientId == clientId
                    && o.Scope == BulkRunScheduleOverride.ScopeSchedule
                    && headerIds.Contains(o.ScheduleId))
                .Select(o => new { o.ScheduleId, o.DayOfWeek, o.IsActive, o.WeekDays })
                .ToListAsync(ct))
            .GroupBy(o => o.ScheduleId)
            .ToDictionary(g => g.Key, g => g.OrderBy(o => o.DayOfWeek).First());

        // BlockDefaults lanes come from every day row of the blocking
        // schedule, all weekdays, before any weekday mask, as in the booking
        // functions. "Active" is header.IsActive and not switched off for
        // this client.
        var blockedLanes = dayRows
            .Where(r => headersById.TryGetValue(r.ScheduleId, out var h)
                        && linkedIds.Contains(r.ScheduleId)
                        && h is { IsDefault: false, IsActive: true, BlockDefaults: true }
                        && !(overrides.TryGetValue(r.ScheduleId, out var o) && o.IsActive == false))
            .Select(r => ScheduleClientResolver.BlockedLaneKey(
                headersById[r.ScheduleId], r.Region, r.PickupDepotId, r.SpeedId))
            .Where(k => k.OriginDepotId.HasValue)
            .ToHashSet();

        return
        [
            .. dayRows
                .Where(r =>
                {
                    headersById.TryGetValue(r.ScheduleId, out var header);
                    overrides.TryGetValue(r.ScheduleId, out var ov);

                    // Retired header: out, even when the row names this client.
                    // Header-less row: only for the client it names.
                    if (header == null
                        && (retiredIds.Contains(r.ScheduleId) || r.ClientId != clientId))
                    {
                        return false;
                    }

                    var isActive = ov?.IsActive ?? header?.IsActive ?? true;
                    if (!isActive)
                    {
                        return false;
                    }

                    var mask = ov?.WeekDays;
                    if (!string.IsNullOrEmpty(mask) && mask.Length == 7
                                                    && r.DayOfWeek is >= 1 and <= 7
                                                    && mask[r.DayOfWeek.Value - 1] == '0')
                    {
                        return false;
                    }

                    if (header != null && blockedLanes.Count > 0
                                       && header.IsDefault && !linkedIds.Contains(r.ScheduleId)
                                       && blockedLanes.Contains(ScheduleClientResolver.BlockedLaneKey(
                                           header, r.Region, r.PickupDepotId, r.SpeedId)))
                    {
                        return false;
                    }

                    return true;
                })
                .Select(r => new BookableScheduleRow(
                    r.BulkRunScheduleId,
                    r.ScheduleId,
                    r.Name,
                    r.Region,
                    r.SpeedId,
                    r.DayOfWeek,
                    r.StartTime,
                    r.CutoffHours,
                    r.ClientId,
                    IsClientOwn: linkedIds.Contains(r.ScheduleId) || r.ClientId == clientId))
        ];
    }
}
