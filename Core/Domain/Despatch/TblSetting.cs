// System settings singleton. RunViewer legacy scaffold surfaced 100+
// columns; Route Viewer READS only the two AlertTemplate FKs that drive
// LabelService's default-template fallback when a tucJobType.LabelId is
// null. Everything else stays out of the entity so the migration surface
// is minimal and regens do not clobber unused fields.
//
// LabelService pattern:
//   templateId = tucJob.Speed -> tucJobType.LabelId
//                ?? tblSetting.DefaultJobLabelId (or DefaultBulkLabelId)
//                ?? first AlertTemplate of that TemplateType
#nullable disable
using System.ComponentModel.DataAnnotations;
using System.ComponentModel.DataAnnotations.Schema;

namespace RoutedOperations.Core.Domain.Despatch;

[Table("tblSetting")]
public partial class TblSetting
{
    [Key]
    public int SettingId { get; set; }

    public int? DefaultJobLabelId { get; set; }

    public int? DefaultBulkLabelId { get; set; }

    // 1 = Urgent's NZ rating path, 0 = the Excelerator path (US, AU). The booking page picks its rating engine from this
    // column, not from country (migration 20261102100000_AddUsesUrgentRatingToTblSetting, so it exists on every tenant).
    // Bulk AU pricing reads it so it never prices on a different engine from the booking page.
    public bool UsesUrgentRating { get; set; }

    // Branches: the placeholder courier split parents are parked on (it has no branch, so it would otherwise count as the
    // default branch's courier). BranchScopeGuard reads it so that courier never makes a job family visible. Despatchweb maps
    // the same column (SplitJobService / ScopeProvider), so it exists on every tenant.
    public int? ParentJobCourierId { get; set; }

    // Tenant Branding blob ({contrast, primary, secondary, textLight, textDark}), owned by the configurator's Branding page.
    // Read-only here: TenantAppearanceService hands it to the SPA so the shell takes the tenant's colours.
    public string AppearanceDefaultsJson { get; set; }

    [ForeignKey(nameof(DefaultJobLabelId))]
    public virtual AlertTemplate DefaultJobLabel { get; set; }

    [ForeignKey(nameof(DefaultBulkLabelId))]
    public virtual AlertTemplate DefaultBulkLabel { get; set; }
}
