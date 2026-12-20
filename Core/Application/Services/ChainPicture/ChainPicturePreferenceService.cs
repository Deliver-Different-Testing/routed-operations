using Microsoft.EntityFrameworkCore;
using RoutedOperations.Core.Domain;
using RoutedOperations.Core.Domain.Despatch;

namespace RoutedOperations.Core.Application.Services.ChainPicture;

/// <summary>
/// Whether the signed-in staff member wants the route picture above the schedule editor. Kept in the shared
/// StaffPreference store under <see cref="Key"/>. A contact with no staff record has no row to read or
/// write: it reads as off and a save is refused, never falling back to a shared value.
/// </summary>
public class ChainPicturePreferenceService(IDbContextFactory<DynamicDespatchDbContext> contextFactory) : BaseService(contextFactory)
{
    public const string Key = "ScheduleChainPicture";

    public async Task<bool> GetAsync(int contactId)
    {
        var staffId = await StaffIdOfAsync(contactId);
        if (staffId is null)
        {
            return false;
        }

        var json = await Context.StaffPreferences.AsNoTracking()
            .Where(p => p.StaffId == staffId && p.PreferenceKey == Key)
            .Select(p => p.PreferenceJson)
            .FirstOrDefaultAsync();
        return json == "true";
    }

    /// <summary>False when the contact has no staff record, so nothing was saved.</summary>
    public async Task<bool> SetAsync(int contactId, bool enabled)
    {
        var staffId = await StaffIdOfAsync(contactId);
        if (staffId is null)
        {
            return false;
        }

        var json = enabled ? "true" : "false";
        var row = await Context.StaffPreferences.FirstOrDefaultAsync(p => p.StaffId == staffId && p.PreferenceKey == Key);
        if (row is null)
        {
            var now = DateTime.UtcNow;
            Context.StaffPreferences.Add(new StaffPreference
            {
                Id = Guid.NewGuid(), StaffId = staffId.Value, PreferenceKey = Key, PreferenceJson = json,
                CreatedUtc = now, LastModifiedUtc = now,
            });
        }
        else
        {
            row.PreferenceJson = json;
            row.LastModifiedUtc = DateTime.UtcNow;
        }

        await Context.SaveChangesAsync();
        return true;
    }

    private Task<int?> StaffIdOfAsync(int contactId) =>
        Context.TucClientContacts.AsNoTracking()
            .Where(c => c.UcctId == contactId)
            .Select(c => c.StaffId)
            .FirstOrDefaultAsync();
}
