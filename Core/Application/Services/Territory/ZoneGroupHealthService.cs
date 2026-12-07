using Microsoft.EntityFrameworkCore;
using RoutedOperations.Core.Application.Dtos.Territory;
using RoutedOperations.Core.Domain;

namespace RoutedOperations.Core.Application.Services.Territory;

/// <summary>
/// Read-only checks for "zone group rows on the wrong depot" (UC #1152,
/// #1153, milestone M4).
///
/// The availability function (UTL_fncJob_GetClientAvailableBulkRunScheduleAt)
/// offers a delivery schedule for a postcode only through a BulkZonePostcode
/// row whose DepotId equals the schedule's Region. The leg check uses exactly
/// that test, so its "X of Y" is the number the booking screen can reach.
/// </summary>
public class ZoneGroupHealthService(IDbContextFactory<DynamicDespatchDbContext> contextFactory)
    : BaseService(contextFactory)
{
    /// <summary>
    /// TODO(D1): whether a rate row that carries the group is read on ANY
    /// depot. False = the rating function as it is today (fncT_BulkZoneRate_
    /// WithLinehaul: DepotId = @SiteID OR DepotId IS NULL). Kerran's R1 would
    /// add "OR PostcodeGroupId = @PostcodeGroupId" to that predicate; set this
    /// to true in the same release as R1, or the leg check will warn about
    /// zones that do price.
    /// </summary>
    public const bool GroupRatesMatchAnyDepot = false;

    /// <summary>K4: can this delivery leg (region + speed + group) be booked?</summary>
    public async Task<LegCheckDto> GetLegCheckAsync(int postcodeGroupId, int depotId, int? speedId)
    {
        if (depotId <= 0)
            throw new InvalidOperationException("Pick the leg's region before checking it.");
        var rows = await Context.BulkZonePostcodes.AsNoTracking()
            .Where(p => p.PostcodeGroupId == postcodeGroupId)
            .Select(p => new { p.PostCode, p.Zone, p.DepotId })
            .ToListAsync();
        var total = rows.Select(r => r.PostCode).Distinct().Count();
        // Not applicable: an empty group (or a US tenant, whose schedules never
        // read BulkZonePostcode) has nothing to say on this leg.
        if (total == 0)
        {
            return new LegCheckDto(false, 0, 0, []);
        }

        var bookable = rows.Where(r => r.DepotId == depotId).Select(r => r.PostCode).Distinct().Count();
        var zones = rows.Select(r => r.Zone).Distinct().OrderBy(z => z).ToList();
        var priced = await PricedZonesAsync(postcodeGroupId, depotId, speedId, zones);

        return new LegCheckDto(true, total, bookable, [.. zones.Where(z => !priced.Contains(z))]);
    }

    /// <summary>
    /// The zones that have a default (no client) price for this leg, using the
    /// rating function's own match. Client rows do not count, so a
    /// zone priced only for some clients still warns; the warning says the
    /// zone has no rate, which is true for every client without its own.
    /// The rest mirrors fncT_BulkZoneRate_WithLinehaul for a booking with no
    /// client sheet: the row's sheet is NULL or the group's active default
    /// sheet, and its amount is not negative. A rate-code row (no Amount)
    /// counts as priced without reading the code's amount. StockSizeId is not
    /// filtered: the function matches a row of the booking's package size or
    /// a no-size row, and a leg has no package size, so either choice misstates
    /// one case (filtering would warn about a zone priced only for some sizes;
    /// not filtering stays quiet for a booking with no size there). No local
    /// data depends on it: local NZ (2026-12-06) has 0 default cells priced
    /// only by per-size rows; the Auckland zones 1-5 have catch-all rows 1-5.
    /// </summary>
    private async Task<HashSet<int>> PricedZonesAsync(int postcodeGroupId, int depotId, int? speedId, List<int> zones)
    {
        var anyDepot = GroupRatesMatchAnyDepot;
        var defaultSheetId = await Context.BulkZoneRateSheets.AsNoTracking()
            .Where(s => s.PostcodeGroupId == postcodeGroupId && s.IsDefault && s.Active)
            .Select(s => (int?)s.Id)
            .FirstOrDefaultAsync();
        var found = await Context.BulkZoneRates.AsNoTracking()
            .Where(r => r.Active && r.ClientId == null && zones.Contains(r.Zone)
                        && (r.Amount >= 0 || (r.Amount == null && r.RateCodeId != null))
                        && (r.SheetId == null || r.SheetId == defaultSheetId)
                        && (r.SpeedId == null || r.SpeedId == speedId)
                        && (r.PostcodeGroupId == null || r.PostcodeGroupId == postcodeGroupId)
                        && (r.DepotId == null || r.DepotId == depotId
                            || (anyDepot && r.PostcodeGroupId == postcodeGroupId)))
            .Select(r => r.Zone)
            .Distinct()
            .ToListAsync();
        return [.. found];
    }

    /// <summary>
    /// K5: every group with a row on a depot other than its own (appendix
    /// checks A-D of the card), one line per group. Read only.
    /// </summary>
    public async Task<List<ZoneGroupHealthDto>> GetHealthAsync()
    {
        var groups = await Context.BulkZonePostcodeGroups.AsNoTracking()
            .Select(g => new { g.Id, g.Name, g.DepotId, DepotName = g.Depot != null ? g.Depot.Name : null })
            .ToDictionaryAsync(g => g.Id);

        // A: postcode rows on a depot other than the group's.
        var postcodesOff = await Context.BulkZonePostcodes.AsNoTracking()
            .Where(p => p.PostcodeGroupId != null)
            .Join(Context.BulkZonePostcodeGroups, p => p.PostcodeGroupId, g => g.Id, (p, g) => new { p.PostcodeGroupId, p.DepotId, GroupDepot = g.DepotId })
            .Where(x => (x.DepotId ?? 0) != (x.GroupDepot ?? 0))
            .GroupBy(x => x.PostcodeGroupId!.Value)
            .Select(g => new { g.Key, Count = g.Count() })
            .ToDictionaryAsync(x => x.Key, x => x.Count);

        // B: active rate rows on a depot other than the group's.
        var ratesOff = await Context.BulkZoneRates.AsNoTracking()
            .Where(r => r.Active && r.PostcodeGroupId != null)
            .Join(Context.BulkZonePostcodeGroups, r => r.PostcodeGroupId, g => g.Id, (r, g) => new { r.PostcodeGroupId, r.DepotId, GroupDepot = g.DepotId })
            .Where(x => (x.DepotId ?? 0) != (x.GroupDepot ?? 0))
            .GroupBy(x => x.PostcodeGroupId!.Value)
            .Select(g => new { g.Key, Count = g.Count() })
            .ToDictionaryAsync(x => x.Key, x => x.Count);

        // C: delivery schedules whose Region is not the group's depot. Through
        // the view, plus detail rows the view hides when every day is masked.
        var viaView = await Context.TblBulkRunSchedules.AsNoTracking()
            .Where(s => s.PostcodeGroupId != null)
            .Select(s => new { GroupId = s.PostcodeGroupId!.Value, s.ScheduleId, s.Region })
            .Distinct()
            .ToListAsync();
        var viaDetail = await Context.BulkRunScheduleDetails.AsNoTracking()
            .Where(x => x.PostcodeGroupId != null)
            .Select(x => new { GroupId = x.PostcodeGroupId!.Value, x.ScheduleId, x.Region })
            .ToListAsync();
        var schedulesOff = viaView.Concat(viaDetail)
            .Where(s => groups.TryGetValue(s.GroupId, out var g) && (s.Region ?? 0) != (g.DepotId ?? 0))
            .GroupBy(s => s.GroupId)
            .ToDictionary(g => g.Key, g => g.Select(s => s.ScheduleId).Distinct().Count());

        // D: postcodes listed more than once in one group.
        var duplicates = await Context.BulkZonePostcodes.AsNoTracking()
            .Where(p => p.PostcodeGroupId != null)
            .GroupBy(p => new { p.PostcodeGroupId, p.PostCode })
            .Where(g => g.Count() > 1)
            .Select(g => g.Key.PostcodeGroupId!.Value)
            .ToListAsync();
        var duplicateCounts = duplicates.GroupBy(id => id).ToDictionary(g => g.Key, g => g.Count());

        var ids = postcodesOff.Keys.Concat(ratesOff.Keys).Concat(schedulesOff.Keys).Concat(duplicateCounts.Keys)
            .Distinct()
            .Where(groups.ContainsKey);
        return [.. ids
            .Select(id => new ZoneGroupHealthDto(
                id, groups[id].Name, groups[id].DepotId, groups[id].DepotName,
                postcodesOff.GetValueOrDefault(id),
                ratesOff.GetValueOrDefault(id),
                schedulesOff.GetValueOrDefault(id),
                duplicateCounts.GetValueOrDefault(id)))
            .OrderBy(h => h.Name)];
    }
}
