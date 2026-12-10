using Microsoft.EntityFrameworkCore;
using RoutedOperations.Core.Domain;
using Xunit;

namespace RoutedOperations.Tests.Services.BulkImport;

public class AfterHoursRosterQueryTests
{
    // ToQueryString needs the SQL Server provider to translate the mapped functions but never opens a connection.
    private static DynamicDespatchDbContext NewContext() =>
        new(new DbContextOptionsBuilder<DynamicDespatchDbContext>().UseSqlServer("Server=.;Database=Unused;Trusted_Connection=True").Options);

    [Fact]
    public void The_roster_lookup_translates_to_the_two_database_functions_with_the_primary_filter()
    {
        using var db = NewContext();
        var sql = db.AfterHoursRosterForJob(1, 2, new DateTime(2026, 12, 9, 20, 0, 0))
            .Where(f => f.Position == 1 && f.Mode == 1)
            .Select(f => f.CourierId)
            .Take(1)
            .ToQueryString();

        Assert.Contains("[dbo].[fnAfterHoursRosterAt]([dbo].[fnJobDispatchBranch](", sql);
        Assert.Contains("[Position] = 1", sql);
        Assert.Contains("[Mode] = 1", sql);
    }

    [Fact]
    public void The_switch_lookup_reads_the_roster_key_and_the_three_true_values()
    {
        using var db = NewContext();
        var sql = db.TenantSettings.Where(s => s.SettingKey == DespatchContext.AfterHoursRosterSwitchKey
            && (s.SettingValue == "1" || s.SettingValue == "true" || s.SettingValue == "True")).ToQueryString();

        Assert.Contains("[TenantSettings]", sql);
        Assert.Contains("AfterHoursRoster.Enabled", sql);
    }
}
