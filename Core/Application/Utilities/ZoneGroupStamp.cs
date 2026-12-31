using Microsoft.EntityFrameworkCore;
using RoutedOperations.Core.Application.Services.Schedule;
using RoutedOperations.Core.Domain;

namespace RoutedOperations.Core.Application.Utilities;

/// <summary>
/// Who last changed a zone group (BulkZonePostcodeGroup.ModifiedBy /
/// ModifiedDate, migration 20261230120000). Shared by every writer of a
/// group's members: postcodes and ZIPs (TerritoryService) and polygons
/// (BulkPolygonService).
/// </summary>
public static class ZoneGroupStamp
{
    /// <summary>
    /// Stamps the given groups on their tracked rows, so the caller's next
    /// SaveChanges commits the stamp with the change. No ContactID leaves
    /// both columns as they were. Ids that are null, zero or repeated are
    /// skipped.
    /// </summary>
    public static async Task StampAsync(DespatchContext ctx, int? contactId, params int?[] groupIds)
    {
        var ids = groupIds.Where(i => i is > 0).Select(i => i!.Value).Distinct().ToList();
        if (contactId is not > 0 || ids.Count == 0)
        {
            return;
        }

        var now = ScheduleHeaderStamp.NowUtc();
        foreach (var g in await ctx.BulkZonePostcodeGroups.Where(g => ids.Contains(g.Id)).ToListAsync())
        {
            g.ModifiedDate = now;
            g.ModifiedBy = contactId;
        }
    }
}
