using Microsoft.EntityFrameworkCore;
using RoutedOperations.Core.Domain;
using RoutedOperations.Core.Domain.Despatch;

namespace RoutedOperations.Core.Application.Services.Courier;

/// <summary>Values of tucAgents.AgentKind.</summary>
public static class AgentKinds
{
    public const string Agent = "Agent";
    public const string ClientDriver = "ClientDriver";
}

/// <summary>
/// Client Driver couriers (tucCourier.NpAgentId -> a tucAgents row with
/// AgentKind = 'ClientDriver') belong to a customer's own fleet and must never
/// be offered for, or written onto, tenant work. Type-7 users never reach
/// Routed Ops (NpScopeResolver), so every caller here is tenant-side.
/// </summary>
public static class CourierCandidateFilter
{
    public const string RefusalMessage = "Client driver can't take tenant work";

    /// <summary>Drops Client Driver couriers. Subquery, so no navigation is needed.</summary>
    public static IQueryable<TucCourier> ExcludeClientDrivers(this IQueryable<TucCourier> q, DespatchContext ctx) =>
        q.Where(c => !ctx.TucAgents.Any(a => a.UcagId == c.NpAgentId && a.AgentKind == AgentKinds.ClientDriver));

    /// <summary>True when the courier belongs to a Client Driver account.</summary>
    public static Task<bool> IsClientDriverCourierAsync(this DespatchContext ctx, int courierId, CancellationToken ct = default) =>
        ctx.TucCouriers.AsNoTracking()
            .Where(c => c.UccrId == courierId)
            .AnyAsync(c => ctx.TucAgents.Any(a => a.UcagId == c.NpAgentId && a.AgentKind == AgentKinds.ClientDriver), ct);

    /// <summary>tucClient.ClientTypeId for a Client Driver account.</summary>
    public const int ClientDriverClientType = 7;

    /// <summary>The agent whose couriers this client may book onto its own work: the client's
    /// NpAgentId when it is a Client Driver account (type 7), otherwise null.</summary>
    public static Task<int?> OwnClientDriverAgentIdAsync(this DespatchContext ctx, int clientId, CancellationToken ct = default) =>
        ctx.TucClients.AsNoTracking()
            .Where(c => c.UcclId == clientId && c.ClientTypeId == ClientDriverClientType)
            .Select(c => c.NpAgentId)
            .FirstOrDefaultAsync(ct);

    /// <summary>Couriers that may take work for a client: anyone not a Client Driver, plus the
    /// client's own Client Drivers when <paramref name="ownAgentId"/> is set (type-7 import).</summary>
    public static IQueryable<TucCourier> AllowedForClient(this IQueryable<TucCourier> q, DespatchContext ctx, int? ownAgentId) =>
        q.Where(c => (ownAgentId != null && c.NpAgentId == ownAgentId)
            || !ctx.TucAgents.Any(a => a.UcagId == c.NpAgentId && a.AgentKind == AgentKinds.ClientDriver));

    /// <summary>True when the courier is a Client Driver that may not take this client's work.</summary>
    public static async Task<bool> IsRefusedForClientAsync(this DespatchContext ctx, int clientId, int courierId, CancellationToken ct = default)
    {
        if (!await ctx.IsClientDriverCourierAsync(courierId, ct))
        {
            return false;
        }

        var own = await ctx.OwnClientDriverAgentIdAsync(clientId, ct);
        return !await ctx.TucCouriers.AsNoTracking().Where(c => c.UccrId == courierId).AllowedForClient(ctx, own).AnyAsync(ct);
    }

    /// <summary>Courier codes (trimmed, upper-cased) that match only Client Driver couriers this
    /// client may not use. A code shared with an allowed courier is not refused; callers resolve
    /// it through <see cref="AllowedForClient"/>.</summary>
    public static async Task<HashSet<string>> RefusedCourierCodesAsync(this DespatchContext ctx, int clientId, IEnumerable<string?> codes, CancellationToken ct = default)
    {
        var wanted = codes.Where(c => !string.IsNullOrWhiteSpace(c)).Select(c => c!.Trim().ToUpperInvariant()).Distinct().ToList();
        if (wanted.Count == 0)
        {
            return [];
        }

        var own = await ctx.OwnClientDriverAgentIdAsync(clientId, ct);
        var rows = await ctx.TucCouriers.AsNoTracking()
            .Where(c => c.Active && wanted.Contains(c.Code.ToUpper()))
            .Select(c => new
            {
                c.Code,
                Allowed = (own != null && c.NpAgentId == own)
                    || !ctx.TucAgents.Any(a => a.UcagId == c.NpAgentId && a.AgentKind == AgentKinds.ClientDriver)
            })
            .ToListAsync(ct);
        return
        [
            .. rows.GroupBy(r => r.Code.Trim().ToUpperInvariant())
                .Where(g => g.All(r => !r.Allowed))
                .Select(g => g.Key)
        ];
    }

    /// <summary>Subset of <paramref name="courierIds"/> that are Client Driver couriers.</summary>
    public static async Task<HashSet<int>> ClientDriverCourierIdsAsync(this DespatchContext ctx, IEnumerable<int> courierIds, CancellationToken ct = default)
    {
        var ids = courierIds.Distinct().ToList();
        if (ids.Count == 0)
        {
            return [];
        }

        var hits = await ctx.TucCouriers.AsNoTracking()
            .Where(c => ids.Contains(c.UccrId))
            .Where(c => ctx.TucAgents.Any(a => a.UcagId == c.NpAgentId && a.AgentKind == AgentKinds.ClientDriver))
            .Select(c => c.UccrId)
            .ToListAsync(ct);
        return [.. hits];
    }
}
