using Microsoft.EntityFrameworkCore;
using RoutedOperations.Core.Application.Dtos.Quote;
using RoutedOperations.Core.Domain;
using RoutedOperations.Core.Domain.Despatch;
using Serilog;

namespace RoutedOperations.Core.Application.Services.Quote;

/// <summary>
/// Quoting module (Stage 2 - C.3). Shadow-table CRUD + a first-pass
/// simulation engine that estimates cost / margin / recommended quote for
/// an uploaded job set. Never touches the live operational tables.
/// </summary>
public class QuoteService(IDbContextFactory<DynamicDespatchDbContext> contextFactory)
    : BaseService(contextFactory)
{
    public async Task<List<QuoteSetSummary>> GetSetsAsync()
    {
        // EF Core 10 can't translate a positional-record ctor inside a
        // GroupBy projection - fall back to an anonymous type and rebuild
        // the record after the round-trip.
        var groups = await Context.TblQuoteJobs
            .AsNoTracking()
            .GroupBy(j => j.QuoteSetCode)
            .Select(g => new
            {
                QuoteSetCode = g.Key,
                Count = g.Count(),
                LastUploaded = g.Max(x => (DateTime?)x.CreatedUtc)
            })
            .ToListAsync();
        return
        [
            .. groups
                .OrderByDescending(g => g.LastUploaded)
                .Select(g => new QuoteSetSummary(g.QuoteSetCode, g.Count, g.LastUploaded))
        ];
    }

    /// <summary>
    /// Returns a message for the first problem that would make the set unpriceable or fail the save
    /// (too many jobs, a value longer than its column), or null when the upload is fine.
    /// </summary>
    public async Task<string?> ValidateUploadAsync(QuoteUploadRequest req)
    {
        if (req.Rows.Count == 0)
        {
            return "The upload has no jobs. Check the file and try again.";
        }

        var existing = await Context.TblQuoteJobs.CountAsync(j => j.QuoteSetCode == req.QuoteSetCode);
        if (existing + req.Rows.Count > QuotePricingService.MaxJobsPerSet)
        {
            return $"A set can hold up to {QuotePricingService.MaxJobsPerSet} jobs. \"{req.QuoteSetCode}\" has {existing} and you uploaded {req.Rows.Count}. Split the file or use a new set code.";
        }

        if (req.QuoteSetCode.Length > 100)
        {
            return "Quote set code is too long. Use 100 characters or fewer.";
        }

        for (var i = 0; i < req.Rows.Count; i++)
        {
            var r = req.Rows[i];
            var tooLong =
                Over(r.Customer, 200, "Customer") ?? Over(r.FromAddress, 500, "From address") ?? Over(r.ToAddress, 500, "To address")
                ?? Over(r.FromPostCode, 10, "From postcode") ?? Over(r.ToPostCode, 10, "To postcode")
                ?? Over(r.FromSuburb, 100, "From suburb") ?? Over(r.ToSuburb, 100, "To suburb")
                ?? Over(r.FromState, 50, "From state") ?? Over(r.ToState, 50, "To state")
                ?? Over(r.ToCompany, 200, "To company") ?? Over(r.ToContact, 200, "To contact") ?? Over(r.Reference, 100, "Reference");
            if (tooLong != null)
            {
                return $"Row {i + 1}: {tooLong}";
            }
        }
        return null;

        static string? Over(string? value, int max, string label) =>
            value is { } v && v.Length > max ? $"{label} is over {max} characters. Shorten it and upload again." : null;
    }

    public async Task<QuoteUploadResult> UploadAsync(QuoteUploadRequest req)
    {
        var rows = req.Rows.Select(r => new TblQuoteJob
        {
            QuoteSetCode = req.QuoteSetCode,
            Customer = r.Customer,
            FromAddress = r.FromAddress,
            ToAddress = r.ToAddress,
            FromPostCode = r.FromPostCode,
            ToPostCode = r.ToPostCode,
            FromSuburb = r.FromSuburb,
            ToSuburb = r.ToSuburb,
            FromState = r.FromState,
            ToState = r.ToState,
            ToCompany = r.ToCompany,
            ToContact = r.ToContact,
            Items = r.Items,
            Reference = r.Reference,
            WeightKg = r.WeightKg,
            WindowStart = r.WindowStart,
            WindowEnd = r.WindowEnd,
            IsPickup = r.IsPickup,
            CreatedUtc = DateTime.UtcNow
        }).ToList();

        Context.TblQuoteJobs.AddRange(rows);
        await Context.SaveChangesAsync();

        Log.Information("Uploaded {Count} quote jobs into set {Set}",
            rows.Count, req.QuoteSetCode);
        return new QuoteUploadResult(req.QuoteSetCode, rows.Count);
    }

    public async Task<int> DeleteSetAsync(string quoteSetCode)
    {
        var rows = await Context.TblQuoteJobs
            .Where(j => j.QuoteSetCode == quoteSetCode)
            .ToListAsync();
        if (rows.Count == 0)
        {
            return 0;
        }

        Context.TblQuoteJobs.RemoveRange(rows);
        await Context.SaveChangesAsync();
        Log.Information("Deleted quote set {Set} ({Count} rows)", quoteSetCode, rows.Count);
        return rows.Count;
    }

    /// <summary>
    /// Staffing estimate only: drivers needed from MaxStopsPerRun. Prices come
    /// from the DFRNT API /rates (see QuotePricingService), not from here.
    /// </summary>
    public async Task<QuoteSimulateResult> SimulateAsync(QuoteSimulateRequest req)
    {
        var jobCount = await Context.TblQuoteJobs
            .CountAsync(j => j.QuoteSetCode == req.QuoteSetCode);

        var maxStops = Math.Max(1, req.MaxStopsPerRun);
        var drivers = jobCount == 0 ? 0 : (int)Math.Ceiling(jobCount / (double)maxStops);

        Log.Information("Estimated staffing {Set}: {Jobs} jobs, {Drivers} drivers", req.QuoteSetCode, jobCount, drivers);
        return new QuoteSimulateResult(req.QuoteSetCode, jobCount, drivers, 8.5);
    }
}
