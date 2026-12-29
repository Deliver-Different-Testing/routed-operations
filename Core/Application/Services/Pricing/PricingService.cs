using Microsoft.Data.SqlClient;
using Microsoft.EntityFrameworkCore;
using RoutedOperations.Core.Application.Dtos.Pricing;
using RoutedOperations.Core.Application.Services.Territory;
using RoutedOperations.Core.Domain;
using Serilog;

namespace RoutedOperations.Core.Application.Services.Pricing;

/// <summary>
/// The Pricing tab (spec 3.3, milestone M8): zone rates, dimension bands,
/// surcharges and offered speeds, for one zone group and one client.
///
/// **How a rate is found, and why it is not yet by zone group.** The target
/// model hangs prices off the zone group, and Phase 1A added
/// BulkZoneRate.PostcodeGroupId for it, but the backfill left that column NULL
/// on all 5,323 rows on Urgent. Prices are still identified by
/// (DepotId, Zone, SpeedId, ClientId): Auckland alone holds 1,736 active rows
/// over 10 zones, 30 speeds and 193 clients. So a group-keyed read would
/// return an empty grid on every group today.
///
/// This service therefore matches a row when EITHER its PostcodeGroupId is the
/// group being viewed, OR its PostcodeGroupId is NULL and its DepotId is the
/// group's depot. Writes stamp both columns, so the group column fills in as
/// prices are edited and the depot fallback quietly stops mattering, with no
/// second backfill and no code change when Phase 2 lands. The grid reports
/// which path it used so the screen can say so rather than implying the rates
/// are already group-scoped.
///
/// **Inheritance.** A client cell shows the client's own row when it has one
/// (rendered black by the grid) and the default row otherwise (grey).
/// Dimension bands are listed per client but priced per item: a matching
/// client band is used, else the default bands apply.
/// </summary>
public class PricingService(IDbContextFactory<DynamicDespatchDbContext> contextFactory)
    : BaseService(contextFactory)
{
    // ─── BOOTSTRAP ─────────────────────────────────────────────────────────

    public async Task<PricingBootstrapDto> GetBootstrapAsync()
    {
        var depotNames = await Context.TblBulkRegions.AsNoTracking()
            .ToDictionaryAsync(d => d.BulkRegionId, d => d.Name);

        var groups = (await Context.BulkZonePostcodeGroups.AsNoTracking()
                .Select(g => new { g.Id, g.Name, g.DepotId, g.ClientId })
                .ToListAsync())
            .Select(g => new PricingGroupOptionDto(
                g.Id, g.Name, g.DepotId,
                g.DepotId != null && depotNames.TryGetValue(g.DepotId.Value, out var d) ? d : null,
                g.ClientId))
            .OrderBy(g => g.Name)
            .ToList();

        var speeds = await Context.TucJobTypes.AsNoTracking()
            .Where(t => t.UcjtName != null)
            .OrderBy(t => t.UcjtName)
            .Select(t => new RateSpeedColumnDto(t.UcjtId, t.UcjtName))
            .ToListAsync();

        var sheets = await Context.BulkZoneRateSheets.AsNoTracking()
            .Where(s => s.Active)
            .OrderBy(s => s.Name)
            .Select(s => new RateSheetDto(s.Id, s.PostcodeGroupId, s.Name, s.IsDefault, s.CourierPayHere))
            .ToListAsync();

        var sets = await Context.BulkZonePackageRateSets.AsNoTracking()
            .Where(s => s.Active)
            .OrderBy(s => s.Name)
            .Select(s => new RateSetDto(s.Id, s.Name, s.IsDefault))
            .ToListAsync();

        return new PricingBootstrapDto(groups, speeds, sheets, sets);
    }

    // ─── ZONE RATES ────────────────────────────────────────────────────────

    public async Task<ZoneRateGridDto> GetZoneRatesAsync(int postcodeGroupId, int? clientId = null)
    {
        var group = await Context.BulkZonePostcodeGroups.AsNoTracking()
            .FirstOrDefaultAsync(g => g.Id == postcodeGroupId)
            ?? throw new InvalidOperationException("Postcode group not found.");

        var depotName = group.DepotId == null
            ? null
            : await Context.TblBulkRegions.AsNoTracking()
                .Where(d => d.BulkRegionId == group.DepotId)
                .Select(d => d.Name)
                .FirstOrDefaultAsync();

        var rows = await RatesForGroupAsync(postcodeGroupId, group.DepotId, clientId);

        // Zones come from the group's membership, not from the rates, so a
        // zone nobody has priced yet still gets a row to type into.
        var memberZones = await Context.BulkZonePostcodes.AsNoTracking()
            .Where(p => p.PostcodeGroupId == postcodeGroupId)
            .Select(p => p.Zone)
            .Distinct()
            .ToListAsync();
        var zones = memberZones
            .Concat(rows.Select(r => r.Zone))
            .Distinct()
            .OrderBy(z => z)
            .ToList();

        var speedIds = rows
            .Where(r => r.SpeedId != null)
            .Select(r => r.SpeedId!.Value)
            .Distinct()
            .ToList();
        var speedNames = speedIds.Count == 0
            ? new Dictionary<int, string>()
            : await Context.TucJobTypes.AsNoTracking()
                .Where(t => speedIds.Contains(t.UcjtId))
                .ToDictionaryAsync(t => t.UcjtId, t => t.UcjtName);

        var speeds = speedIds
            .Select(id => new RateSpeedColumnDto(
                id, speedNames.TryGetValue(id, out var n) && !string.IsNullOrWhiteSpace(n) ? n : $"Speed #{id}"))
            .OrderBy(s => s.Name)
            .ToList();

        var cells = new List<RateCellDto>();
        var overridden = 0;
        foreach (var zone in zones)
        {
            foreach (var speed in speeds)
            {
                // K3: once a group has its own row the depot-wide row for the
                // same cell still exists (it serves the other groups), so the
                // group's row is taken first, as the rating function does.
                var atCell = rows.Where(r => r.Zone == zone && r.SpeedId == speed.SpeedId)
                    .OrderByDescending(r => r.PostcodeGroupId != null)
                    .ThenBy(r => r.Id)
                    .ToList();
                var mine = clientId == null
                    ? null
                    : atCell.FirstOrDefault(r => r.ClientId == clientId);
                var fallback = atCell.FirstOrDefault(r => r.ClientId == null);
                var shown = mine ?? fallback;
                if (shown == null)
                {
                    continue;
                }

                var inherited = mine == null;
                if (!inherited && clientId != null)
                {
                    overridden++;
                }

                cells.Add(new RateCellDto(
                    zone, speed.SpeedId, shown.Id, shown.Amount, shown.CourierPercentage,
                    inherited, fallback?.Amount));
            }
        }

        var byDepot = rows.Count > 0 && rows.All(r => r.PostcodeGroupId == null);

        return new ZoneRateGridDto(
            postcodeGroupId,
            group.Name,
            group.DepotId,
            depotName,
            clientId,
            clientId == null ? "Default" : await ClientLabelAsync(clientId.Value),
            zones,
            speeds,
            cells,
            overridden,
            byDepot,
            await AnySpeedPricesAsync(postcodeGroupId, group.DepotId, clientId, zones));
    }

    /// <summary>
    /// UC #1106. The price a speed with no row of its own gets today, per
    /// zone: the active SpeedId NULL rows the grid otherwise leaves out.
    /// Filter and order copy fncT_BulkZoneRate_WithLinehaul
    /// (dbmigrationsv2 20261127171000:193-202, same order in fncBulkZoneRate
    /// and fncT_BulkZoneRate, 20261030154000:196, :326): ClientId DESC (the
    /// client's row before the default), PostcodeGroupId DESC (this group
    /// before none), DepotId DESC (the group's depot before all depots).
    /// Only the no-size row (StockSizeId NULL), because a sized row prices
    /// jobs of that size only. Rows on a rate sheet are left out; no tenant
    /// has any today.
    ///
    /// The SQL prices a row by COALESCE(Amount, rate code amount). The app
    /// login has no SELECT on tucRateCode, so a winning row that only holds a
    /// rate code shows nothing rather than the next row down, which the SQL
    /// would not use. No such any-speed row is active on any prod tenant
    /// (checked 2026-12-24).
    /// </summary>
    private async Task<List<AnySpeedPriceDto>> AnySpeedPricesAsync(
        int postcodeGroupId, int? depotId, int? clientId, List<int> zones)
    {
        var rows = await Context.BulkZoneRates.AsNoTracking()
            .Where(r => r.Active && r.SpeedId == null && r.StockSizeId == null && r.SheetId == null)
            .Where(r => zones.Contains(r.Zone))
            .Where(r => r.ClientId == null || (clientId != null && r.ClientId == clientId))
            .Where(r => r.PostcodeGroupId == null || r.PostcodeGroupId == postcodeGroupId)
            .Where(r => r.DepotId == null || (depotId != null && r.DepotId == depotId))
            .Where(r => r.Amount >= 0 || (r.Amount == null && r.RateCodeId != null))
            .Select(r => new { r.Id, r.Zone, r.ClientId, r.PostcodeGroupId, r.DepotId, r.Amount })
            .ToListAsync();

        return
        [
            .. rows
                .GroupBy(r => r.Zone)
                .Select(g => g
                    .OrderByDescending(r => r.ClientId != null)
                    .ThenByDescending(r => r.PostcodeGroupId != null)
                    .ThenByDescending(r => r.DepotId != null)
                    .ThenBy(r => r.Id)
                    .First())
                .Where(r => r.Amount != null)
                .OrderBy(r => r.Zone)
                .Select(r => new AnySpeedPriceDto(r.Zone, r.Id, r.Amount!.Value, r.ClientId != null))
        ];
    }

    /// <summary>
    /// The active rate rows that belong to this group, by either route. Kept
    /// in one place because the read and the write have to agree on what
    /// "belongs to this group" means.
    /// </summary>
    private async Task<List<RateRow>> RatesForGroupAsync(
        int postcodeGroupId, int? depotId, int? clientId)
    {
        var q = Context.BulkZoneRates.AsNoTracking()
            .Where(r => r.Active)
            .Where(r => r.PostcodeGroupId == postcodeGroupId
                        || (r.PostcodeGroupId == null && depotId != null && r.DepotId == depotId));

        // Default rows are always needed: a client cell with no row of its own
        // shows the default, greyed.
        q = clientId == null
            ? q.Where(r => r.ClientId == null)
            : q.Where(r => r.ClientId == null || r.ClientId == clientId);

        return await q
            .Select(r => new RateRow(
                r.Id, r.Zone, r.SpeedId, r.ClientId, r.Amount,
                r.CourierPercentage, r.PostcodeGroupId))
            .ToListAsync();
    }

    private sealed record RateRow(
        int Id, int Zone, int? SpeedId, int? ClientId,
        decimal? Amount, decimal? CourierPercentage, int? PostcodeGroupId);

    /// <summary>
    /// Set one cell. A null Amount clears the client's override, which means
    /// deactivating the client row so the default shows through again rather
    /// than writing a zero (a real price of nothing).
    /// </summary>
    public async Task<RateCellDto> UpsertZoneRateAsync(ZoneRateUpsertRequest req)
    {
        // UC #1152 (review R1): a depot move re-stamps the group's rate rows
        // under the group lock. A save that read the group's depot outside
        // that lock could insert its row on the old depot after the move had
        // collected the group's rows, stranding it. So the save takes the same
        // lock first and reads the group's depot under it. Same transaction
        // rule as TerritoryService.BeginGroupWriteAsync: none on InMemory, and
        // none of its own when the caller already holds one.
        await using var tx = Context.Database.IsRelational() && Context.Database.CurrentTransaction == null
            ? await Context.Database.BeginTransactionAsync()
            : null;
        if (Context.Database.ProviderName?.Contains("SqlServer", StringComparison.OrdinalIgnoreCase) == true)
        {
            // Review N5: a save that waits out the lock (1222 under a
            // LOCK_TIMEOUT, -2 when the command timeout runs out first) gets a
            // readable 400 from PricingController.Wrap instead of a 500. The
            // transaction rolls back on dispose, so nothing is written.
            try
            {
                await ZoneGroupLocks.LockGroupRowsAsync(Context.Database, req.PostcodeGroupId);
            }
            catch (SqlException ex) when (ex.Number is 1222 or -2)
            {
                throw new InvalidOperationException(
                    "This zone group is being moved or edited by someone else right now. Try again in a moment.", ex);
            }
        }
        var cell = await UpsertZoneRateUnderGroupLockAsync(req);
        if (tx != null)
        {
            await tx.CommitAsync();
        }
        return cell;
    }

    private async Task<RateCellDto> UpsertZoneRateUnderGroupLockAsync(ZoneRateUpsertRequest req)
    {
        if (req.Amount is < 0)
        {
            throw new InvalidOperationException("A rate cannot be negative.");
        }

        if (req.CourierPercentage is < 0 or > 100)
        {
            throw new InvalidOperationException("Courier pay is a percentage between 0 and 100.");
        }

        var group = await Context.BulkZonePostcodeGroups.AsNoTracking()
                        .FirstOrDefaultAsync(g => g.Id == req.PostcodeGroupId)
                    ?? throw new InvalidOperationException("Postcode group not found.");

        if (req.ClientId.HasValue
            && !await Context.TucClients.AsNoTracking().AnyAsync(c => c.UcclId == req.ClientId.Value))
        {
            throw new InvalidOperationException($"Client {req.ClientId} not found.");
        }

        if (!await Context.TucJobTypes.AsNoTracking().AnyAsync(t => t.UcjtId == req.SpeedId))
        {
            throw new InvalidOperationException($"Speed {req.SpeedId} not found.");
        }

        // K3 (UC #1152): only this group's own rows. A depot-wide row (no
        // group) is read by EVERY group on the depot, so editing it from one
        // group's grid repriced the others (repro: group 62's save moved group
        // 27's zone 1 rate from 15.63 to 12.60). A cell with no own row gets
        // a new row; the depot-wide one is left exactly as it was.
        // The active row is kept ahead of a retired one.
        var existing = await Context.BulkZoneRates
            .Where(r => r.Zone == req.Zone && r.SpeedId == req.SpeedId
                        && r.ClientId == req.ClientId
                        && r.PostcodeGroupId == req.PostcodeGroupId)
            .OrderByDescending(r => r.Active)
            .ThenBy(r => r.Id)
            .ToListAsync();

        var clearing = !req.Amount.HasValue;

        // With no active row of this group's own, the price the cell shows (if
        // any) is depot-wide; this also covers a retired own row. Applies to
        // the default view too (review round 3, P1), which had the same
        // silent no-op.
        if (clearing && !existing.Any(r => r.Active))
            await RefuseClearingDepotWidePriceAsync(req, group.DepotId);

        if (existing.Count == 0)
        {
            if (clearing)
            {
                // Nothing of this group's to clear. Say what the cell shows,
                // which may be a depot-wide row this save must not touch.
                var shown = await DefaultCellAsync(req.PostcodeGroupId, group.DepotId, req.Zone, req.SpeedId);
                return new RateCellDto(
                    req.Zone, req.SpeedId, shown?.Id, shown?.Amount, shown?.CourierPercentage, true, shown?.Amount);
            }

            var row = new Domain.Despatch.BulkZoneRate
            {
                Zone = req.Zone,
                SpeedId = req.SpeedId,
                ClientId = req.ClientId,
                // Both stamped: the group column is the target model and the
                // depot keeps the legacy rating function resolving.
                PostcodeGroupId = req.PostcodeGroupId,
                DepotId = group.DepotId,
                Amount = req.Amount,
                CourierPercentage = req.CourierPercentage,
                Active = true,
                Created = DateTime.UtcNow
            };
            Context.BulkZoneRates.Add(row);
            await Context.SaveChangesAsync();
            Log.Information(
                "BulkZoneRate added: group {Group} zone {Zone} speed {Speed} client {Client}",
                req.PostcodeGroupId, req.Zone, req.SpeedId, req.ClientId);
            return new RateCellDto(
                req.Zone, req.SpeedId, row.Id, row.Amount, row.CourierPercentage, false, null);
        }

        var keep = existing[0];
        foreach (var dup in existing.Skip(1)) dup.Active = false;

        if (clearing && req.ClientId != null)
        {
            // Clearing an override: retire the client row, do not zero it.
            keep.Active = false;
            await Context.SaveChangesAsync();
            var fallback = await DefaultCellAsync(req.PostcodeGroupId, group.DepotId, req.Zone, req.SpeedId);
            return new RateCellDto(
                req.Zone, req.SpeedId, fallback?.Id, fallback?.Amount,
                fallback?.CourierPercentage, true, fallback?.Amount);
        }

        keep.Amount = req.Amount;
        keep.CourierPercentage = req.CourierPercentage;
        keep.Active = !clearing;
        // K3: every save puts the row back on the group's depot, so a row left
        // behind by an old depot change heals the next time it is priced.
        // A group with no depot leaves the row's depot alone,
        // because a NULL DepotId would make the price apply on every depot.
        if (group.DepotId != null)
        {
            keep.DepotId = group.DepotId;
        }
        await Context.SaveChangesAsync();

        return new RateCellDto(
            req.Zone, req.SpeedId, clearing ? null : keep.Id,
            clearing ? null : keep.Amount, clearing ? null : keep.CourierPercentage,
            false, null);
    }

    /// <summary>
    /// Review N1 (UC #1152). TODO(D-N1): Steve to choose. A client price the
    /// grid shows (or, review round 3 P1, a default price) can be a
    /// depot-wide row (no group), which every zone group
    /// on the depot reads. K3 matches a save by group only, so clearing it
    /// used to write nothing yet answer "cleared". Built default: refuse, and
    /// say what the price is and how to change it for this group, because
    /// clearing it would change the price of every other group on the depot.
    /// Alternative (not built): retire the depot-wide row here, as
    /// ResetClientOverridesAsync does; that would be a one-line change in this
    /// method (set Active = false and save instead of throwing).
    /// If Steve picks "retire", apply it to client rows only
    /// (req.ClientId != null) and keep the refusal for default prices:
    /// retiring a depot-wide default would drop the default for every group
    /// on the depot, the develop bug K3 removed (review round 4 Q1).
    /// </summary>
    private async Task RefuseClearingDepotWidePriceAsync(ZoneRateUpsertRequest req, int? depotId)
    {
        if (depotId == null)
        {
            return;
        }
        var shared = await Context.BulkZoneRates.AsNoTracking()
            .AnyAsync(r => r.Active && r.PostcodeGroupId == null && r.DepotId == depotId
                           && r.ClientId == req.ClientId && r.Zone == req.Zone && r.SpeedId == req.SpeedId);
        if (!shared)
        {
            return;
        }

        var depotName = await Context.TblBulkRegions.AsNoTracking()
            .Where(d => d.BulkRegionId == depotId)
            .Select(d => d.Name)
            .FirstOrDefaultAsync() ?? $"#{depotId}";
        throw new InvalidOperationException(
            (req.ClientId is int clientId
                ? $"This is {await ClientLabelAsync(clientId)}'s depot-wide price"
                : "This is the depot-wide default price")
            + ", used by every zone group on the "
            + $"{depotName} depot, so it cannot be cleared from one group. "
            + "To change it for this group only, type the price this group should charge.");
    }

    /// <summary>The default (no client) row a cell shows: the group's own row
    /// first, then the depot-wide row, the same order the rating function
    /// reads them (PostcodeGroupId DESC).</summary>
    private Task<RateRow> DefaultCellAsync(int postcodeGroupId, int? depotId, int zone, int speedId) =>
        Context.BulkZoneRates.AsNoTracking()
            .Where(r => r.Active && r.ClientId == null && r.Zone == zone && r.SpeedId == speedId
                        && (r.PostcodeGroupId == postcodeGroupId
                            || (r.PostcodeGroupId == null && depotId != null && r.DepotId == depotId)))
            .OrderByDescending(r => r.PostcodeGroupId != null)
            .ThenBy(r => r.Id)
            .Select(r => new RateRow(
                r.Id, r.Zone, r.SpeedId, r.ClientId, r.Amount, r.CourierPercentage, r.PostcodeGroupId))
            .FirstOrDefaultAsync();

    /// <summary>Drop every override this client has in one group, which is the
    /// "Reset all to default" control.</summary>
    public async Task<int> ResetClientOverridesAsync(int postcodeGroupId, int clientId)
    {
        var group = await Context.BulkZonePostcodeGroups.AsNoTracking()
            .FirstOrDefaultAsync(g => g.Id == postcodeGroupId)
            ?? throw new InvalidOperationException("Postcode group not found.");

        var rows = await Context.BulkZoneRates
            .Where(r => r.Active && r.ClientId == clientId
                        && (r.PostcodeGroupId == postcodeGroupId
                            || (r.PostcodeGroupId == null && group.DepotId != null
                                && r.DepotId == group.DepotId)))
            .ToListAsync();
        foreach (var r in rows) r.Active = false;
        if (rows.Count > 0)
        {
            await Context.SaveChangesAsync();
        }

        return rows.Count;
    }

    // ─── DIMENSIONS ────────────────────────────────────────────────────────

    /// <summary>
    /// Dimension bands. A client with any rows of its own is shown those;
    /// otherwise the default bands, which UsingOwnRows reports. Pricing works
    /// per item: a client band that matches is used, and when none matches
    /// the default bands apply (fncT_BulkZoneRate_WithLinehaul,
    /// dbmigrationsv2 20261127171000:127-149).
    /// </summary>
    public async Task<PackageRatesDto> GetPackageRatesAsync(int? clientId = null)
    {
        var own = clientId == null
            ? []
            : await Context.BulkZonePackageRates.AsNoTracking()
                .Where(r => r.ClientId == clientId)
                .ToListAsync();

        var usingOwn = own.Count > 0;
        var rows = usingOwn
            ? own
            : await Context.BulkZonePackageRates.AsNoTracking()
                .Where(r => r.ClientId == null)
                .ToListAsync();

        var setIds = rows.Where(r => r.SetId != null).Select(r => r.SetId!.Value).Distinct().ToList();
        var setNames = setIds.Count == 0
            ? new Dictionary<int, string>()
            : await Context.BulkZonePackageRateSets.AsNoTracking()
                .Where(s => setIds.Contains(s.Id))
                .ToDictionaryAsync(s => s.Id, s => s.Name);

        return new PackageRatesDto(
            clientId,
            clientId == null ? "Default" : await ClientLabelAsync(clientId.Value),
            usingOwn,
            [
                .. rows
                    .Select(r => new PackageRateDto(
                        r.Id, r.SetId,
                        r.SetId != null && setNames.TryGetValue(r.SetId.Value, out var n) ? n : null,
                        r.ClientId, r.Name, r.FromCubic, r.ToCubic, r.FromWeight, r.ToWeight, r.CubicRate))
                    .OrderBy(r => r.FromWeight ?? 0).ThenBy(r => r.FromCubic ?? 0)
            ]);
    }

    /// <summary>
    /// Add or edit one band (UC #1080). The checks keep every pricing reader
    /// agreeing on the band: fncBulkZoneRate and fncT_BulkZoneRate match on
    /// cubic only, take TOP 1 with no ORDER BY and skip CubicRate 0, while the
    /// other readers match cubic or weight and take MAX. So a band needs a
    /// complete cubic range, a rate above 0, and no cubic overlap with another
    /// band of the same client (half-open [From, To), so touching is fine).
    /// Values must fit the columns (CubicRate numeric(5,4), cubic
    /// decimal(8,2), weight decimal(6,2), Name nvarchar(30)) so nothing is
    /// rounded on save. Every stored band on the four prod tenants passes
    /// these checks (2026-12-24).
    ///
    /// An edit keeps the row's ClientId and SetId and is refused when the
    /// request's ClientId is not the row's: saving a default band from a
    /// client's view used to move it onto that client.
    /// </summary>
    public async Task<PackageRateDto> UpsertPackageRateAsync(PackageRateUpsertRequest req)
    {
        var name = string.IsNullOrWhiteSpace(req.Name) ? null : req.Name.Trim();
        ValidateBand(req, name);

        var row = req.Id.HasValue
            ? await Context.BulkZonePackageRates.FirstOrDefaultAsync(r => r.Id == req.Id.Value)
              ?? throw new InvalidOperationException($"Dimension band {req.Id} not found.")
            : new Domain.Despatch.BulkZonePackageRate
            {
                Created = DateTime.UtcNow,
                ClientId = req.ClientId,
                SetId = req.SetId,
            };

        if (req.Id.HasValue && row.ClientId != req.ClientId)
        {
            throw new InvalidOperationException(row.ClientId == null
                ? "This is a default band, so it cannot be changed from a client's view. Add a band for this client instead."
                : "This band belongs to another client, so it cannot be changed from this view.");
        }

        var (ownerId, rowId) = (row.ClientId, row.Id);
        var (fromCubic, toCubic) = (req.FromCubic!.Value, req.ToCubic!.Value);
        var overlap = await Context.BulkZonePackageRates.AsNoTracking()
            .Where(r => r.ClientId == ownerId && r.Id != rowId
                        && r.FromCubic != null && r.ToCubic != null
                        && r.FromCubic < toCubic && fromCubic < r.ToCubic)
            .OrderBy(r => r.FromCubic)
            .FirstOrDefaultAsync();
        if (overlap != null)
        {
            throw new InvalidOperationException(
                $"This band overlaps the band from {overlap.FromCubic:0.##} to {overlap.ToCubic:0.##} cubic. "
                + "Bands can touch but not overlap.");
        }

        row.Name = name;
        row.FromCubic = req.FromCubic;
        row.ToCubic = req.ToCubic;
        row.FromWeight = req.FromWeight;
        row.ToWeight = req.ToWeight;
        row.CubicRate = req.CubicRate;

        if (!req.Id.HasValue)
        {
            Context.BulkZonePackageRates.Add(row);
        }

        await Context.SaveChangesAsync();

        return new PackageRateDto(
            row.Id, row.SetId, null, row.ClientId, row.Name,
            row.FromCubic, row.ToCubic, row.FromWeight, row.ToWeight, row.CubicRate);
    }

    private static void ValidateBand(PackageRateUpsertRequest req, string name)
    {
        if (name is { Length: > 30 })
        {
            throw new InvalidOperationException("A band name can be at most 30 characters.");
        }

        if (req.FromCubic == null || req.ToCubic == null)
        {
            throw new InvalidOperationException("A band needs a cubic from and a cubic to.");
        }

        CheckFits(req.FromCubic.Value, 6, 2, "Cubic from");
        CheckFits(req.ToCubic.Value, 6, 2, "Cubic to");
        if (req.FromCubic >= req.ToCubic)
        {
            throw new InvalidOperationException("The cubic band has to start below where it ends.");
        }

        if ((req.FromWeight == null) != (req.ToWeight == null))
        {
            throw new InvalidOperationException("Give both weight from and weight to, or leave both empty.");
        }

        if (req is { FromWeight: not null, ToWeight: not null })
        {
            CheckFits(req.FromWeight.Value, 4, 2, "Weight from");
            CheckFits(req.ToWeight.Value, 4, 2, "Weight to");
            if (req.FromWeight >= req.ToWeight)
            {
                throw new InvalidOperationException("The weight band has to start below where it ends.");
            }
        }

        if (req.CubicRate <= 0)
        {
            throw new InvalidOperationException("The cubic rate has to be above 0.");
        }

        CheckFits(req.CubicRate, 1, 4, "Cubic rate");
    }

    /// <summary>A value fits a decimal(p, s) column with p = whole + places,
    /// and is never below 0 (no stored band is).</summary>
    private static void CheckFits(decimal value, int wholeDigits, int places, string label)
    {
        if (value < 0)
        {
            throw new InvalidOperationException($"{label} cannot be negative.");
        }

        if (decimal.Round(value, places) != value)
        {
            throw new InvalidOperationException($"{label} can have at most {places} decimal places.");
        }

        var limit = (decimal)Math.Pow(10, wholeDigits);
        if (value >= limit)
        {
            throw new InvalidOperationException($"{label} has to be below {limit:0}.");
        }
    }

    public async Task DeletePackageRateAsync(int id)
    {
        var row = await Context.BulkZonePackageRates.FirstOrDefaultAsync(r => r.Id == id)
            ?? throw new InvalidOperationException($"Dimension band {id} not found.");
        Context.BulkZonePackageRates.Remove(row);
        await Context.SaveChangesAsync();
    }

    // ─── SURCHARGES ────────────────────────────────────────────────────────

    public async Task<List<SurchargeDto>> GetSurchargesAsync(int? clientId = null)
    {
        var rows = await Context.BulkZonePostcodeSurcharges.AsNoTracking()
            .Where(s => s.ClientId == clientId)
            .Select(s => new { s.Id, s.PostCode, s.ClientId, s.Surcharge })
            .ToListAsync();

        return
        [
            .. rows
                .Select(s => new SurchargeDto(s.Id, s.PostCode.ToString("D4"), s.PostCode, s.ClientId, s.Surcharge))
                .OrderBy(s => s.Value)
        ];
    }

    public async Task<SurchargeDto> UpsertSurchargeAsync(SurchargeUpsertRequest req)
    {
        // PostCode is an int, so 0110 is stored as 110. Parse the same way the
        // paste box does rather than inventing a second rule.
        var text = (req.Postcode ?? "").Trim();
        if (text.Length is 0 or > 4 || !text.All(char.IsDigit) || !int.TryParse(text, out var code) || code <= 0)
        {
            throw new InvalidOperationException(
                $"\"{req.Postcode}\" is not a postcode. Use up to four digits.");
        }

        if (req.Surcharge is < 0)
        {
            throw new InvalidOperationException("A surcharge cannot be negative.");
        }

        var row = req.Id.HasValue
            ? await Context.BulkZonePostcodeSurcharges.FirstOrDefaultAsync(s => s.Id == req.Id.Value)
              ?? throw new InvalidOperationException($"Surcharge {req.Id} not found.")
            : await Context.BulkZonePostcodeSurcharges
                  .FirstOrDefaultAsync(s => s.PostCode == code && s.ClientId == req.ClientId)
              ?? new Domain.Despatch.BulkZonePostcodeSurcharge();

        var isNew = row.Id == 0;
        row.PostCode = code;
        row.ClientId = req.ClientId;
        row.Surcharge = req.Surcharge;
        if (isNew)
        {
            Context.BulkZonePostcodeSurcharges.Add(row);
        }

        await Context.SaveChangesAsync();

        return new SurchargeDto(row.Id, code.ToString("D4"), code, row.ClientId, row.Surcharge);
    }

    public async Task DeleteSurchargeAsync(int id)
    {
        var row = await Context.BulkZonePostcodeSurcharges.FirstOrDefaultAsync(s => s.Id == id)
            ?? throw new InvalidOperationException($"Surcharge {id} not found.");
        Context.BulkZonePostcodeSurcharges.Remove(row);
        await Context.SaveChangesAsync();
    }

    // ─── SPEEDS ────────────────────────────────────────────────────────────

    /// <summary>
    /// Which speeds are offered on scheduled jobs (BulkImportSpeed). A client
    /// row and a global row are different things and both are reported: a
    /// client with its own rows is offered exactly those, so the global column
    /// is context rather than a second answer.
    /// </summary>
    public async Task<List<OfferedSpeedDto>> GetOfferedSpeedsAsync(int? clientId = null)
    {
        var speeds = await Context.TucJobTypes.AsNoTracking()
            .Where(t => t.UcjtName != null)
            .Select(t => new { t.UcjtId, t.UcjtName, t.ZoneRated })
            .ToListAsync();

        var offered = await Context.BulkImportSpeeds.AsNoTracking()
            .Where(s => s.ClientId == null || s.ClientId == clientId)
            .Select(s => new { s.Id, s.SpeedId, s.ClientId })
            .ToListAsync();

        var globally = offered.Where(s => s.ClientId == null).Select(s => s.SpeedId).ToHashSet();
        var mine = offered.Where(s => s.ClientId != null)
            .ToDictionary(s => s.SpeedId, s => s.Id);

        return
        [
            .. speeds
                .Select(t => new OfferedSpeedDto(
                    t.UcjtId, t.UcjtName,
                    globally.Contains(t.UcjtId),
                    clientId == null ? globally.Contains(t.UcjtId) : mine.ContainsKey(t.UcjtId),
                    mine.TryGetValue(t.UcjtId, out var id) ? id : null,
                    t.ZoneRated == true))
                .OrderBy(s => s.Name)
        ];
    }

    public async Task<OfferedSpeedDto> SetSpeedOfferedAsync(int speedId, bool offered, int? clientId = null)
    {
        if (!await Context.TucJobTypes.AsNoTracking().AnyAsync(t => t.UcjtId == speedId))
        {
            throw new InvalidOperationException($"Speed {speedId} not found.");
        }

        var rows = await Context.BulkImportSpeeds
            .Where(s => s.SpeedId == speedId && s.ClientId == clientId)
            .ToListAsync();

        if (offered && rows.Count == 0)
        {
            Context.BulkImportSpeeds.Add(new Domain.Despatch.BulkImportSpeed
            {
                SpeedId = speedId,
                ClientId = clientId,
                Created = DateTime.UtcNow
            });
            await Context.SaveChangesAsync();
        }
        else if (!offered && rows.Count > 0)
        {
            Context.BulkImportSpeeds.RemoveRange(rows);
            await Context.SaveChangesAsync();
        }

        return (await GetOfferedSpeedsAsync(clientId)).First(s => s.SpeedId == speedId);
    }

    // ─── HELPERS ───────────────────────────────────────────────────────────

    private async Task<string> ClientLabelAsync(int clientId)
    {
        var c = await Context.TucClients.AsNoTracking()
            .Where(x => x.UcclId == clientId)
            .Select(x => new { x.UcclCode, x.UcclName })
            .FirstOrDefaultAsync();
        if (c == null)
        {
            throw new InvalidOperationException($"Client {clientId} not found.");
        }

        return string.IsNullOrWhiteSpace(c.UcclCode) ? c.UcclName : c.UcclCode;
    }
}
