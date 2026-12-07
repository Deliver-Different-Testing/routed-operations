using Microsoft.EntityFrameworkCore;
using RoutedOperations.Core.Domain;
using RoutedOperations.Core.Domain.Despatch;

namespace RoutedOperations.Core.Application.Services.BoxLayout;

public record BoxLayoutDto(string Name, string LayoutJson, bool IsActive);

/// <summary>
/// A person's saved box layouts per page (movable, resizable panels). The save
/// replaces the whole set for the page: upsert what is sent, delete the rest.
/// </summary>
public class BoxLayoutService(IDbContextFactory<DynamicDespatchDbContext> contextFactory) : BaseService(contextFactory)
{
    public const int MaxLayoutsPerPage = 50;
    public const int MaxNameLength = 100;
    public const int MaxPageLength = 50;
    public const int MaxJsonLength = 100_000;

    public async Task<List<BoxLayoutDto>> GetAsync(int contactId, string page)
    {
        return await Context.StaffDispatchLayouts.AsNoTracking()
            .Where(l => l.ContactId == contactId && l.Page == page)
            .OrderBy(l => l.Name)
            .Select(l => new BoxLayoutDto(l.Name, l.LayoutJson, l.IsActive))
            .ToListAsync();
    }

    /// <summary>Null when the request is valid and saved, otherwise the reason it was refused.</summary>
    public async Task<string?> SaveAsync(int contactId, string page, IReadOnlyList<BoxLayoutDto> layouts)
    {
        var refusal = Validate(contactId, page, layouts);
        if (refusal != null)
        {
            return refusal;
        }

        var existing = await Context.StaffDispatchLayouts
            .Where(l => l.ContactId == contactId && l.Page == page)
            .ToListAsync();
        var now = DateTime.UtcNow;
        // Only one layout can be the last used one on a page.
        var activeName = layouts.FirstOrDefault(l => l.IsActive)?.Name;

        foreach (var row in existing.Where(r => layouts.All(l => l.Name != r.Name)))
            Context.StaffDispatchLayouts.Remove(row);

        foreach (var dto in layouts)
        {
            var row = existing.FirstOrDefault(r => r.Name == dto.Name);
            if (row == null)
            {
                row = new StaffDispatchLayout
                {
                    Id = Guid.NewGuid(),
                    ContactId = contactId,
                    Page = page,
                    Name = dto.Name,
                    CreatedUtc = now
                };
                Context.StaffDispatchLayouts.Add(row);
            }
            row.LayoutJson = dto.LayoutJson;
            row.IsActive = dto.Name == activeName;
            row.LastModifiedUtc = now;
        }

        await Context.SaveChangesAsync();
        return null;
    }

    private static string? Validate(int contactId, string page, IReadOnlyList<BoxLayoutDto> layouts)
    {
        if (contactId <= 0)
        {
            return "Could not tell who you are.";
        }

        if (string.IsNullOrWhiteSpace(page) || page.Length > MaxPageLength)
        {
            return "Page is required.";
        }

        if (layouts.Count > MaxLayoutsPerPage)
        {
            return $"At most {MaxLayoutsPerPage} layouts per page.";
        }

        if (layouts.Any(l => string.IsNullOrWhiteSpace(l.Name) || l.Name.Length > MaxNameLength))
        {
            return "Every layout needs a name of up to 100 characters.";
        }

        if (layouts.Select(l => l.Name).Distinct().Count() != layouts.Count)
        {
            return "Layout names must be unique.";
        }

        if (layouts.Any(l => string.IsNullOrWhiteSpace(l.LayoutJson) || l.LayoutJson.Length > MaxJsonLength))
        {
            return "Layout data is missing or too large.";
        }

        return null;
    }
}
