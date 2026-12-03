using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Net.Http;
using System.Threading;
using System.Threading.Tasks;
using RoutedOperations.Core.Application.Services.AiAssistant;

namespace RoutedOperations.Tests.Services.AiAssistant;

public class CspKnowledgeCircuitTests
{
    private readonly ManualClock _clock = new();

    [Fact]
    public void StartsClosed()
    {
        Assert.False(new CspKnowledgeCircuit(_clock).IsOpen);
    }

    [Fact]
    public void PermanentFailure_OpensImmediately_UntilBreakElapses()
    {
        var circuit = new CspKnowledgeCircuit(_clock);

        circuit.RecordFailure("404", permanent: true);

        Assert.True(circuit.IsOpen);
        _clock.Advance(CspKnowledgeCircuit.PermanentBreak - TimeSpan.FromSeconds(1));
        Assert.True(circuit.IsOpen);
        _clock.Advance(TimeSpan.FromSeconds(2));
        Assert.False(circuit.IsOpen);
    }

    [Fact]
    public void TransientFailures_OpenOnlyAtThreshold()
    {
        var circuit = new CspKnowledgeCircuit(_clock);

        for (var i = 0; i < CspKnowledgeCircuit.TransientFailureThreshold - 1; i++)
        {
            circuit.RecordFailure("timeout", permanent: false);
        }

        Assert.False(circuit.IsOpen);
        circuit.RecordFailure("timeout", permanent: false);
        Assert.True(circuit.IsOpen);
        _clock.Advance(CspKnowledgeCircuit.TransientBreak + TimeSpan.FromSeconds(1));
        Assert.False(circuit.IsOpen);
    }

    [Fact]
    public void FailedProbeAfterBreak_ReopensAtOnce()
    {
        var circuit = new CspKnowledgeCircuit(_clock);
        for (var i = 0; i < CspKnowledgeCircuit.TransientFailureThreshold; i++)
        {
            circuit.RecordFailure("timeout", permanent: false);
        }

        _clock.Advance(CspKnowledgeCircuit.TransientBreak + TimeSpan.FromSeconds(1));
        circuit.RecordFailure("timeout", permanent: false);

        Assert.True(circuit.IsOpen);
    }

    [Fact]
    public void Success_ResetsTheFailureCount()
    {
        var circuit = new CspKnowledgeCircuit(_clock);
        circuit.RecordFailure("timeout", permanent: false);
        circuit.RecordFailure("timeout", permanent: false);

        circuit.RecordSuccess();
        circuit.RecordFailure("timeout", permanent: false);

        Assert.False(circuit.IsOpen);
    }

    private sealed class ManualClock : TimeProvider
    {
        private DateTimeOffset _now = new(2026, 1, 1, 0, 0, 0, TimeSpan.Zero);

        public override DateTimeOffset GetUtcNow() => _now;

        public void Advance(TimeSpan by) => _now += by;
    }
}
