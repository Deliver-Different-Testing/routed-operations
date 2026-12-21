using Microsoft.EntityFrameworkCore;
using RoutedOperations.Core.Domain;

namespace RoutedOperations.Core.Application.Services.Branches;

/// <summary>
/// What a list call should send as @Branches. <see cref="Branches"/> NULL = no branch narrowing.
/// <see cref="NoRows"/> = the caller asked only for branches outside their claim: return an empty
/// result without calling the proc.
/// </summary>
public sealed record BranchFilter(string? Branches, bool NoRows)
{
    public static readonly BranchFilter None = new(null, false);
}

public interface IBranchFilterNormaliser
{
    Task<bool> IsEnabledAsync();

    Task<BranchFilter> NormaliseAsync(string? requestedBranchIds);
}

/// <summary>
/// Turns the branchIds a screen sends into the value the list procs get as @Branches:
/// gate OFF = NULL whatever was sent; unrestricted caller = the request as sent (cleaned to ints);
/// branch-limited caller = the request intersected with their claim, and a non-empty request with an
/// empty intersection returns no rows. An empty request is NULL for everyone (the existing branch
/// guard still narrows a limited caller's rows afterwards).
/// An unrestricted caller who selected every active branch (the whole visible list) also gets NULL, so
/// "Select all" keeps clients with no branch, exactly like selecting nothing.
/// </summary>
public class BranchFilterNormaliser(
    IBranchFilterGate gate,
    IBranchScopeGuard branchGuard,
    // Optional so callers built without it (tests) skip the "every branch selected" check.
    IDbContextFactory<DynamicDespatchDbContext>? contextFactory = null) : IBranchFilterNormaliser
{
    public Task<bool> IsEnabledAsync() => gate.IsEnabledAsync();

    public async Task<BranchFilter> NormaliseAsync(string? requestedBranchIds)
    {
        var enabled = await gate.IsEnabledAsync();
        IReadOnlyCollection<int>? visible = null;
        if (enabled && !branchGuard.IsRestricted && contextFactory is not null && Parse(requestedBranchIds).Count > 0)
        {
            await using var ctx = await contextFactory.CreateDbContextAsync();
            visible = await ctx.TblBranches.AsNoTracking().Where(b => b.Active).Select(b => b.BranchId).ToListAsync();
        }
        return Normalise(enabled, branchGuard.IsRestricted, branchGuard.BranchIds, requestedBranchIds, visible);
    }

    /// <param name="visible">Every active branch (the unrestricted caller's whole Branch list), or NULL when not known.</param>
    public static BranchFilter Normalise(bool enabled, bool restricted, IReadOnlyCollection<int> claim, string? requested,
        IReadOnlyCollection<int>? visible = null)
    {
        if (!enabled) return BranchFilter.None;
        var asked = Parse(requested);
        if (asked.Count == 0) return BranchFilter.None;
        if (restricted)
        {
            asked = [.. asked.Where(claim.Contains)];
            if (asked.Count == 0) return new BranchFilter(null, true);
        }
        else if (visible is { Count: > 0 } && visible.All(asked.Contains))
        {
            return BranchFilter.None;   // every branch selected = no narrowing (keeps clients with no branch)
        }
        return new BranchFilter(string.Join(",", asked), false);
    }

    public static List<int> Parse(string? csv) =>
        string.IsNullOrWhiteSpace(csv)
            ? []
            : [.. csv.Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries)
                .Select(s => int.TryParse(s, out var n) ? n : (int?)null)
                .Where(n => n is > 0)
                .Select(n => n!.Value)
                .Distinct()
                .Order()];
}
