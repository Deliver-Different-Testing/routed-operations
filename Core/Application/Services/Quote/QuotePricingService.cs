using Microsoft.EntityFrameworkCore;
using RoutedOperations.Core.Application.Dtos.Quote;
using RoutedOperations.Core.Application.Services.BulkImport;
using RoutedOperations.Core.Application.Utilities;
using RoutedOperations.Core.Domain;
using RoutedOperations.Core.Domain.Despatch;
using Serilog;

namespace RoutedOperations.Core.Application.Services.Quote;

/// <summary>Who is asking, captured from the request so the background worker needs no HttpContext.</summary>
public record QuotePriceCaller(
    int ContactId,
    string UserName,
    string TenantId,
    string Connection,
    string TimeZone,
    string TenantCode,
    string CountryCode);

public record QuotePriceOutcome(QuotePriceStarted? Started, string? Error);

/// <summary>
/// Starts a pricing run for a quote set and reads the per-job results back.
/// Pricing itself runs in <see cref="QuotePriceProcessor"/> on the worker.
/// </summary>
public class QuotePricingService(
    IDbContextFactory<DynamicDespatchDbContext> contextFactory,
    IBulkClientScope clientScope,
    QuotePriceQueue queue) : BaseService(contextFactory)
{
    public const int MaxJobsPerSet = 1000;

    /// <summary>What the user sees when the server is missing a pricing setting. The setting names go to the log only.</summary>
    public const string PricingNotConfigured = "Pricing isn't set up on this server. Contact support.";

    /// <summary>A queued job that has not finished within this long is treated as interrupted (pod restart), not running.</summary>
    public static readonly TimeSpan QueueStaleAfter = TimeSpan.FromMinutes(30);

    public async Task<QuotePriceOutcome> StartAsync(QuotePriceRequest req, QuotePriceCaller caller)
    {
        if (string.IsNullOrWhiteSpace(req.QuoteSetCode))
        {
            return Fail("QuoteSetCode is required");
        }

        if (req.ClientId <= 0)
        {
            return Fail("Pick a customer");
        }

        if (req.SpeedId <= 0)
        {
            return Fail("Pick a service");
        }

        if (string.IsNullOrWhiteSpace(caller.Connection) || string.IsNullOrWhiteSpace(caller.TenantId))
        {
            return Fail("Your session is missing tenant details. Sign in again.");
        }

        if (string.IsNullOrWhiteSpace(caller.CountryCode))
        {
            return Fail("Your session is missing a country code. Sign in again.");
        }

        if (!int.TryParse(caller.TenantId, out var tenantId))
        {
            return Fail("Your session has an invalid tenant. Sign in again.");
        }

        // Same rule as the bulk importer: staff act for any active client, others for their own.
        var client = await Context.TucClients
            .AsNoTracking()
            .Where(c => c.UcclId == req.ClientId)
            .Where(clientScope.CanActFor(caller.ContactId))
            .Select(c => new { c.UcclId })
            .FirstOrDefaultAsync();
        if (client == null)
        {
            return Fail("You can't price for that customer. Pick another customer.");
        }

        // Refuse before anything is queued: otherwise every row is queued and then
        // fails in the worker with a message naming a server variable.
        var missing = DfApiTokenMinter.MissingSettings().ToList();
        if (string.IsNullOrWhiteSpace(Environment.GetEnvironmentVariable("WebAPIUrl")))
        {
            missing.Add("WebAPIUrl");
        }

        if (missing.Count > 0)
        {
            Log.Error("Quote pricing is not configured: missing or invalid {Settings}", string.Join(", ", missing));
            return Fail(PricingNotConfigured);
        }

        var jobs = await Context.TblQuoteJobs
            .Where(j => j.QuoteSetCode == req.QuoteSetCode)
            .ToListAsync();
        if (jobs.Count == 0)
        {
            return Fail("Quote set not found");
        }

        if (jobs.Count > MaxJobsPerSet)
        {
            return Fail($"A set can hold up to {MaxJobsPerSet} jobs. Split it into smaller sets.");
        }

        // One run per set at a time: a double click or a second tab must not double the /rates calls.
        var now = DateTime.UtcNow;
        if (jobs.Any(j => IsRunning(j, now)))
        {
            return Fail("This set is already being priced. Wait for it to finish.");
        }

        // RetryFailedOnly keeps the good prices but also picks up rows never priced (e.g. an interrupted run).
        var toPrice = req.RetryFailedOnly ? jobs.Where(j => j.QuoteError != null || j.QuotedUtc == null).ToList() : jobs;
        if (toPrice.Count == 0)
        {
            return new QuotePriceOutcome(new QuotePriceStarted(req.QuoteSetCode, 0), null);
        }

        var claims = new DfApiTokenClaims(
            caller.UserName, req.ClientId, caller.ContactId, tenantId,
            caller.Connection, caller.TimeZone, caller.TenantCode);
        var batch = new QuotePriceBatch(
            caller.TenantId, req.QuoteSetCode, claims, caller.CountryCode, req.SpeedId, req.VehicleSizeId, req.RateAt);

        // Keep the old results so a refused enqueue leaves the set as it was.
        var before = toPrice
            .Select(j => (j, j.QuotedAmount, j.QuotedSpeedId, j.QuoteError, j.QuotedUtc, j.QueuedUtc))
            .ToList();
        foreach (var j in toPrice)
        {
            j.QuotedAmount = null;
            j.QuotedSpeedId = null;
            j.QuoteError = null;
            j.QuotedUtc = null;
            j.QueuedUtc = now;
        }
        await Context.SaveChangesAsync();

        if (!queue.TryEnqueue(batch))
        {
            foreach (var (j, amount, speed, error, quoted, queued) in before)
            {
                j.QuotedAmount = amount;
                j.QuotedSpeedId = speed;
                j.QuoteError = error;
                j.QuotedUtc = quoted;
                j.QueuedUtc = queued;
            }
            await Context.SaveChangesAsync();
            return Fail("Pricing is busy. Try again in a moment.");
        }

        Log.Information("Quote set {Set}: queued {Count} jobs for client {Client}", req.QuoteSetCode, toPrice.Count, req.ClientId);
        return new QuotePriceOutcome(new QuotePriceStarted(req.QuoteSetCode, toPrice.Count), null);
    }

    private static bool IsRunning(TblQuoteJob j, DateTime now) =>
        j.QuotedUtc == null && j.QueuedUtc != null && now - j.QueuedUtc.Value < QueueStaleAfter;

    public async Task<QuoteSetResults> GetResultsAsync(string quoteSetCode)
    {
        var rows = await Context.TblQuoteJobs
            .AsNoTracking()
            .Where(j => j.QuoteSetCode == quoteSetCode)
            .OrderBy(j => j.QuoteJobId)
            .ToListAsync();

        var jobs = rows
            .Select(j => new QuoteJobResult(
                j.QuoteJobId, j.Customer, j.ToAddress, j.ToSuburb, j.ToPostCode,
                j.QuotedAmount, j.QuotedSpeedId, j.QuoteError, j.QuotedUtc == null, j.ToContact))
            .ToList();
        var nowUtc = DateTime.UtcNow;
        var running = rows.Count(j => IsRunning(j, nowUtc));
        return new QuoteSetResults(Summarise(jobs, running), jobs);
    }

    public static QuoteResultsSummary Summarise(IReadOnlyCollection<QuoteJobResult> jobs, int running = 0)
    {
        var priced = jobs.Where(j => j is { Pending: false, Error: null, Amount: not null }).ToList();
        var failed = jobs.Count(j => j is { Pending: false, Error: not null });
        var pending = jobs.Count(j => j.Pending);
        var total = priced.Sum(j => j.Amount!.Value);
        var average = priced.Count == 0 ? 0m : Math.Round(total / priced.Count, 2);
        return new QuoteResultsSummary(jobs.Count, priced.Count, failed, pending, total, average, running);
    }

    private static QuotePriceOutcome Fail(string error) => new(null, error);
}
