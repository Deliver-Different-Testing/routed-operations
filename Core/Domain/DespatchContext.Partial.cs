// Hand-maintained partial for entities NOT in the EF Power Tools whitelist.
// New entities Route Viewer (or any future module) needs go here so a Power
// Tools regen of DespatchContext.cs cannot clobber them.
//
// Convention documented in RoutedOperations-standards.md B.6.1:
//   - Base scaffold entities + relationships -> DespatchContext.cs (auto-generated).
//   - Entities NOT in the efpt whitelist -> here (DespatchContext.Partial.cs).
//   - Runtime overrides + Route-Viewer-only fluent config -> DynamicDespatchDbContext.OnModelCreating.
//
// Existing hand-authored entities on DespatchContext.cs itself (TucAgent,
// Routes, ZipPolygon, BulkRunPolygon*, DispatchRouteRoster, TblQuoteJob/Run)
// pre-date this file and stay in place; new hand-authored entities are added
// here from 2026-08-07 onward.
using Microsoft.EntityFrameworkCore;
using RoutedOperations.Core.Domain.Despatch;

namespace RoutedOperations.Core.Domain;

public partial class DespatchContext
{
    // Branches programme (B2): read only, queried for branch-limited users. See BranchColumns.cs.
    public virtual DbSet<TblBranch> TblBranches { get; set; }

    // Route Viewer P0 additions (2026-08-07). Consumed by LabelService
    // template resolution + CS module event list. Read-side only in P0;
    // P7/P12 add write paths via RVW_stpCreateBulkEvent + RVW_stpCloseEvent.
    public virtual DbSet<AlertTemplate> AlertTemplates { get; set; }
    public virtual DbSet<AlertTemplatePageSize> AlertTemplatePageSizes { get; set; }
    public virtual DbSet<TblSetting> TblSettings { get; set; }
    public virtual DbSet<TblBulkEvent> TblBulkEvents { get; set; }

    // Recurring Routes port (2026-08-12). Backs the Linehaul Roster tab's
    // Run x Day driver grid. Table + all indexes pre-existing in Despatch
    // (verified via MCP on both DFRNT_SEED_CR + Despatch_Urgent_Staging).
    // FK + filtered-unique-index config lives in
    // DynamicDespatchDbContext.OnModelCreating.
    public virtual DbSet<DispatchLinehaulRunRoster> DispatchLinehaulRunRosters { get; set; }

    // tucJobTypeGrouping: parent group each speed rolls up under. Read-only
    // reference data; used by the Recurring Routes Linehaul port to detect
    // "flight-grouped" speeds without hard-coding numeric GroupingId values.
    public virtual DbSet<TucJobTypeGrouping> TucJobTypeGroupings { get; set; }

    // tblClearListArea: driver location lists, read-only reference data for
    // the zone group form's Clear-List Area picker (12 Nov). Table
    // pre-existing on every tenant; RO adds no schema.
    public virtual DbSet<TblClearListArea> TblClearListAreas { get; set; }

    // Message Centre (2 Dec 2026): one row per text / email / DFRNT Voice call
    // to a receiver. Table + procs from dbmigrationsv2
    // 20261202140100_RoutedOpsMessageCentreTables.
    public virtual DbSet<RoMessageCentreNotification> RoMessageCentreNotifications { get; set; }

    // Movable / resizable panel layouts saved per person (3 Dec 2026). Table from
    // dbmigrationsv2 20261203110000_StaffDispatchLayoutContactOwner (shared with DespatchWeb).
    public virtual DbSet<StaffDispatchLayout> StaffDispatchLayouts { get; set; }

    // Per-staff key/value preferences (shared with DespatchWeb). Table from dbmigrationsv2 20260914091500_AddStaffPreference.
    public virtual DbSet<StaffPreference> StaffPreferences { get; set; }

    // Tenant feature flags (Configurator-owned, read only here). Route Viewer Branch filter gate reads
    // ConfigKey 'RouteViewer.BranchFilter' (21 Dec 2026). SELECT grant: dbmigrationsv2 20261221160400.
    public virtual DbSet<AppConfig> AppConfigs { get; set; }
}
