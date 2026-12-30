using Microsoft.EntityFrameworkCore;
using RoutedOperations.Core.Application.Dtos.Linehaul;
using RoutedOperations.Core.Application.Services.Pricing;
using RoutedOperations.Core.Application.Services.Schedule;
using RoutedOperations.Core.Domain;
using RoutedOperations.Core.Domain.Despatch;
using Serilog;

namespace RoutedOperations.Core.Application.Services.Linehaul;

/// <summary>
/// Prices for linehaul runs (spec 12.2, milestone M9).
///
/// Linehaul is its own tab rather than a sub-view of Pricing because it has
/// nothing to do with a zone group: a run is a depot-to-depot leg and its
/// price hangs off the run, not off a territory. Marcus made that point on
/// 15 Oct and the zone-group banner does not appear here.
///
/// The one place this departs from the 15 Oct mock is the grid shape. The mock
/// drew runs down the side and speeds across the top, with a single price per
/// cell. The shipped table carries ScheduleId as well, and every one of the
/// 1,401 seeded rows on Urgent uses it, because the measurement found the
/// schedule explains 1,985 of 2,005 contested triples. Run 1 alone carries 223
/// schedule prices spanning $0 to $41.20, so a run-by-speed cell would have to
/// pick one of them and silently hide the rest. The tab therefore keeps the
/// mock's run rows, depot filters and speed columns for the run-level prices,
/// and lists the per-schedule prices underneath when a run is expanded.
/// </summary>
public class LinehaulRateService(IDbContextFactory<DynamicDespatchDbContext> contextFactory)
    : BaseService(contextFactory)
{
    // Spec A3. The SpeedId NULL row is charged for every speed that has no
    // row of its own, so "Any speed" overstated it once a speed is priced.
    private const string AnySpeedLabel = "Default price";

    /// <summary>Depot pairs that actually carry a run, plus the speeds that
    /// can become a column.</summary>
    public async Task<LinehaulBootstrapDto> GetBootstrapAsync()
    {
        var runs = await Context.TblbulkLinehaulRuns.AsNoTracking()
            .Select(r => new { r.FromDepotId, r.ToDepotId })
            .ToListAsync();

        var depotNames = await Context.TblBulkRegions.AsNoTracking()
            .ToDictionaryAsync(d => d.BulkRegionId, d => d.Name);

        var speeds = await Context.TucJobTypes.AsNoTracking()
            .Where(t => t.UcjtName != null)
            .OrderBy(t => t.UcjtName)
            .Select(t => new LinehaulSpeedOptionDto(t.UcjtId, t.UcjtName))
            .ToListAsync();

        return new LinehaulBootstrapDto(
            Options(runs.Select(r => r.FromDepotId)),
            Options(runs.Select(r => r.ToDepotId)),
            speeds);

        List<LinehaulDepotOptionDto> Options(IEnumerable<int> ids) =>
        [
            .. ids
                .Distinct()
                .Select(id => new LinehaulDepotOptionDto(
                    id, depotNames.TryGetValue(id, out var n) ? n : $"#{id}"))
                .OrderBy(d => d.Name)
        ];
    }

    /// <summary>
    /// Runs, filtered by either depot, with their run-level prices for the
    /// client being viewed. clientId null means the default sheet.
    /// </summary>
    public async Task<List<LinehaulRunRateDto>> GetRunsAsync(
        int? fromDepotId = null, int? toDepotId = null, int? clientId = null)
    {
        var runQuery = Context.TblbulkLinehaulRuns.AsNoTracking().AsQueryable();
        if (fromDepotId.HasValue)
        {
            runQuery = runQuery.Where(r => r.FromDepotId == fromDepotId.Value);
        }

        if (toDepotId.HasValue)
        {
            runQuery = runQuery.Where(r => r.ToDepotId == toDepotId.Value);
        }

        var runs = await runQuery
            .Select(r => new
            {
                r.Id, r.RunName, r.FromDepotId, r.ToDepotId, r.StartTime, r.DespatchTime
            })
            .ToListAsync();
        if (runs.Count == 0)
        {
            return [];
        }

        var runIds = runs.Select(r => r.Id).ToList();

        var depotNames = await Context.TblBulkRegions.AsNoTracking()
            .ToDictionaryAsync(d => d.BulkRegionId, d => d.Name);

        // Every active rate on these runs for this client, in one read. Client
        // rows and default rows are both needed: a client that has no row of
        // its own inherits the default, and the grid shows which it is.
        var rates = await Context.BulkLinehaulRates.AsNoTracking()
            .Where(x => x.Active && runIds.Contains(x.LinehaulRunId)
                        && (x.ClientId == null || x.ClientId == clientId))
            .Select(x => new
            {
                x.Id, x.LinehaulRunId, x.ScheduleId, x.SpeedId, x.ClientId,
                x.Amount, x.AmountPercentage
            })
            .ToListAsync();

        var speedNames = await Context.TucJobTypes.AsNoTracking()
            .ToDictionaryAsync(t => t.UcjtId, t => t.UcjtName);

        var byRun = rates.GroupBy(x => x.LinehaulRunId)
            .ToDictionary(g => g.Key, g => g.ToList());

        // Day rows behind an active leg on each run: their schedules and the
        // speeds they book at.
        var legRows = await (
                from l in Context.TblBulkScheduleLinehauls.AsNoTracking()
                join s in Context.TblBulkRunSchedules.AsNoTracking()
                    on l.BulkRunScheduleId equals (int?)s.BulkRunScheduleId
                where l.Active == true && l.LinehaulRunId != null
                      && runIds.Contains(l.LinehaulRunId.Value)
                select new
                {
                    RunId = l.LinehaulRunId.Value, s.ScheduleId, s.SpeedId, s.BulkRunScheduleId,
                    s.Region, s.PostcodeGroupId, s.PickupDepotId, s.PickupPostcodeGroupId
                })
            .Distinct()
            .ToListAsync();

        // Speeds each run's schedules book at. A rate row is matched on the
        // job's speed, which is the schedule day row's SpeedId, never the
        // leg's own SpeedId (fncT_BulkZoneRate_WithLinehaul @SpeedId,
        // LinehaulLegPricing.FindRunRate called with job.Speed).
        var runSpeeds = legRows
            .Where(x => x.SpeedId != null)
            .Select(x => new { x.RunId, SpeedId = x.SpeedId!.Value })
            .Distinct()
            .GroupBy(x => x.RunId)
            .ToDictionary(
                g => g.Key,
                g => g.Select(x => new LinehaulSpeedOptionDto(
                        x.SpeedId, speedNames.TryGetValue(x.SpeedId, out var n) ? n : $"#{x.SpeedId}"))
                    .OrderBy(x => x.Name)
                    .ToList());

        // Used by (Nisa, 11 Dec 2026): the schedules the opened run lists with
        // no client picked (GetRunSchedulesAsync), i.e. those with an active
        // leg on the run plus those holding an all-client price on it, then
        // cut to the live ones below. Independent of the client viewed.
        var schedulesOnRun = legRows
            .Select(x => new { x.RunId, x.ScheduleId })
            .Concat(rates
                .Where(x => x.ScheduleId != null && x.ClientId == null)
                .Select(x => new { RunId = x.LinehaulRunId, ScheduleId = x.ScheduleId!.Value }))
            .Distinct()
            .GroupBy(x => x.RunId)
            .ToDictionary(g => g.Key, g => g.Select(x => x.ScheduleId).ToList());
        var onRunIds = schedulesOnRun.Values.SelectMany(x => x).Distinct().ToList();
        // Live schedules only (Kevin, 11 Dec 2026): a retired or switched-off
        // schedule does not use the run, though the drill-down still lists a
        // switched-off one with its tag. Live is the same test the bookable list applies
        // (Candidate below): RetiredUtc IS NULL AND IsActive. A schedule with
        // no header row is not known to be either, so it stays, as a custom.
        var headerFlags = await Context.BulkRunScheduleHeaders.AsNoTracking()
            .Where(h => onRunIds.Contains(h.ScheduleId))
            .Select(h => new
            {
                h.ScheduleId, h.IsDefault, Retired = h.RetiredUtc != null,
                Live = h.RetiredUtc == null && h.IsActive
            })
            .ToListAsync();
        var defaultIds = headerFlags.Where(h => h.IsDefault).Select(h => h.ScheduleId).ToHashSet();
        var retiredIds = headerFlags.Where(h => h.Retired).Select(h => h.ScheduleId).ToHashSet();
        var notLive = headerFlags.Where(h => !h.Live).Select(h => h.ScheduleId).ToHashSet();
        schedulesOnRun = schedulesOnRun.ToDictionary(
            kv => kv.Key, kv => kv.Value.Where(id => !notLive.Contains(id)).ToList());
        onRunIds = [.. onRunIds.Where(id => !notLive.Contains(id))];
        var owners = await ClientsByScheduleAsync([.. onRunIds.Where(id => !defaultIds.Contains(id))]);

        // With a client picked, the schedules the opened run lists for them
        // (GetRunSchedulesAsync), per run. One call for all the runs: the
        // bookable test is per day row and does not depend on the run.
        HashSet<(int RunId, int ScheduleId)> bookable = null;
        if (clientId.HasValue)
        {
            var dayRows = legRows
                .DistinctBy(x => x.BulkRunScheduleId)
                .Select(x => new DayRow(
                    x.BulkRunScheduleId, x.ScheduleId, x.SpeedId, x.Region, x.PostcodeGroupId,
                    x.PickupDepotId, x.PickupPostcodeGroupId, null, null))
                .ToList();
            var bookableRowIds = (await BookableByClientAsync(dayRows, clientId.Value))
                .Select(r => r.BulkRunScheduleId)
                .ToHashSet();
            bookable = legRows
                .Where(x => bookableRowIds.Contains(x.BulkRunScheduleId))
                .Select(x => (x.RunId, x.ScheduleId))
                .ToHashSet();
        }

        var result = new List<LinehaulRunRateDto>(runs.Count);
        foreach (var run in runs)
        {
            var mine = byRun.TryGetValue(run.Id, out var list) ? list : [];

            // Run-level rows only: a schedule's own price is not a column.
            var runLevel = mine.Where(x => x.ScheduleId == null).ToList();

            var speedIds = runLevel
                .Where(x => x.SpeedId != null)
                .Select(x => x.SpeedId!.Value)
                .Distinct()
                .OrderBy(id => speedNames.TryGetValue(id, out var n) ? n : $"#{id}")
                .ToList();

            // Only prices on schedules the opened run lists: the ones the
            // picked client could book, or with no client every schedule that
            // is not retired (#1270).
            var scheduleRates = mine
                .Where(x => x.ScheduleId is { } id
                            && (bookable?.Contains((run.Id, id)) ?? !retiredIds.Contains(id)))
                .ToList();

            var onRun = schedulesOnRun.TryGetValue(run.Id, out var on) ? on : [];
            var customs = onRun.Where(id => !defaultIds.Contains(id)).ToList();

            result.Add(new LinehaulRunRateDto(
                run.Id,
                run.RunName ?? $"Run {run.Id}",
                run.FromDepotId,
                depotNames.TryGetValue(run.FromDepotId, out var fd) ? fd : $"#{run.FromDepotId}",
                run.ToDepotId,
                depotNames.TryGetValue(run.ToDepotId, out var td) ? td : $"#{run.ToDepotId}",
                Hhmm(run.StartTime),
                Hhmm(run.DespatchTime),
                Cell(null),
                [.. speedIds.Select(id => Cell(id))],
                scheduleRates.Count,
                scheduleRates.Count == 0 ? null : scheduleRates.Min(x => x.Amount),
                scheduleRates.Count == 0 ? null : scheduleRates.Max(x => x.Amount),
                [
                    .. ByName(customs
                            .SelectMany(id => owners.TryGetValue(id, out var cs) ? cs : [])
                            .DistinctBy(c => c.ClientId))
                        .Select(c => c.Name)
                ],
                onRun.Count - customs.Count,
                customs.Count(id => !owners.ContainsKey(id)),
                runSpeeds.TryGetValue(run.Id, out var rs) ? rs : []));
            continue;

            // Client beats default at the same speed. Picked here rather than
            // in SQL so the two passes read the same way.
            LinehaulSpeedCellDto Cell(int? speedId)
            {
                var candidates = runLevel.Where(x => x.SpeedId == speedId).ToList();
                var pick = candidates.FirstOrDefault(x => x.ClientId != null)
                           ?? candidates.FirstOrDefault();
                return new LinehaulSpeedCellDto(
                    speedId,
                    speedId == null
                        ? AnySpeedLabel
                        : speedNames.TryGetValue(speedId.Value, out var n) ? n : $"#{speedId}",
                    pick?.Id, pick?.Amount, pick?.AmountPercentage);
            }
        }

        return
        [
            .. result.OrderBy(r => r.FromDepotName).ThenBy(r => r.ToDepotName)
                .ThenBy(r => r.RunName)
        ];
    }

    /// <summary>Every schedule price on one run, which is what the expanded
    /// row shows.</summary>
    public async Task<List<LinehaulScheduleRateDto>> GetScheduleRatesAsync(
        int runId, int? clientId = null)
    {
        var rows = await Context.BulkLinehaulRates.AsNoTracking()
            .Where(x => x.LinehaulRunId == runId && x.ScheduleId != null
                        && (x.ClientId == null || x.ClientId == clientId))
            .Select(x => new
            {
                x.Id, x.ScheduleId, x.SpeedId, x.ClientId, x.Amount,
                x.AmountPercentage, x.Active
            })
            .ToListAsync();
        if (rows.Count == 0)
        {
            return [];
        }

        var ids = rows.Select(x => x.ScheduleId!.Value).Distinct().ToList();
        var names = await Context.BulkRunScheduleHeaders.AsNoTracking()
            .Where(h => ids.Contains(h.ScheduleId))
            .ToDictionaryAsync(h => h.ScheduleId, h => h.Name);

        var speedNames = await Context.TucJobTypes.AsNoTracking()
            .ToDictionaryAsync(t => t.UcjtId, t => t.UcjtName);

        var clientCodes = await Context.TucClients.AsNoTracking()
            .Where(c => c.UcclCode != null)
            .ToDictionaryAsync(c => c.UcclId, c => c.UcclCode);

        return
        [
            .. rows
                .Select(x => new LinehaulScheduleRateDto(
                    x.Id,
                    x.ScheduleId!.Value,
                    names.TryGetValue(x.ScheduleId.Value, out var n) && !string.IsNullOrWhiteSpace(n)
                        ? n
                        : $"Schedule #{x.ScheduleId}",
                    x.SpeedId,
                    x.SpeedId == null
                        ? AnySpeedLabel
                        : speedNames.TryGetValue(x.SpeedId.Value, out var s)
                            ? s
                            : $"#{x.SpeedId}",
                    x.ClientId,
                    x.ClientId != null && clientCodes.TryGetValue(x.ClientId.Value, out var c) ? c : null,
                    // A retired row keeps its last figure for the CHECK
                    // constraint; it is not a price, so it is not shown.
                    x.Active ? x.Amount : null,
                    x.Active ? x.AmountPercentage : null,
                    x.Active))
                .OrderBy(x => x.ScheduleName)
        ];
    }

    /// <summary>
    /// Set one price. Identified by the (run, schedule, speed, client) tuple,
    /// so the caller never has to know whether a row exists. Sending neither
    /// figure clears the price by deactivating the row, which keeps the id
    /// stable for anything already pointing at it.
    /// </summary>
    public async Task<LinehaulSpeedCellDto> UpsertAsync(LinehaulRateUpsertRequest req)
    {
        if (req is { Amount: not null, AmountPercentage: not null })
        {
            throw new InvalidOperationException(
                "A linehaul price is either a dollar amount or a percentage, not both. "
                + "Clear one of them.");
        }

        if (req.Amount is < 0 || req.AmountPercentage is < 0)
        {
            throw new InvalidOperationException("A linehaul price cannot be negative.");
        }

        if (!await Context.TblbulkLinehaulRuns.AsNoTracking()
                .AnyAsync(r => r.Id == req.LinehaulRunId))
        {
            throw new InvalidOperationException($"Linehaul run {req.LinehaulRunId} not found.");
        }

        if (req.ClientId.HasValue
            && !await Context.TucClients.AsNoTracking().AnyAsync(c => c.UcclId == req.ClientId.Value))
        {
            throw new InvalidOperationException($"Client {req.ClientId} not found.");
        }

        if (req.SpeedId.HasValue
            && !await Context.TucJobTypes.AsNoTracking().AnyAsync(t => t.UcjtId == req.SpeedId.Value))
        {
            throw new InvalidOperationException($"Speed {req.SpeedId} not found.");
        }

        var existing = await Context.BulkLinehaulRates
            .Where(x => x.LinehaulRunId == req.LinehaulRunId
                        && x.ScheduleId == req.ScheduleId
                        && x.SpeedId == req.SpeedId
                        && x.ClientId == req.ClientId)
            // The active row first: retired rows may share the key (the
            // unique index is filtered on Active = 1), and keeping a retired
            // one would leave two active rows on the key in one SaveChanges.
            .OrderByDescending(x => x.Active).ThenBy(x => x.Id)
            .ToListAsync();

        var clearing = !req.Amount.HasValue && !req.AmountPercentage.HasValue;

        if (existing.Count == 0)
        {
            if (clearing)
            {
                return new LinehaulSpeedCellDto(req.SpeedId, SpeedLabel(req.SpeedId), null, null, null);
            }

            var row = new Domain.Despatch.BulkLinehaulRate
            {
                LinehaulRunId = req.LinehaulRunId,
                ScheduleId = req.ScheduleId,
                SpeedId = req.SpeedId,
                ClientId = req.ClientId,
                Amount = req.Amount,
                AmountPercentage = req.AmountPercentage,
                Active = true
            };
            Context.BulkLinehaulRates.Add(row);
            await Context.SaveChangesAsync();
            Log.Information(
                "BulkLinehaulRate added: run {Run} schedule {Schedule} speed {Speed} client {Client}",
                req.LinehaulRunId, req.ScheduleId, req.SpeedId, req.ClientId);
            return new LinehaulSpeedCellDto(
                req.SpeedId, SpeedLabel(req.SpeedId), row.Id, row.Amount, row.AmountPercentage);
        }

        // Keep the first and retire any duplicates, so the grid cannot show
        // one figure while the rating function resolves another.
        var keep = existing[0];
        foreach (var dup in existing.Skip(1)) dup.Active = false;

        // Clearing retires the row and leaves its last figure in place:
        // CK_BulkLinehaulRate_OneOf needs exactly one of Amount / % on every
        // row, active or not, so nulling both made SQL Server refuse the save
        // and the Linehaul tab could never clear a price.
        if (!clearing)
        {
            keep.Amount = req.Amount;
            keep.AmountPercentage = req.AmountPercentage;
        }
        keep.Active = !clearing;
        await Context.SaveChangesAsync();

        return new LinehaulSpeedCellDto(
            req.SpeedId,
            SpeedLabel(req.SpeedId),
            clearing ? null : keep.Id,
            clearing ? null : keep.Amount,
            clearing ? null : keep.AmountPercentage);

        string SpeedLabel(int? id) => id == null ? AnySpeedLabel : $"#{id}";
    }

    /// <summary>
    /// Add a priced speed column to a run, seeded from the run-level figure
    /// this client (or the default sheet) is charged at that speed today, so
    /// the new column starts at the price already being billed.
    /// This is the control Marcus found missing on 15 Oct.
    ///
    /// Spec A1. Nothing to seed from writes nothing and returns RateId null;
    /// the caller shows an empty box and nothing is saved until a figure is
    /// typed. It never sends an upsert with neither figure, because that is a
    /// clear and used to switch off a price this speed already had.
    /// </summary>
    public async Task<LinehaulSpeedCellDto> AddSpeedColumnAsync(
        int runId, int speedId, int? clientId = null)
    {
        var runLevel = await Context.BulkLinehaulRates.AsNoTracking()
            .Where(x => x.Active && x.LinehaulRunId == runId && x.ScheduleId == null
                        && (x.ClientId == null || x.ClientId == clientId))
            .ToListAsync();
        var speedName = await Context.TucJobTypes.AsNoTracking()
            .Where(t => t.UcjtId == speedId)
            .Select(t => t.UcjtName)
            .FirstOrDefaultAsync() ?? $"#{speedId}";

        var seed = LinehaulLegPricing.PickRunRate(runLevel, null, clientId, speedId);
        if (seed == null)
        {
            return new LinehaulSpeedCellDto(speedId, speedName, null, null, null);
        }

        // The column already exists for this client: hand it back untouched.
        if (seed.SpeedId == speedId && seed.ClientId == clientId)
        {
            return new LinehaulSpeedCellDto(speedId, speedName, seed.Id, seed.Amount, seed.AmountPercentage);
        }

        var cell = await UpsertAsync(new LinehaulRateUpsertRequest
        {
            LinehaulRunId = runId,
            ScheduleId = null,
            SpeedId = speedId,
            ClientId = clientId,
            Amount = seed.Amount,
            AmountPercentage = seed.AmountPercentage
        });
        return cell with { SpeedName = speedName };
    }

    /// <summary>
    /// The schedules in an opened run (spec A4, A5, D5).
    ///
    /// No client: every schedule with an active leg on the run, plus any
    /// schedule still holding an all-client price on it. Switched-off ones
    /// are included and flagged; retired ones are left out even when they
    /// still hold a price (#1270). Their rate rows are not touched.
    ///
    /// A client: the schedules that client could book, as
    /// UTL_fncJob_GetClientAvailableBulkRunScheduleAt decides it (latest body
    /// dbmigrationsv2 20261210120100), lifted without its time parts: no
    /// operating day, cut-off, booking instant, occurrence or daily-limit
    /// filter. This tab maintains prices for schedules a client could book
    /// in principle, not the ones open this minute (spec A4).
    /// </summary>
    public async Task<List<LinehaulRunScheduleDto>> GetRunSchedulesAsync(int runId, int? clientId = null)
    {
        // Day rows behind an active leg on this run, with the leg's own
        // figure (billed only when no rate row matches).
        var runRows = await (
                from l in Context.TblBulkScheduleLinehauls.AsNoTracking()
                join s in Context.TblBulkRunSchedules.AsNoTracking()
                    on l.BulkRunScheduleId equals (int?)s.BulkRunScheduleId
                where l.Active == true && l.LinehaulRunId == runId
                select new DayRow(
                    s.BulkRunScheduleId, s.ScheduleId, s.SpeedId, s.Region, s.PostcodeGroupId,
                    s.PickupDepotId, s.PickupPostcodeGroupId, l.Amount, l.AmountPercentage))
            .ToListAsync();

        var rates = await Context.BulkLinehaulRates.AsNoTracking()
            .Where(x => x.Active && x.LinehaulRunId == runId
                        && (x.ClientId == null || x.ClientId == clientId))
            .ToListAsync();

        List<DayRow> listed;
        if (clientId.HasValue)
        {
            listed = await BookableByClientAsync(runRows, clientId.Value);
        }
        else
        {
            var pricedElsewhere = rates
                .Where(x => x.ScheduleId != null && x.ClientId == null)
                .Select(x => x.ScheduleId!.Value)
                .Except(runRows.Select(r => r.ScheduleId))
                .Distinct()
                .ToList();
            // A priced schedule with no leg on the run still shows its day
            // rows, for the ids and the speed; it has no leg figure.
            var extra = pricedElsewhere.Count == 0
                ? []
                : await Context.TblBulkRunSchedules.AsNoTracking()
                    .Where(s => pricedElsewhere.Contains(s.ScheduleId))
                    .Select(s => new DayRow(
                        s.BulkRunScheduleId, s.ScheduleId, s.SpeedId, s.Region, s.PostcodeGroupId,
                        s.PickupDepotId, s.PickupPostcodeGroupId, null, null))
                    .ToListAsync();
            var extraIds = extra.Select(r => r.ScheduleId).ToHashSet();
            listed =
            [
                .. runRows,
                .. extra,
                // Priced with no day row at all: still listed by its id.
                .. pricedElsewhere.Where(id => !extraIds.Contains(id))
                    .Select(id => new DayRow(0, id, null, null, null, null, null, null, null))
            ];
        }

        if (listed.Count == 0)
        {
            return [];
        }

        var ids = listed.Select(r => r.ScheduleId).Distinct().ToList();
        var headers = await Context.BulkRunScheduleHeaders.AsNoTracking()
            .Where(h => ids.Contains(h.ScheduleId))
            .ToDictionaryAsync(h => h.ScheduleId);
        // No header row = not known to be retired, so it stays.
        listed = [.. listed.Where(r => !(headers.TryGetValue(r.ScheduleId, out var hd) && hd.RetiredUtc != null))];
        ids = [.. listed.Select(r => r.ScheduleId).Distinct()];
        var speedNames = await Context.TucJobTypes.AsNoTracking()
            .ToDictionaryAsync(t => t.UcjtId, t => t.UcjtName);
        // Whose each custom is (Nisa, 11 Dec 2026). A default is everyone's.
        var owners = await ClientsByScheduleAsync(
            [.. ids.Where(id => !(headers.TryGetValue(id, out var hd) && hd.IsDefault))]);

        return
        [
            .. listed.GroupBy(r => r.ScheduleId).Select(g =>
                {
                    headers.TryGetValue(g.Key, out var h);
                    var isDefault = h?.IsDefault ?? false;
                    var speeds = g.Select(r => r.SpeedId).Where(s => s != null).Distinct().ToList();
                    var own = rates.FirstOrDefault(x =>
                        x.ScheduleId == g.Key && x.ClientId == clientId && x.SpeedId == null);
                    var (amount, pct, from) = Inherited(g.Key, g.ToList(), speeds, own);
                    return new LinehaulRunScheduleDto(
                        g.Key,
                        string.IsNullOrWhiteSpace(h?.Name) ? $"Schedule #{g.Key}" : h.Name,
                        [.. g.Select(r => r.BulkRunScheduleId).Where(id => id != 0).Distinct().Order()],
                        isDefault,
                        h?.IsActive ?? false,
                        speeds.Count == 1 ? speeds[0] : null,
                        speeds.Count switch
                        {
                            0 => "No speed",
                            1 => speedNames.TryGetValue(speeds[0]!.Value, out var n) ? n : $"#{speeds[0]}",
                            _ => "Varies by day"
                        },
                        own?.Id, own?.Amount, own?.AmountPercentage,
                        amount, pct, from,
                        isDefault ? [] : owners.TryGetValue(g.Key, out var cs) ? cs : []);
                })
                .OrderBy(x => x.ScheduleName).ThenBy(x => x.ScheduleId)
        ];

        // What is charged when this schedule has no own price for the client
        // being viewed, in the rating's order, per speed the schedule books
        // at. The leg's figure applies only when no rate row matches.
        (decimal? Amount, decimal? Pct, string From) Inherited(
            int scheduleId, List<DayRow> rows, List<int?> speeds, BulkLinehaulRate own)
        {
            var others = own == null ? rates : rates.Where(x => x.Id != own.Id).ToList();
            var results = (speeds.Count == 0 ? [null] : speeds)
                .SelectMany(speed =>
                {
                    var pick = LinehaulLegPricing.PickRunRate(others, scheduleId, clientId, speed);
                    if (pick != null)
                    {
                        var from = pick.ScheduleId != null ? "schedule"
                            : pick.ClientId != null ? "clientRun"
                            : pick.SpeedId != null ? "runSpeed"
                            : "runDefault";
                        return new[] { (pick.Amount, pick.AmountPercentage, From: from) };
                    }

                    var legs = rows
                        .Where(r => r.SpeedId == speed && r.BulkRunScheduleId != 0
                                    && (r.LegAmount != null || r.LegPct != null))
                        .Select(r => (r.LegAmount, r.LegPct, From: "leg"))
                        .ToArray();
                    return legs.Length == 0 ? [((decimal?)null, (decimal?)null, From: "none")] : legs;
                })
                .Distinct()
                .ToList();
            return results.Count == 1 ? results[0] : (null, null, "varies");
        }
    }

    /// <summary>
    /// The clients linked to each schedule (tblScheduleClient), by name, in
    /// one read. Name is tucClient.ucclName, then the code, then #id, so a
    /// row is never blank. A schedule with no link is absent from the map.
    /// </summary>
    private async Task<Dictionary<int, List<LinehaulClientRefDto>>> ClientsByScheduleAsync(
        List<int> scheduleIds)
    {
        if (scheduleIds.Count == 0)
        {
            return [];
        }

        var links = await (
                from sc in Context.ScheduleClients.AsNoTracking()
                join c in Context.TucClients.AsNoTracking() on sc.ClientId equals c.UcclId into cj
                from c in cj.DefaultIfEmpty()
                where scheduleIds.Contains(sc.ScheduleId)
                select new { sc.ScheduleId, sc.ClientId, Name = c.UcclName, Code = c.UcclCode })
            .ToListAsync();

        return links
            .GroupBy(x => x.ScheduleId)
            .ToDictionary(
                g => g.Key,
                g => ByName(g
                    .DistinctBy(x => x.ClientId)
                    .Select(x => new LinehaulClientRefDto(
                        x.ClientId,
                        !string.IsNullOrWhiteSpace(x.Name) ? x.Name.Trim()
                        : !string.IsNullOrWhiteSpace(x.Code) ? x.Code.Trim()
                        : $"#{x.ClientId}"))));
    }

    /// <summary>
    /// Clients by name, ignoring case, with the #id fallbacks (no name and no
    /// code) after every real name, then by id (Kevin, 11 Dec 2026). A code
    /// fallback counts as a real name.
    /// </summary>
    private static List<LinehaulClientRefDto> ByName(IEnumerable<LinehaulClientRefDto> clients) =>
    [
        .. clients
            .OrderBy(c => c.Name == $"#{c.ClientId}")
            .ThenBy(c => c.Name, StringComparer.OrdinalIgnoreCase)
            .ThenBy(c => c.ClientId)
    ];

    private sealed record DayRow(
        int BulkRunScheduleId, int ScheduleId, int? SpeedId, int? Region, int? PostcodeGroupId,
        int? PickupDepotId, int? PickupPostcodeGroupId, decimal? LegAmount, decimal? LegPct);

    /// <summary>
    /// The run's day rows a client could book, lifted from
    /// UTL_fncJob_GetClientAvailableBulkRunScheduleAt (dbmigrationsv2
    /// 20261210120100). Line numbers are that file's.
    /// </summary>
    private async Task<List<DayRow>> BookableByClientAsync(List<DayRow> runRows, int clientId)
    {
        var linked = (await Context.ScheduleClients.AsNoTracking()
                .Where(sc => sc.ClientId == clientId)
                .Select(sc => sc.ScheduleId)
                .ToListAsync())
            .ToHashSet();

        // Lines 366-373: a whole-week schedule override switched off for this
        // client hides the schedule.
        var switchedOff = (await Context.BulkRunScheduleOverrides.AsNoTracking()
                .Where(o => o.ClientId == clientId
                            && o.Scope == BulkRunScheduleOverride.ScopeSchedule
                            && o.LegOrdinal == 0 && o.DayOfWeek == 0 && o.IsActive == false)
                .Select(o => o.ScheduleId)
                .ToListAsync())
            .ToHashSet();

        var speeds = await ScheduleSpeedsForClientAsync(clientId);

        // The client's linked schedules' day rows on ANY run: a custom on the
        // same lane replaces a default whichever run its leg uses.
        var linkedIds = linked.ToList();
        var linkedRows = linkedIds.Count == 0
            ? []
            : await Context.TblBulkRunSchedules.AsNoTracking()
                .Where(s => linkedIds.Contains(s.ScheduleId))
                .Select(s => new DayRow(
                    s.BulkRunScheduleId, s.ScheduleId, s.SpeedId, s.Region, s.PostcodeGroupId,
                    s.PickupDepotId, s.PickupPostcodeGroupId, null, null))
                .ToListAsync();

        var headerIds = runRows.Select(r => r.ScheduleId).Concat(linkedIds).Distinct().ToList();
        var headers = await Context.BulkRunScheduleHeaders.AsNoTracking()
            .Where(h => headerIds.Contains(h.ScheduleId))
            .ToDictionaryAsync(h => h.ScheduleId);

        // Lines 520-535, the zone gate: a zone-rated speed is offered only
        // through @ZoneActiveSchedules, i.e. an active BulkZoneSchedule row
        // on the day row (277-284) or a tblSchedulePostcode row on the
        // header (296-305). A zone-rated row with neither is refused for
        // every postcode, so it is refused here. A speed that is not zone
        // rated passes for some postcode (unlimited or a zone), so no test.
        var zoneRatedSpeeds = (await Context.TucJobTypes.AsNoTracking()
                .Where(t => t.ZoneRated == true)
                .Select(t => t.UcjtId)
                .ToListAsync())
            .ToHashSet();
        // The keeper below also needs each row's zones and bound postcodes,
        // whatever its speed, so both are read for every row in play.
        var allRowIds = runRows.Concat(linkedRows).Select(r => r.BulkRunScheduleId).Distinct().ToList();
        var activeZones = (await Context.BulkZoneSchedules.AsNoTracking()
                .Where(z => z.Active == true && z.ScheduleId != null && allRowIds.Contains(z.ScheduleId.Value))
                .Select(z => new { RowId = z.ScheduleId!.Value, z.Zone })
                .ToListAsync())
            .GroupBy(z => z.RowId)
            .ToDictionary(g => g.Key, g => g.Select(z => z.Zone).ToHashSet());
        var boundPostcodes = (await Context.SchedulePostcodes.AsNoTracking()
                .Where(p => p.ScheduleId != null && headerIds.Contains(p.ScheduleId.Value))
                .Select(p => new { ScheduleId = p.ScheduleId!.Value, p.PostCode })
                .ToListAsync())
            .GroupBy(p => p.ScheduleId)
            .ToDictionary(g => g.Key, g => g.Select(p => p.PostCode).ToHashSet());
        var withActiveZone = activeZones.Keys.ToHashSet();
        var withBoundPostcode = boundPostcodes.Keys.ToHashSet();

        // The function offers a day row when its cross-region arm (350-441)
        // OR its standard arm (447-540) takes it. The standard arm's second
        // branch (495-518) has the cross arm's lane joins without
        // fr.DepotId <> tr.DepotId (386), s.PickupDepotId IS NOT NULL (402)
        // or s.BookPickup = 1 (414), so with no postcode and no booking
        // instant the union is the standard arm. What is left once the
        // postcodes, the day, the cut-off and the instant are taken out:
        //   362-373  live, active, not switched off for this client
        //   374-375  the day row's speed is one the client books with
        //            schedules (also drops a NULL speed)
        //   376      a delivery depot (INNER JOIN tblBulkRegion on Region)
        //   458-462  the client is linked or the schedule is a default
        //   484-509  an origin resolves (Origin below)
        //   520-535  the zone gate (above)
        bool Candidate(DayRow r, out BulkRunScheduleHeader h) =>
            headers.TryGetValue(r.ScheduleId, out h)
            && h.RetiredUtc == null && h.IsActive && !switchedOff.Contains(h.ScheduleId)
            && r.SpeedId is { } sp && speeds.Contains(sp)
            && r.Region != null
            && (linked.Contains(h.ScheduleId) || h.IsDefault)
            && Origin(h, r) != null
            && (!zoneRatedSpeeds.Contains(sp)
                || withActiveZone.Contains(r.BulkRunScheduleId)
                || withBoundPostcode.Contains(r.ScheduleId));

        // Lines 612-644, the keeper: an unlinked default survives only where
        // no linked non-default candidate has the same speed in the same
        // candidate set. The function's candidate set is one booking lane
        // (the delivery and pickup postcodes); with no postcode here, the
        // lane is the day row's delivery depot + zone group and its origin
        // depot + pickup zone group, the same pairs @ToRegions / @FromRegions
        // match on (lines 378-386).
        //
        // The candidate set is also per To postcode, and the zone gate
        // (520-535) admits a row for a postcode only through its zones:
        //   unlimited (328-337): no active zone and no bound postcode, and
        //     a speed that is not zone rated -> every postcode on the lane
        //   otherwise -> postcodes in one of its active zones (277-284) or
        //     bound to its header (301-306)
        // So a default is replaced only when the customs on its lane and
        // speed together cover every postcode it can serve. A same-lane
        // postcode resolves to the same zone for both (same depot and zone
        // group), so zone sets compare directly. Where this cannot be told
        // without a postcode (a default's zone no postcode resolves to, a
        // default-bound postcode a custom covers by zone) the default stays
        // listed: listing a price the booking page may not show beats
        // hiding one it charges.
        var replacedBy = linkedRows
            .Where(r => Candidate(r, out var h) && !h.IsDefault)
            .GroupBy(r => (Lane(headers[r.ScheduleId], r), r.SpeedId))
            .ToDictionary(g => g.Key, g => g.Select(Coverage).ToList());

        bool Replaced(BulkRunScheduleHeader h, DayRow d)
        {
            if (!replacedBy.TryGetValue((Lane(h, d), d.SpeedId), out var customs))
            {
                return false;
            }

            if (customs.Any(c => c.Unlimited))
            {
                return true;
            }

            var mine = Coverage(d);
            return !mine.Unlimited
                   && mine.Zones.All(z => customs.Any(c => c.Zones.Contains(z)))
                   && mine.Postcodes.All(p => customs.Any(c => c.Postcodes.Contains(p)));
        }

        (bool Unlimited, HashSet<int> Zones, HashSet<int> Postcodes) Coverage(DayRow r)
        {
            var zones = activeZones.GetValueOrDefault(r.BulkRunScheduleId) ?? [];
            var postcodes = boundPostcodes.GetValueOrDefault(r.ScheduleId) ?? [];
            var zoneRated = r.SpeedId is { } s && zoneRatedSpeeds.Contains(s);
            return (!zoneRated && zones.Count == 0 && postcodes.Count == 0, zones, postcodes);
        }

        // Lines 571-610, BlockDefaults: lanes come from every day row of an
        // active linked non-default schedule with BlockDefaults, with no
        // speed-availability test, and hide unlinked defaults on them. The
        // lane has no postcode or zone term (597-610), so no coverage test.
        var blocked = linkedRows
            .Where(r => headers.TryGetValue(r.ScheduleId, out var h)
                        && h is { IsDefault: false, RetiredUtc: null, IsActive: true, BlockDefaults: true }
                        && !switchedOff.Contains(h.ScheduleId))
            .Select(r => ScheduleClientResolver.BlockedLaneKey(
                headers[r.ScheduleId], r.Region, r.PickupDepotId, r.SpeedId))
            .ToHashSet();

        return
        [
            .. runRows.Where(r =>
            {
                if (!Candidate(r, out var h))
                {
                    return false;
                }

                if (linked.Contains(h.ScheduleId))
                {
                    return true;
                }

                return !Replaced(h, r)
                       && !blocked.Contains(ScheduleClientResolver.BlockedLaneKey(
                           h, r.Region, r.PickupDepotId, r.SpeedId));
            })
        ];

        // Lines 484-509: the depot a booking's From end is matched on.
        //   depot, PickupDepotId 0 / NULL -> Region (486-492, same region)
        //   client                        -> OriginRegionId (499-500; NULL matches nothing)
        //   direct                        -> Region (507-508)
        //   anything else                 -> PickupDepotId (509)
        // OriginType is char(6): 'depot' reads back as "depot ". SQL '='
        // ignores trailing blanks, so trim before comparing.
        static string Type(BulkRunScheduleHeader h) => (h.OriginType ?? "depot").TrimEnd();

        static int? Origin(BulkRunScheduleHeader h, DayRow r) =>
            Type(h) switch
            {
                "client" => h.OriginRegionId,
                "direct" => r.Region,
                "depot" when r.PickupDepotId is null or 0 => r.Region,
                _ => r.PickupDepotId is null or 0 ? null : r.PickupDepotId
            };

        static (int?, int, int?, int) Lane(BulkRunScheduleHeader h, DayRow r) =>
        (
            r.Region, r.PostcodeGroupId ?? 0, Origin(h, r),
            // Line 386: the pickup zone group counts for depot origin only.
            Type(h) == "client" ? 0 : r.PickupPostcodeGroupId ?? 0
        );
    }

    /// <summary>
    /// Speeds a client books with schedules, from
    /// UTL_fncJob_GetClientAvailableSpeed: the client's own active
    /// tblClientAvailableSpeed rows when it has any, else the
    /// 'API - Web Integration' template; UseSchedules set (the join at
    /// 20261210120100 line 374). The per-login visibility and the time of
    /// day window are booking-instant filters and are left out (spec A4).
    /// </summary>
    private async Task<HashSet<int>> ScheduleSpeedsForClientAsync(int clientId)
    {
        var own = await Context.TblClientAvailableSpeeds.AsNoTracking()
            .Where(x => x.ClientId == clientId && x.Active)
            .Select(x => new { x.SpeedId, x.UseSchedules })
            .ToListAsync();
        if (own.Count > 0)
        {
            return own.Where(x => x.UseSchedules == true).Select(x => x.SpeedId).ToHashSet();
        }

        return (await Context.TblClientDefaultAvailableSpeeds.AsNoTracking()
                .Where(x => x.Name == "API - Web Integration" && x.Active && x.UseSchedules == true)
                .Select(x => x.SpeedId)
                .ToListAsync())
            .ToHashSet();
    }

    private static string Hhmm(TimeOnly? t) =>
        t.HasValue ? $"{t.Value.Hour:D2}:{t.Value.Minute:D2}" : null;
}
