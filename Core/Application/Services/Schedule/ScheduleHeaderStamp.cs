using System.Security.Claims;
using Microsoft.EntityFrameworkCore;
using RoutedOperations.Core.Domain;

namespace RoutedOperations.Core.Application.Services.Schedule;

/// <summary>
/// Who last changed a schedule (tblBulkRunScheduleHeader.UpdatedUtc /
/// UpdatedBy, migration 20261230110000_ScheduleHeaderUpdatedAudit).
///
/// The stamp is a set-based UPDATE with no rowversion predicate, so a write
/// that only touches child rows (client links, overrides) does not start
/// failing the header's optimistic-concurrency check: two operators attaching
/// different clients at the same moment both still succeed, the second one
/// waits on the first one's row lock. It bumps OverridesVersion, so it must be
/// the LAST write of a request that holds a tracked header.
/// </summary>
public static class ScheduleHeaderStamp
{
    public const string Fallback = "RoutedOps";
    public const int MaxUserLength = 100;

    /// <summary>
    /// The signed-in user: Identity.Name (the Hub puts the email there),
    /// trimmed and cut to the 100-character column. "RoutedOps" when there is
    /// none (background calls, tests).
    /// </summary>
    public static string UserName(ClaimsPrincipal? user)
    {
        var name = user?.Identity?.Name?.Trim();
        if (string.IsNullOrEmpty(name))
        {
            return Fallback;
        }

        return name.Length > MaxUserLength ? name[..MaxUserLength] : name;
    }

    /// <summary>UtcNow cut to whole seconds, the column is datetime2(0).</summary>
    public static DateTime NowUtc()
    {
        var now = DateTime.UtcNow;
        return new DateTime(now.Ticks - (now.Ticks % TimeSpan.TicksPerSecond), DateTimeKind.Utc);
    }

    /// <summary>
    /// Saves pending changes, then stamps <paramref name="scheduleIds"/>, in
    /// one transaction (opened here unless the caller already has one), so
    /// the change and the stamp commit together or not at all.
    /// </summary>
    public static async Task SaveAndStampAsync(
        DynamicDespatchDbContext ctx, IReadOnlyCollection<int> scheduleIds, string user, DateTime nowUtc)
    {
        var ownTx = ctx.Database.IsRelational() && ctx.Database.CurrentTransaction == null
            ? await ctx.Database.BeginTransactionAsync()
            : null;
        try
        {
            await ctx.SaveChangesAsync();
            await StampAsync(ctx, scheduleIds, user, nowUtc);
            if (ownTx != null)
            {
                await ownTx.CommitAsync();
            }
        }
        finally
        {
            if (ownTx != null)
            {
                await ownTx.DisposeAsync();
            }
        }
    }

    /// <summary>
    /// Stamps the headers only. The caller owns the transaction.
    /// </summary>
    public static async Task StampAsync(
        DynamicDespatchDbContext ctx, IReadOnlyCollection<int> scheduleIds, string user, DateTime nowUtc)
    {
        if (scheduleIds.Count == 0)
        {
            return;
        }

        if (ctx.Database.IsRelational())
        {
            await ctx.BulkRunScheduleHeaders
                .Where(h => scheduleIds.Contains(h.ScheduleId))
                .ExecuteUpdateAsync(s => s
                    .SetProperty(h => h.UpdatedUtc, nowUtc)
                    .SetProperty(h => h.UpdatedBy, user));
            // Keep any tracked copy in step so the response shows the stamp
            // and a later read in the same request does not see stale values.
            foreach (var entry in ctx.ChangeTracker.Entries<Domain.Despatch.BulkRunScheduleHeader>()
                         .Where(e => scheduleIds.Contains(e.Entity.ScheduleId)))
            {
                entry.Property(h => h.UpdatedUtc).OriginalValue = nowUtc;
                entry.Property(h => h.UpdatedUtc).CurrentValue = nowUtc;
                entry.Property(h => h.UpdatedBy).OriginalValue = user;
                entry.Property(h => h.UpdatedBy).CurrentValue = user;
            }

            return;
        }

        // InMemory provider (unit tests): no ExecuteUpdate.
        var headers = await ctx.BulkRunScheduleHeaders
            .Where(h => scheduleIds.Contains(h.ScheduleId))
            .ToListAsync();
        foreach (var h in headers)
        {
            h.UpdatedUtc = nowUtc;
            h.UpdatedBy = user;
        }

        await ctx.SaveChangesAsync();
    }
}
