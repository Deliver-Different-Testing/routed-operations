using RoutedOperations.Core.Application.Services.MessageCentre;
using Serilog;

namespace RoutedOperations.Infrastructure;

/// <summary>
/// Refreshes Message Centre call status and reply outcomes in the background so
/// the page's GETs stay read-only. One scope per tenant pass; the tenant's
/// connection comes from the same factory the requests use, via the override
/// item on a stand-in HttpContext. Pods overlap safely: rows are claimed with a
/// SQL lease inside MessageCentreRefreshService.
/// </summary>
public class MessageCentreRefreshWorker(
    IServiceScopeFactory scopeFactory,
    MessageCentreTenantRegistry registry) : BackgroundService
{
    private static readonly TimeSpan Interval = TimeSpan.FromSeconds(30);

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        using var timer = new PeriodicTimer(Interval);
        while (await WaitAsync(timer, stoppingToken))
        {
            foreach (var tenantId in registry.Active())
            {
                if (stoppingToken.IsCancellationRequested)
                {
                    return;
                }

                await RefreshTenantAsync(tenantId, stoppingToken);
            }
        }
    }

    private static async Task<bool> WaitAsync(PeriodicTimer timer, CancellationToken ct)
    {
        try { return await timer.WaitForNextTickAsync(ct); }
        catch (OperationCanceledException) { return false; }
    }

    internal async Task RefreshTenantAsync(string tenantId, CancellationToken ct)
    {
        await using var scope = scopeFactory.CreateAsyncScope();
        var accessor = scope.ServiceProvider.GetRequiredService<IHttpContextAccessor>();
        var standIn = new DefaultHttpContext();
        standIn.Items[DynamicDespatchDbContextFactory.OverrideTenantIdItemsKey] = tenantId;
        accessor.HttpContext = standIn;
        try
        {
            var refresh = scope.ServiceProvider.GetRequiredService<MessageCentreRefreshService>();
            var n = await refresh.RefreshAsync(tenantId, ct);
            if (n > 0)
            {
                Log.Debug("Message Centre refreshed {Count} rows for tenant {TenantId}", n, tenantId);
            }
        }
        catch (OperationCanceledException) when (ct.IsCancellationRequested)
        {
        }
        catch (Exception ex)
        {
            Log.Warning(ex, "Message Centre refresh failed for tenant {TenantId}", tenantId);
        }
        finally
        {
            accessor.HttpContext = null;
        }
    }
}
