using System.Data;
using Dapper;
using Microsoft.EntityFrameworkCore;
using RoutedOperations.Core.Domain;

namespace RoutedOperations.Core.Application.Services.Run;

/// <summary>
/// Part 3 / spec R1 (rev 6): the rate's extra-charge WaitTimeIncluded per bulk
/// job, from dbo.RO_stpBulkJobStopMinutes (DBMigrationV2 20261221100300). The
/// SP re-runs UTL_fncJob_ExceleratorRate for each distinct input set, because
/// neither tblBulkJob nor PricingBreakdownBulk keeps the RateID / ExtraChargeID.
///
/// ExtraCharges has ONE WaitTimeIncluded column, applied to both pickup and
/// delivery by UTL_fncJob_ExtraRate, so one number comes back per job and
/// callers use it for both halves.
///
/// Shared by JobService (DTO fields) and RunEtaService (ETA arithmetic) so
/// the list and the estimate never disagree.
/// </summary>
public static class StopMinutesQuery
{
    private sealed class Row
    {
        public int BulkJobID { get; set; }
        public int? ExtraChargeID { get; set; }
        public int? WaitTimeIncluded { get; set; }
    }

    /// <summary>
    /// BulkJobID -> WaitTimeIncluded (only jobs whose rate has an extra charge
    /// with a positive value). Empty on every provider other than SQL Server
    /// (EF InMemory and SQLite in tests).
    /// </summary>
    public static async Task<Dictionary<int, int>> LoadAsync(DynamicDespatchDbContext context, IEnumerable<int> bulkJobIds)
    {
        var ids = bulkJobIds.Distinct().ToList();
        // ProviderName rather than IsRelational(): SQLite is relational too
        // but cannot run a stored procedure (same pattern as RunService).
        var isSqlServer = context.Database.ProviderName?
            .Contains("SqlServer", StringComparison.OrdinalIgnoreCase) == true;
        if (ids.Count == 0 || !isSqlServer)
        {
            return [];
        }

        var rows = await context.Database.GetDbConnection().QueryAsync<Row>(
            "dbo.RO_stpBulkJobStopMinutes",
            new { BulkJobIDs = string.Join(",", ids) },
            commandType: CommandType.StoredProcedure);
        return rows
            .Where(r => r.WaitTimeIncluded is > 0)
            .GroupBy(r => r.BulkJobID)
            .ToDictionary(g => g.Key, g => g.First().WaitTimeIncluded!.Value);
    }

    /// <summary>tblSetting.DefaultStopMinutes (NULL when unset or no settings row).</summary>
    public static Task<int?> TenantDefaultAsync(DynamicDespatchDbContext context)
        => context.TblSettings.AsNoTracking().Select(s => s.DefaultStopMinutes).FirstOrDefaultAsync();
}
