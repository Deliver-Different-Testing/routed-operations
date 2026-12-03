using System;
using System.Threading;
using Serilog;

namespace RoutedOperations.Core.Application.Services.AiAssistant;

public sealed class CspKnowledgeCircuit(TimeProvider? timeProvider = null)
{
    public const int TransientFailureThreshold = 3;
    public static readonly TimeSpan TransientBreak = TimeSpan.FromSeconds(30);
    public static readonly TimeSpan PermanentBreak = TimeSpan.FromMinutes(5);

    private readonly TimeProvider _time = timeProvider ?? TimeProvider.System;
    private readonly Lock _gate = new();
    private int _consecutiveFailures;
    private DateTimeOffset _openUntil = DateTimeOffset.MinValue;

    public bool IsOpen
    {
        get
        {
            lock (_gate)
            {
                return _time.GetUtcNow() < _openUntil;
            }
        }
    }

    public void RecordSuccess()
    {
        lock (_gate)
        {
            _consecutiveFailures = 0;
            _openUntil = DateTimeOffset.MinValue;
        }
    }

    /// <summary>
    /// A failure that will not clear by retrying (no API at that address, bad key) opens the circuit at once;
    /// a transient one opens it after repeated failures, and a probe that fails after the break reopens it.
    /// The warning is logged when the circuit opens, so a dead CSP costs one line per break rather than one per message.
    /// </summary>
    public void RecordFailure(string reason, bool permanent)
    {
        TimeSpan? opened = null;
        lock (_gate)
        {
            _consecutiveFailures++;
            if (permanent || _consecutiveFailures >= TransientFailureThreshold)
            {
                opened = permanent ? PermanentBreak : TransientBreak;
                _openUntil = _time.GetUtcNow() + opened.Value;
            }
        }

        if (opened is { } span)
        {
            Log.Warning("CSP knowledge base unavailable ({Reason}); skipping it for {Seconds}s", reason, (int)span.TotalSeconds);
        }
        else
        {
            Log.Debug("CSP knowledge base call failed ({Reason})", reason);
        }
    }
}
