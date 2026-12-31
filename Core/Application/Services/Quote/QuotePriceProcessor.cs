using Microsoft.EntityFrameworkCore;
using RoutedOperations.Core.Application.Utilities;
using RoutedOperations.Infrastructure;
using Serilog;

namespace RoutedOperations.Core.Application.Services.Quote;

/// <summary>
/// Prices every pending job of a set through /rates, at most 4 calls in
/// flight. Each job is handled in its own DbContext (a DbContext is not
/// thread-safe). One job failing stores its message on the row and the rest
/// carry on. A job counts as processed once QuotedUtc is set, whether it
/// priced or failed.
/// </summary>
public class QuotePriceProcessor(IQuoteRatesClient rates, ITenantDbContextFactory contexts)
{
    public const int MaxInFlight = 4;
    public static readonly TimeSpan PerCallTimeout = TimeSpan.FromSeconds(30);

    public async Task ProcessAsync(QuotePriceBatch batch, CancellationToken ct)
    {
        List<int> ids;
        await using (var ctx = contexts.CreateDbContextForTenant(batch.TenantId))
        {
            ids = await ctx.TblQuoteJobs
                .AsNoTracking()
                .Where(j => j.QuoteSetCode == batch.QuoteSetCode && j.QuotedUtc == null)
                .Select(j => j.QuoteJobId)
                .ToListAsync(ct);
        }
        if (ids.Count == 0)
        {
            return;
        }

        string token;
        try
        {
            token = DfApiTokenMinter.Mint(batch.TokenClaims);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            // The log keeps the setting name; the rows get the plain message.
            Log.Error(ex, "Quote set {Set}: cannot mint a rating API token", batch.QuoteSetCode);
            await FailAllAsync(batch, ids, QuotePricingService.PricingNotConfigured, ct);
            return;
        }

        Log.Information("Quote set {Set}: pricing {Count} jobs (speed {Speed})", batch.QuoteSetCode, ids.Count, batch.SpeedId);
        await Parallel.ForEachAsync(ids,
            new ParallelOptions { MaxDegreeOfParallelism = MaxInFlight, CancellationToken = ct },
            async (id, token2) => await PriceOneAsync(batch, token, id, token2));
        Log.Information("Quote set {Set}: pricing finished", batch.QuoteSetCode);
    }

    private async Task PriceOneAsync(QuotePriceBatch batch, string token, int jobId, CancellationToken ct)
    {
        try
        {
            await using var ctx = contexts.CreateDbContextForTenant(batch.TenantId);
            var job = await ctx.TblQuoteJobs.FirstOrDefaultAsync(j => j.QuoteJobId == jobId, ct);
            if (job == null)
            {
                return;
            }

            job.QuotedAmount = null;
            job.QuotedSpeedId = null;
            job.QuoteError = null;

            var payload = QuoteRatesRequestBuilder.Build(job, batch.CountryCode, batch.VehicleSizeId, batch.RateAt, out var buildError);
            if (payload == null)
            {
                job.QuoteError = buildError;
            }
            else
            {
                using var call = CancellationTokenSource.CreateLinkedTokenSource(ct);
                call.CancelAfter(PerCallTimeout);
                var (offered, error) = await rates.GetRatesAsync(token, payload, call.Token);
                var chosen = offered.FirstOrDefault(r => r.SpeedId == batch.SpeedId);
                if (chosen != null)
                {
                    job.QuotedAmount = chosen.Amount;
                    job.QuotedSpeedId = chosen.SpeedId;
                }
                else
                {
                    job.QuoteError = error ?? "The chosen service is not available for this job";
                }
            }

            job.QuotedUtc = DateTime.UtcNow;
            await ctx.SaveChangesAsync(ct);
        }
        catch (OperationCanceledException) when (ct.IsCancellationRequested)
        {
            throw;
        }
        catch (OperationCanceledException)
        {
            // Only the per-call timeout cancels without the batch token.
            await MarkFailedAsync(batch, jobId, "The rating service timed out. Retry this job.", ct);
        }
        catch (Exception ex)
        {
            Log.Error(ex, "Quote job {JobId} failed unexpectedly", jobId);
            await MarkFailedAsync(batch, jobId, "Pricing failed unexpectedly", ct);
        }
    }

    private async Task FailAllAsync(QuotePriceBatch batch, List<int> ids, string message, CancellationToken ct)
    {
        foreach (var id in ids) await MarkFailedAsync(batch, id, message, ct);
    }

    private async Task MarkFailedAsync(QuotePriceBatch batch, int jobId, string message, CancellationToken ct)
    {
        try
        {
            await using var ctx = contexts.CreateDbContextForTenant(batch.TenantId);
            var job = await ctx.TblQuoteJobs.FirstOrDefaultAsync(j => j.QuoteJobId == jobId, ct);
            if (job == null)
            {
                return;
            }

            job.QuotedAmount = null;
            job.QuotedSpeedId = null;
            job.QuoteError = message.Length <= 400 ? message : message[..400];
            job.QuotedUtc = DateTime.UtcNow;
            await ctx.SaveChangesAsync(ct);
        }
        catch (Exception ex)
        {
            Log.Error(ex, "Quote job {JobId}: could not record the failure", jobId);
        }
    }
}
