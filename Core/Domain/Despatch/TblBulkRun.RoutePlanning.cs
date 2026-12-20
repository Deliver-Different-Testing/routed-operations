// Route planning partial (card kevin-route-builder-gps-print-2026-12-18).
// Column added by DBMigrationV2 20261221100000_RoutePlanningColumns.
#nullable disable

using System.ComponentModel.DataAnnotations.Schema;

namespace RoutedOperations.Core.Domain.Despatch;

public partial class TblBulkRun
{
    /// <summary>
    /// Part 3 depot departure, tenant local. NULL = derive (earliest ready /
    /// book time on the run, else 07:00). Kept apart from DespatchDateTime,
    /// which drives Job_stpPush_AutoBookRun.
    /// </summary>
    [Column("PlannedStartTime", TypeName = "time(0)")]
    public TimeSpan? PlannedStartTime { get; set; }
}
