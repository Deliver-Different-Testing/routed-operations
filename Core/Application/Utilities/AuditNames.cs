using Microsoft.EntityFrameworkCore;
using RoutedOperations.Core.Domain;

namespace RoutedOperations.Core.Application.Utilities;

/// <summary>
/// Names for the ModifiedBy / CreatedBy ContactIDs on schedules, bundles and
/// zone groups (20261230120000). One query for a whole list, never one per
/// row. Name = first name + surname, falling back to UserName; a contact
/// with neither, or one that does not exist, is left out, so the caller's
/// lookup gives null and the screen shows the date without a name.
/// </summary>
public static class AuditNames
{
    public static async Task<Dictionary<int, string>> ResolveAsync(
        DespatchContext ctx, IEnumerable<int?> contactIds)
    {
        var ids = contactIds.Where(i => i is > 0).Select(i => i!.Value).Distinct().ToList();
        if (ids.Count == 0)
        {
            return [];
        }

        var rows = await ctx.TucClientContacts.AsNoTracking()
            .Where(c => ids.Contains(c.UcctId))
            .Select(c => new { c.UcctId, c.UcctFirstname, c.UcctSurname, c.UserName })
            .ToListAsync();

        var names = new Dictionary<int, string>();
        foreach (var r in rows)
        {
            var name = Display(r.UcctFirstname, r.UcctSurname, r.UserName);
            if (name != null)
            {
                names[r.UcctId] = name;
            }
        }

        return names;
    }

    public static string? Display(string? first, string? surname, string? userName)
    {
        var full = $"{first?.Trim()} {surname?.Trim()}".Trim();
        if (full.Length > 0)
        {
            return full;
        }

        var user = userName?.Trim();
        return string.IsNullOrEmpty(user) ? null : user;
    }

    public static string? Lookup(IReadOnlyDictionary<int, string> names, int? id) =>
        id is > 0 && names.TryGetValue(id.Value, out var n) ? n : null;
}
