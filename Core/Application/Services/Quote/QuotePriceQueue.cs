using System.Threading.Channels;
using RoutedOperations.Core.Application.Utilities;

namespace RoutedOperations.Core.Application.Services.Quote;

/// <summary>
/// One pricing run. Everything the worker needs is captured while the request
/// is alive: the worker has no HttpContext, so the tenant, the client token
/// claims and the country code travel with the batch.
/// </summary>
public record QuotePriceBatch(
    string TenantId,
    string QuoteSetCode,
    DfApiTokenClaims TokenClaims,
    string CountryCode,
    int SpeedId,
    int? VehicleSizeId,
    DateTime RateAt);

/// <summary>Bounded in-process queue between the price endpoint and the worker.</summary>
public class QuotePriceQueue
{
    private readonly Channel<QuotePriceBatch> _channel =
        Channel.CreateBounded<QuotePriceBatch>(new BoundedChannelOptions(50)
        {
            FullMode = BoundedChannelFullMode.Wait,
            SingleReader = true,
        });

    /// <summary>False when the queue is full (the caller reports "busy").</summary>
    public bool TryEnqueue(QuotePriceBatch batch) => _channel.Writer.TryWrite(batch);

    public IAsyncEnumerable<QuotePriceBatch> ReadAllAsync(CancellationToken ct) =>
        _channel.Reader.ReadAllAsync(ct);
}
