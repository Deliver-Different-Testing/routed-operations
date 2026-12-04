using Serilog;

namespace RoutedOperations.Core.Application.Services.Quote;

/// <summary>
/// Drains the pricing queue so the price endpoint can return straight away
/// (a 1,000-job set can outlast the load balancer's idle timeout). Batches run
/// one at a time; each gets its own DI scope.
/// </summary>
public class QuotePriceWorker(QuotePriceQueue queue, IServiceScopeFactory scopes) : BackgroundService
{
    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        try
        {
            await foreach (var batch in queue.ReadAllAsync(stoppingToken))
            {
                try
                {
                    using var scope = scopes.CreateScope();
                    await scope.ServiceProvider.GetRequiredService<QuotePriceProcessor>()
                        .ProcessAsync(batch, stoppingToken);
                }
                catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested) { }
                catch (Exception ex)
                {
                    Log.Error(ex, "Quote pricing batch {Set} failed", batch.QuoteSetCode);
                }
            }
        }
        catch (OperationCanceledException) { }
    }
}
