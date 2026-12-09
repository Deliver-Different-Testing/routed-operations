// After-hours roster (dbmigrationsv2 M1: fnAfterHoursRosterAt, fnJobDispatchBranch, TenantSettings). Hand-written so a
// re-scaffold of the context cannot drop it. Read only here: the roster is maintained in the Configurator Settings page.
//
// DEPLOY DEPENDENCY: the two functions must be on the tenant database before any query below runs. They are only
// queried when the AfterHoursRoster.Enabled switch is on and a row carries an after-hours charge.
using System.ComponentModel.DataAnnotations;
using System.ComponentModel.DataAnnotations.Schema;
using Microsoft.EntityFrameworkCore;

namespace RoutedOperations.Core.Domain;

/// <summary>One row of a tenant setting. Only the after-hours roster switch is read from it.</summary>
[Table("TenantSettings")]
public class TenantSetting
{
    [Key]
    public string SettingKey { get; set; } = "";

    public string? SettingValue { get; set; }
}

/// <summary>A row of dbo.fnAfterHoursRosterAt: who is rostered at a branch at a local time.</summary>
public class AfterHoursRosterRow
{
    public int? AfterHoursRosterId { get; set; }
    public int? SlotId { get; set; }
    public int? Mode { get; set; }
    public int? Position { get; set; }
    public int? CourierId { get; set; }
    public string? CourierMobile { get; set; }
}

public partial class DespatchContext
{
    public const string AfterHoursRosterSwitchKey = "AfterHoursRoster.Enabled";

    public virtual DbSet<TenantSetting> TenantSettings { get; set; }

    /// <summary>dbo.fnAfterHoursRosterAt(@BranchId, @LocalDateTime). A NULL branch matches the all-branches roster.</summary>
    public IQueryable<AfterHoursRosterRow> AfterHoursRosterAt(int? branchId, DateTime localDateTime) =>
        FromExpression(() => AfterHoursRosterAt(branchId, localDateTime));

    /// <summary>
    /// The roster at the branch a job from that suburb for that client dispatches from. The scalar function is composed
    /// inside the expression: passing JobDispatchBranch(...) as an argument would run it in C# and throw.
    /// </summary>
    public IQueryable<AfterHoursRosterRow> AfterHoursRosterForJob(int fromSuburbId, int clientId, DateTime localDateTime) =>
        FromExpression(() => AfterHoursRosterAt(JobDispatchBranch(fromSuburbId, clientId), localDateTime));

    /// <summary>dbo.fnJobDispatchBranch(@FromSuburbId, @ClientId): the branch a job from that suburb for that client dispatches from.</summary>
    [DbFunction("fnJobDispatchBranch", "dbo")]
    public static int? JobDispatchBranch(int fromSuburbId, int clientId) =>
        throw new NotSupportedException("Only translated to SQL by EF Core.");

    /// <summary>True when the tenant has switched the after-hours roster on (value 1, true or True; missing means off).</summary>
    public Task<bool> AfterHoursRosterEnabledAsync(CancellationToken ct = default) =>
        TenantSettings.AsNoTracking().AnyAsync(
            s => s.SettingKey == AfterHoursRosterSwitchKey && (s.SettingValue == "1" || s.SettingValue == "true" || s.SettingValue == "True"), ct);

    private static void ConfigureAfterHoursRoster(ModelBuilder modelBuilder)
    {
        modelBuilder.Entity<AfterHoursRosterRow>().HasNoKey().ToTable((string?)null);
        modelBuilder.HasDbFunction(typeof(DespatchContext).GetMethod(nameof(AfterHoursRosterAt), [typeof(int?), typeof(DateTime)])!)
            .HasName("fnAfterHoursRosterAt").HasSchema("dbo");
    }
}
