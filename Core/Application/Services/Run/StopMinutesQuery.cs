using System.Data;
using Dapper;
using Microsoft.EntityFrameworkCore;
using RoutedOperations.Core.Domain;

namespace RoutedOperations.Core.Application.Services.Run;

/// <summary>
/// Part 3 / spec R1 and R3: the stop-minute inputs per bulk job, from one call
/// to dbo.RO_stpBulkJobStopMinutes (DBMigrationV2 20261223130100). The SP
/// re-runs UTL_fncJob_ExceleratorRate for each distinct input set, because
/// neither tblBulkJob nor PricingBreakdownBulk keeps the RateID / ExtraChargeID,
/// and reads the service's tucJobType.PickupStopMinutes / DeliveryStopMinutes
/// on the job's speed (not mapped on the RO TucJobType entity on purpose).
///
/// ExtraCharges has ONE WaitTimeIncluded column, applied to both pickup and
/// delivery by UTL_fncJob_ExtraRate, so the rate value covers both halves; the
/// service has one value per half, and its delivery value can be per piece.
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
        // Missing on a tenant still on an older proc: Dapper leaves them null,
        // so those jobs resolve as before (rate, else default; no per piece).
        public int? PickupStopMinutes { get; set; }
        public int? DeliveryStopMinutes { get; set; }
        public bool? DeliveryStopPerPiece { get; set; }
        public int? Quantity { get; set; }
    }

    /// <summary>
    /// BulkJobID -> the job's rate and service minutes, raw (NULL or 0 = not
    /// set; StopEtaCalculator.ResolveJobStopMinutes decides). A job with no row
    /// (no speed, unknown id) is absent. Empty on every provider other than SQL
    /// Server (EF InMemory and SQLite in tests).
    /// </summary>
    public static async Task<Dictionary<int, JobStopMinutes>> LoadAsync(DynamicDespatchDbContext context, IEnumerable<int> bulkJobIds)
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
        // The old proc could return a job twice; keep the first row with a
        // positive rate value, as before.
        return rows
            .GroupBy(r => r.BulkJobID)
            .ToDictionary(g => g.Key, g =>
            {
                var r = g.FirstOrDefault(x => x.WaitTimeIncluded is > 0) ?? g.First();
                return new JobStopMinutes(r.WaitTimeIncluded, r.PickupStopMinutes, r.DeliveryStopMinutes,
                    r.DeliveryStopPerPiece == true, r.Quantity);
            });
    }

    /// <summary>tblSetting.DefaultStopMinutes (NULL when unset or no settings row).</summary>
    public static Task<int?> TenantDefaultAsync(DynamicDespatchDbContext context)
        => context.TblSettings.AsNoTracking().Select(s => s.DefaultStopMinutes).FirstOrDefaultAsync();
}
