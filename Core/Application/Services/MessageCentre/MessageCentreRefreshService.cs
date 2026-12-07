// Message Centre background refresh for one tenant: read open calls back from
// DFRNT Voice and read the first text reply as an outcome, and store both.
//
// Page GETs never write. Several pods may run this at once, so each row is
// claimed first with UPDATE ... OUTPUT under READPAST: a row another pod holds
// is skipped, and the claim expires so a crashed pod's rows are picked up
// again. Every write is conditional (still not cancelled, still no outcome),
// so a claim that expires mid-way and is retaken does no harm.
using System.Data;
using Microsoft.Data.SqlClient;
using Microsoft.EntityFrameworkCore;
using RoutedOperations.Core.Application.Services.RouteViewer;
using RoutedOperations.Core.Domain;
using RoutedOperations.Core.Domain.Despatch;

namespace RoutedOperations.Core.Application.Services.MessageCentre;

public class MessageCentreRefreshService(
    IDbContextFactory<DynamicDespatchDbContext> contextFactory,
    DfrntVoiceClient voice,
    ILogger<MessageCentreRefreshService> logger) : BaseService(contextFactory)
{
    public static readonly TimeSpan CallRecheck = TimeSpan.FromSeconds(30);
    private const int LeaseSeconds = 120;
    private const int CooldownSeconds = 30;
    private const int MaxPerRun = 50;
    private const int DaysBack = 3;
    private const int DaysAhead = 2;

    /// <summary>One pass for one tenant. Returns how many rows were refreshed.</summary>
    public async Task<int> RefreshAsync(string tenantId, CancellationToken ct = default)
    {
        var now = DateTime.UtcNow;
        var candidates = new List<MessageCentreService.RawNotification>();
        for (var d = -DaysBack; d <= DaysAhead; d++)
        {
            ct.ThrowIfCancellationRequested();
            var rows = await Context.Database
                .SqlQueryRaw<MessageCentreService.RawNotification>(
                    "EXEC dbo.RoMessageCentre_List @RunDate = @RunDate, @NotificationId = @NotificationId",
                    new SqlParameter("@RunDate", SqlDbType.Date) { Value = now.Date.AddDays(d) },
                    new SqlParameter("@NotificationId", SqlDbType.BigInt) { Value = DBNull.Value })
                .ToListAsync(ct);
            candidates.AddRange(rows.Where(r =>
                MessageCentreRules.NeedsCallRefresh(r.Channel, r.VoiceCallId, r.CancelledUtc, r.CallStatus, r.CallCheckedUtc, now, CallRecheck)
                || MessageCentreRules.NeedsReplyRead(r.Channel, r.ReplyCount, r.Outcome, r.OutcomeUtc, r.CancelledUtc, r.OutcomeBy)));
        }
        if (candidates.Count == 0)
        {
            return 0;
        }

        var owner = Guid.NewGuid();
        var claimed = await ClaimAsync([.. candidates.Take(MaxPerRun).Select(c => c.Id)], owner, ct);
        if (claimed.Count == 0)
        {
            return 0;
        }

        var mine = candidates.Where(c => claimed.Contains(c.Id)).ToList();
        try
        {
            await RefreshCallsAsync(tenantId,
                [.. mine.Where(r => r.Channel == RoMessageCentreNotification.ChannelCall)], ct);
            foreach (var r in mine.Where(r => r.Channel == RoMessageCentreNotification.ChannelSms))
                await ReadReplyOutcomeAsync(r.Id, ct);
        }
        finally
        {
            await ReleaseAsync(claimed, owner);
        }
        return mine.Count;
    }

    /// <summary>Take the rows no other pod holds (or whose claim has run out).</summary>
    private async Task<HashSet<long>> ClaimAsync(List<long> ids, Guid owner, CancellationToken ct)
    {
        var claimed = new HashSet<long>();
        if (ids.Count == 0)
        {
            return claimed;
        }

        var conn = Context.Database.GetDbConnection();
        await Context.Database.OpenConnectionAsync(ct);
        try
        {
            await using var cmd = conn.CreateCommand();
            var names = new List<string>();
            for (var i = 0; i < ids.Count; i++)
            {
                names.Add("@id" + i);
                cmd.Parameters.Add(new SqlParameter("@id" + i, SqlDbType.BigInt) { Value = ids[i] });
            }
            cmd.Parameters.Add(new SqlParameter("@owner", SqlDbType.UniqueIdentifier) { Value = owner });
            cmd.Parameters.Add(new SqlParameter("@secs", SqlDbType.Int) { Value = LeaseSeconds });
            cmd.CommandText =
                "UPDATE n SET RefreshLeaseOwner = @owner, RefreshLeaseUntilUtc = DATEADD(SECOND, @secs, SYSUTCDATETIME()) " +
                "OUTPUT inserted.Id " +
                "FROM dbo.RoMessageCentreNotification AS n WITH (ROWLOCK, UPDLOCK, READPAST) " +
                $"WHERE n.Id IN ({string.Join(",", names)}) AND n.CancelledUtc IS NULL " +
                "AND (n.RefreshLeaseUntilUtc IS NULL OR n.RefreshLeaseUntilUtc < SYSUTCDATETIME())";
            await using var reader = await cmd.ExecuteReaderAsync(ct);
            while (await reader.ReadAsync(ct)) claimed.Add(reader.GetInt64(0));
        }
        finally
        {
            await Context.Database.CloseConnectionAsync();
        }
        return claimed;
    }

    /// <summary>Give the claim back, with a short pause before the row is looked at again.</summary>
    private async Task ReleaseAsync(HashSet<long> ids, Guid owner)
    {
        try
        {
            var names = string.Join(",", ids.Select((_, i) => "@id" + i));
            var args = ids.Select((id, i) => (object)new SqlParameter("@id" + i, SqlDbType.BigInt) { Value = id })
                .Append(new SqlParameter("@owner", SqlDbType.UniqueIdentifier) { Value = owner })
                .Append(new SqlParameter("@secs", SqlDbType.Int) { Value = CooldownSeconds })
                .ToArray();
            await Context.Database.ExecuteSqlRawAsync(
                "UPDATE dbo.RoMessageCentreNotification SET RefreshLeaseOwner = NULL, " +
                "RefreshLeaseUntilUtc = DATEADD(SECOND, @secs, SYSUTCDATETIME()) " +
                $"WHERE Id IN ({names}) AND RefreshLeaseOwner = @owner", args);
        }
        catch (Exception ex)
        {
            // The claim simply runs out on its own.
            logger.LogWarning(ex, "Message Centre refresh could not release its claim on {Count} rows", ids.Count);
        }
    }

    private async Task RefreshCallsAsync(string tenantId, List<MessageCentreService.RawNotification> rows, CancellationToken ct)
    {
        if (rows.Count == 0)
        {
            return;
        }

        var calls = (await voice.GetManyAsync(tenantId, [.. rows.Select(r => r.VoiceCallId!).Distinct()]))
            .ToDictionary(c => c.Id);
        var now = DateTime.UtcNow;
        foreach (var r in rows)
        {
            if (!calls.TryGetValue(r.VoiceCallId!, out var c))
            {
                continue;
            }

            var id = r.Id;
            var status = c.Status;
            var result = c.Result;
            var reason = Trim(c.Reason, 300);
            var instructions = Trim(c.Instructions, 300);
            // A call cancelled while Voice was being asked stays cancelled.
            await Context.RoMessageCentreNotifications
                .Where(n => n.Id == id && n.CancelledUtc == null)
                .ExecuteUpdateAsync(s => s
                    .SetProperty(n => n.CallStatus, status)
                    .SetProperty(n => n.CallResult, result)
                    .SetProperty(n => n.CallReason, reason)
                    .SetProperty(n => n.CallInstructions, instructions)
                    .SetProperty(n => n.CallCheckedUtc, now), ct);
            var outcome = MessageCentreRules.OutcomeFromCall(c.Result);
            if (outcome != null)
            {
                await SetOutcomeIfNoneAsync(id, outcome, "DFRNT Voice call", ct);
            }
        }
    }

    private async Task ReadReplyOutcomeAsync(long id, CancellationToken ct)
    {
        var replies = await Context.Database
            .SqlQueryRaw<ReplyBody>("EXEC dbo.RoMessageCentre_Replies @NotificationId = @NotificationId",
                SpParam.Of("@NotificationId", id))
            .ToListAsync(ct);
        if (replies.Count == 0)
        {
            return;
        }

        // The first reply may be "who is this?"; the answer can be a later one. Take the first reply that
        // reads as a real outcome, else "Replied" for dispatch to read.
        var outcome = replies.Select(r => MessageCentreRules.OutcomeFromReply(r.Body))
            .FirstOrDefault(o => o != MessageCentreRules.RepliedOutcome) ?? MessageCentreRules.RepliedOutcome;
        await SetOutcomeIfNoneAsync(id, outcome, TextReplyBy, ct);
        if (outcome != MessageCentreRules.RepliedOutcome)
        {
            // A plain "Replied" stored earlier by this reader is only a placeholder: a later real answer replaces it.
            var now = DateTime.UtcNow;
            await Context.RoMessageCentreNotifications
                .Where(n => n.Id == id && n.CancelledUtc == null && n.Outcome == MessageCentreRules.RepliedOutcome && n.OutcomeBy == TextReplyBy)
                .ExecuteUpdateAsync(s => s
                    .SetProperty(n => n.Outcome, outcome)
                    .SetProperty(n => n.OutcomeUtc, now), ct);
        }
    }

    private const string TextReplyBy = "Text reply";

    private async Task SetOutcomeIfNoneAsync(long id, string outcome, string by, CancellationToken ct)
    {
        var now = DateTime.UtcNow;
        await Context.RoMessageCentreNotifications
            .Where(n => n.Id == id && n.CancelledUtc == null && n.OutcomeUtc == null && (n.Outcome == null || n.Outcome == ""))
            .ExecuteUpdateAsync(s => s
                .SetProperty(n => n.Outcome, outcome)
                .SetProperty(n => n.OutcomeBy, by)
                .SetProperty(n => n.OutcomeUtc, now), ct);
    }

    private static string? Trim(string? s, int max) => s == null ? null : s.Length <= max ? s : s[..max];

    private class ReplyBody
    {
        public int? MessageId { get; set; }
        public DateTime? ReceivedLocal { get; set; }
        public string? Source { get; set; }
        public string? Body { get; set; }
    }
}
