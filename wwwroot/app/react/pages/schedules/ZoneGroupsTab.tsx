import { useEffect, useState } from 'react';
import { useToast } from '../../context/ToastContext';
import { useConfirm } from '../../context/ConfirmContext';
import { useAuth } from '../../context/AuthContext';
import { depotLabel, postcodeGroupLabel, postcodePluralLabel, tenantHasZoneGroups } from '../../lib/tenantLabels';
import { depotOptions, hasInactiveDepot, INACTIVE_DEPOT_MESSAGE } from '../../lib/depotOptions';
import { depotSettingsUrl, driverLocationListUrl } from '../../lib/settingsLinks';
import {
  territoryService,
  postcodeGroupScope,
  type TerritoryBootstrap,
  type PostcodeGroup,
  type ZoneNameRow,
  type ZoneGroupRow,
  type ClearListArea,
  type PostcodeGroupUpsertBody,
  type PostcodeGroupDuplicateBody,
  type ZoneNameUpsertBody,
  type ZoneGroupUpsertBody,
  type ZoneZipPasteResult,
} from '../../services/territoryService';
import { RowActionsMenu } from '../../components/tenant/RowActionsMenu';
import { Modal } from '../../components/common/Modal';
import { Button } from '../../components/common/Button';
import { StatusBadge } from '../../components/common/StatusBadge';
import { DataTable, type DataTableColumn } from '../../components/common/DataTable';
import { BindPolygonsModal } from '../../components/territory/BindPolygonsModal';
import { PostcodeGroupDetailModal, type ScheduleSide } from '../../components/territory/PostcodeGroupDetailModal';
import { TextInput } from '@mantine/core';

// Zone Groups tab. Three sub-grids. Same shell as SchedulesTab /
// ZonesTab: white rounded-xl container, surface-cream header row,
// kebab-menu row actions, cyan pill "Add" buttons.

export function ZoneGroupsTab({ onOpenSchedule }: {
  /** Z7: open a schedule listed in the group detail. Schedules NEW passes
   *  its base-edit opener; the legacy Schedules page passes nothing. */
  onOpenSchedule?: (scheduleId: number) => void;
} = {}) {
  const toast = useToast();
  const askConfirm = useConfirm();
  const user = useAuth();
  const tenantIsUs = user.isUsTenant;
  // Tenant-aware labels. "Postcode Group" (NZ) vs "Zip Group" (US),
  // "Depot" (NZ) vs "Location" (US). US Zone Groups + Zone Names are
  // US-only concepts so their labels don't switch.
  const groupPlural = postcodeGroupLabel(tenantIsUs, true);
  const groupSingular = postcodeGroupLabel(tenantIsUs, false);
  const depotSingular = depotLabel(tenantIsUs, false);
  // Zone Groups + Zone Names: US and AU (CountryCode claim). NZ has neither
  // and keeps the Rating Zones section instead.
  const hasZoneGroups = tenantHasZoneGroups(user.countryCode);
  const zonePrefix = tenantIsUs ? 'US ' : '';
  const [bootstrap, setBootstrap] = useState<TerritoryBootstrap | null>(null);
  const [loading, setLoading] = useState(false);
  // Non-US tenants (NZ/AU) rate by ZoneName too (Settings > Pricing > Zone
  // Rates), but the bootstrap only carries zone names for US. Fetched
  // separately so the bootstrap shape, and the US-only screens that read it,
  // stay as they are. Used only to bind polygons to a rating zone.
  const [ratingZoneNames, setRatingZoneNames] = useState<ZoneNameRow[]>([]);
  // Driver location lists (tblClearListArea) a zone group can point at. Loaded
  // with the tab so the grid can show "code - name" instead of a bare id.
  const [clearListAreas, setClearListAreas] = useState<ClearListArea[]>([]);

  const [editingPg, setEditingPg] = useState<PostcodeGroup | 'new' | null>(null);
  // Z1: name / depot / client search over the loaded group list. The list is
  // already fully loaded by the territory bootstrap, so this stays client-side.
  const [pgSearch, setPgSearch] = useState('');
  const [duplicatingPg, setDuplicatingPg] = useState<PostcodeGroup | null>(null);
  const [editingZn, setEditingZn] = useState<ZoneNameRow | 'new' | null>(null);
  const [editingZg, setEditingZg] = useState<ZoneGroupRow | 'new' | null>(null);
  // Bulk ZIP add. The Zones tab adds one per request, which is 602 form
  // submissions for Cheetah's Hub Group file (US coverage spec 5.3).
  const [pastingZips, setPastingZips] = useState<ZoneNameRow | null>(null);
  // Row click opens the DETAIL view; the small identity editor stays on
  // the kebab menu. Clicking a row used to open the 3-field editor, which
  // told an operator nothing about what the group was actually doing.
  //
  // `side` carries which number was clicked, so a Delivery count opens the
  // delivery list and a Pickup count opens the pickup list (Steve, 22 Oct:
  // "the count and the list agree"). Clicking the row itself shows both.
  const [detailPg, setDetailPg] = useState<{ id: number; side: ScheduleSide } | null>(null);
  const openDetail = (id: number, side: ScheduleSide = 'all') => setDetailPg({ id, side });

  const [bindingTarget, setBindingTarget] = useState<
    | { kind: 'zoneName'; id: number; label: string }
    | { kind: 'postcodeGroup'; id: number; label: string }
    | null
  >(null);

  const load = async () => {
    setLoading(true);
    try {
      const res = await territoryService.bootstrap();
      setBootstrap(res.response);
      if (!hasZoneGroups) {
        // Optional extra: a failure here must not fail the whole tab.
        try {
          const zn = await territoryService.usZoneNames();
          setRatingZoneNames(zn.response ?? []);
        } catch { setRatingZoneNames([]); }
      } else {
        // Optional too: without it the grid falls back to the bare id.
        try {
          const areas = await territoryService.clearListAreas();
          setClearListAreas(areas.response ?? []);
        } catch { setClearListAreas([]); }
      }
    } catch (e) { toast.show((e as Error).message, 'error'); }
    finally { setLoading(false); }
  };
  useEffect(() => { void load(); }, []);

  const deletePg = async (g: PostcodeGroup) => {
    if (!(await askConfirm({ message: `Delete "${g.name}"?`, confirmLabel: 'Delete', danger: true }))) return;
    try { await territoryService.removePostcodeGroup(g.id); await load(); toast.show(`${groupSingular} deleted`, 'success'); }
    catch (e) { toast.show((e as Error).message, 'error'); }
  };
  const deleteZn = async (n: ZoneNameRow) => {
    if (!(await askConfirm({ message: `Delete zone name "${n.name}"?`, confirmLabel: 'Delete', danger: true }))) return;
    try { await territoryService.removeZoneName(n.id); await load(); toast.show('Deleted', 'success'); }
    catch (e) { toast.show((e as Error).message, 'error'); }
  };
  const deleteZg = async (g: ZoneGroupRow) => {
    if (!(await askConfirm({ message: `Delete zone group "${g.name}"?`, confirmLabel: 'Delete', danger: true }))) return;
    try { await territoryService.removeZoneGroup(g.id); await load(); toast.show('Deleted', 'success'); }
    catch (e) { toast.show((e as Error).message, 'error'); }
  };

  return (
    <div className="space-y-4">
      {/* ── Postcode groups (NZ only) ───────────────────────────────────
             Hidden on US, per Steve 23 Oct. A US schedule resolves
             zip -> ZoneName -> LocationId and never reads
             BulkZonePostcodeGroup, so the section manages nothing there
             and its Add button invites a group that would do nothing.

             Gated on the TENANT, not on the row count, which is the part
             that matters: a fresh NZ tenant with no groups yet has to
             keep the section so it can create its first one. Reading
             `tenantIsUs` (the CountryCode claim, delivered with the page)
             rather than the bootstrap's countryCode so the section never
             renders and then vanishes once territory loads. Both derive
             from the same claim; see HomeController and TerritoryService. */}
      {!tenantIsUs && (
      <section>
        <div className="flex items-center justify-between mb-2 gap-2">
          <div>
            <p className="text-xs text-[color:var(--mantine-color-dimmed)]">
              <span className="font-semibold text-[color:var(--mantine-color-text)]">{groupPlural}</span>
              <span className="mx-2 text-[color:var(--mantine-color-dimmed)]">·</span>
              {loading ? 'Loading...' : `${bootstrap?.postcodeGroups.length ?? 0} group${(bootstrap?.postcodeGroups.length ?? 0) === 1 ? '' : 's'}`}
            </p>
            <p className="text-[11px] text-[color:var(--mantine-color-dimmed)] mt-0.5">
              Named clusters shared by schedules + rating. Same rows the Zones tab's "{groupSingular}" column references.
              A schedule can point at a group for its delivery coverage, its pickup coverage, or both, which is why the two are counted apart.
            </p>
          </div>
          <TextInput className="ml-auto w-56"
            type="search"
            value={pgSearch}
            onChange={(e) => setPgSearch(e.target.value)}
            placeholder={`Search ${groupPlural.toLowerCase()}...`}
            aria-label={`Search ${groupPlural.toLowerCase()}`}
          />
          <button
            onClick={() => setEditingPg('new')}
            className="bg-[color:var(--mantine-primary-color-filled)] text-[color:var(--mantine-primary-color-contrast)] font-medium px-3 py-1.5 rounded-full text-xs hover:shadow-cyan-glow transition-shadow"
          >
            + Add {groupSingular}
          </button>
        </div>
        <DataTable
          rows={(bootstrap?.postcodeGroups ?? []).filter((g) => {
            const n = pgSearch.trim().toLowerCase();
            if (!n) return true;
            return [g.name, g.depotName, g.clientCode].some((v) => v != null && v.toLowerCase().includes(n));
          })}
          columns={[
            { key: 'name', label: 'Name', sortable: true, sortValue: (g) => g.name ?? '',
              render: (g) => <span className="font-medium text-[color:var(--mantine-color-text)]">{g.name}</span> },
            // Derived, not stored. There is no Type column on the table;
            // which of client and depot is set is the only distinction the
            // data carries, and it is the one operators ask about.
            { key: 'type', label: 'Type', sortable: true, sortValue: (g) => postcodeGroupScope(g),
              render: (g) => postcodeGroupScope(g) === 'client'
                ? <StatusBadge label="Client" kind="info" />
                : <StatusBadge label="Default" kind="default" /> },
            { key: 'depot', label: depotSingular, sortable: true, sortValue: (g) => g.depotName ?? '',
              render: (g) => <span className="text-[color:var(--mantine-color-dimmed)]">{g.depotName ?? 'any'}</span> },
            { key: 'client', label: 'Client', sortable: true, sortValue: (g) => g.clientCode ?? '',
              render: (g) => (
                <span className="text-[color:var(--mantine-color-dimmed)]" title={g.clientId ? `Client id ${g.clientId}` : ''}>
                  {g.clientCode ?? (g.clientId ? `#${g.clientId}` : '-')}
                </span>
              ) },
            { key: 'zones', label: 'Zones', sortable: true, align: 'right', sortValue: (g) => g.zoneCount,
              render: (g) => <span className="text-[color:var(--mantine-color-text)]">{g.zoneCount}</span> },
            { key: 'codes', label: 'Codes', sortable: true, align: 'right', sortValue: (g) => g.postcodeCount,
              render: (g) => <span className="text-[color:var(--mantine-color-text)] font-semibold">{g.postcodeCount}</span> },
            { key: 'polygons', label: 'Polygons', sortable: true, align: 'right', sortValue: (g) => g.polygonCount,
              render: (g) => (
                <span className={g.polygonCount === 0 ? 'text-[color:var(--mantine-color-dimmed)]' : 'text-[color:var(--mantine-color-text)]'}>
                  {g.polygonCount}
                </span>
              ) },
            // Two columns, not one total. Plenty of groups are pickup-only
            // ("PU Regional Tauranga Z1" is 0 delivery / 329 pickup day
            // rows on Urgent production) and a single figure shows them as
            // unused, which invites someone to change or delete them.
            { key: 'delSchedules', label: 'Delivery', sortable: true, align: 'right',
              sortValue: (g) => g.deliveryScheduleCount,
              render: (g) => (
                <CountLink
                  value={g.deliveryScheduleCount}
                  title={`Delivery schedules using ${g.name ?? 'this group'}`}
                  onClick={() => openDetail(g.id, 'delivery')}
                />
              ) },
            { key: 'pickSchedules', label: 'Pickup', sortable: true, align: 'right',
              sortValue: (g) => g.pickupScheduleCount,
              render: (g) => (
                <CountLink
                  value={g.pickupScheduleCount}
                  title={`Pickup schedules using ${g.name ?? 'this group'}`}
                  onClick={() => openDetail(g.id, 'pickup')}
                />
              ) },
            { key: 'actions', label: 'Actions', align: 'right',
              render: (g) => (
                <RowActionsMenu
                  actions={[
                    { label: 'Open', onClick: () => openDetail(g.id) },
                    { label: 'Edit', onClick: () => setEditingPg(g) },
                    { label: 'Duplicate', onClick: () => setDuplicatingPg(g) },
                    { label: 'Bind Polygons', onClick: () => setBindingTarget({ kind: 'postcodeGroup', id: g.id, label: g.name ?? '' }) },
                    { label: 'Delete', onClick: () => deletePg(g), danger: true },
                  ]}
                />
              ) },
          ] as DataTableColumn<PostcodeGroup>[]}
          rowKey={(g) => g.id}
          onRowClick={(g) => openDetail(g.id)}
          loading={loading}
          emptyMessage={`No ${groupPlural.toLowerCase()} yet. Click "+ Add ${groupSingular}" to create one.`}
          minWidth="min-w-[1000px]"
          defaultSort={{ key: 'name', dir: 'asc' }}
        />
      </section>
      )}

      {/* ── Zone Groups (US and AU) - the ZoneGroup entity, different from
             postcode groups above. Groups multiple Zone Names into a
             rating tier. ─────────────────────────────────────────────── */}
      {hasZoneGroups && (
        <section>
          <div className="flex items-center justify-between mb-2 gap-2">
            <div>
              <p className="text-xs text-[color:var(--mantine-color-dimmed)]">
                <span className="font-semibold text-[color:var(--mantine-color-text)]">{zonePrefix}Zone Groups</span>
                <span className="mx-2 text-[color:var(--mantine-color-dimmed)]">·</span>
                {bootstrap?.zoneGroups.length ?? 0} group{(bootstrap?.zoneGroups.length ?? 0) === 1 ? '' : 's'}
              </p>
              <p className="text-[11px] text-[color:var(--mantine-color-dimmed)] mt-0.5">
                {tenantIsUs ? 'US-only, and it' : 'It'} does NOT affect booking. Groups <em>zone names</em> (below)
                for despatch views and clear lists. The groups above are the ones that
                decide which schedules a client is offered.
              </p>
            </div>
            <button
              onClick={() => setEditingZg('new')}
              className="bg-[color:var(--mantine-primary-color-filled)] text-[color:var(--mantine-primary-color-contrast)] font-medium px-3 py-1.5 rounded-full text-xs hover:shadow-cyan-glow transition-shadow"
            >
              + Add Zone Group
            </button>
          </div>
          <DataTable
            rows={bootstrap?.zoneGroups ?? []}
            columns={[
              { key: 'name', label: 'Name', sortable: true, sortValue: (g) => g.name ?? '',
                render: (g) => <span className="font-medium text-[color:var(--mantine-color-text)]">{g.name}</span> },
              { key: 'zoneNames', label: 'Zone Names', sortable: true, align: 'right',
                sortValue: (g) => g.zoneNameCount,
                render: (g) => <span className="text-[color:var(--mantine-color-text)] font-semibold">{g.zoneNameCount}</span> },
              { key: 'clearList', label: 'Clear-List Area', sortable: true,
                sortValue: (g) => clearListAreaLabel(clearListAreas, g.clearListAreaId) ?? '',
                render: (g) => <span className="text-[color:var(--mantine-color-dimmed)]">{clearListAreaLabel(clearListAreas, g.clearListAreaId) ?? '-'}</span> },
              { key: 'actions', label: 'Actions', align: 'right',
                render: (g) => (
                  <RowActionsMenu
                    actions={[
                      { label: 'Edit', onClick: () => setEditingZg(g) },
                      { label: 'Delete', onClick: () => deleteZg(g), danger: true },
                    ]}
                  />
                ) },
            ] as DataTableColumn<ZoneGroupRow>[]}
            rowKey={(g) => g.id}
            onRowClick={(g) => setEditingZg(g)}
            loading={loading}
            emptyMessage="No zone groups yet."
            minWidth="min-w-[600px]"
            defaultSort={{ key: 'name', dir: 'asc' }}
          />
        </section>
      )}

      {/* ── Rating zones (non-US) ─────────────────────────────────────────
             Polygon zones in rating: a drawn polygon bound to a ZoneName is
             rated in that zone (UTL_fncJob_ExceleratorRate, behind
             tblSetting.PolygonZoneRatingEnabled). The ZoneNames are created
             in Settings > Pricing > Zone Rates; this only binds polygons to
             them. Shown only when the tenant has zone names, so a tenant
             with none sees no empty section. */}
      {!hasZoneGroups && ratingZoneNames.length > 0 && (
        <section>
          <div className="mb-2">
            <p className="text-xs text-[color:var(--mantine-color-dimmed)]">
              <span className="font-semibold text-[color:var(--mantine-color-text)]">Rating Zones</span>
              <span className="mx-2 text-[color:var(--mantine-color-dimmed)]">·</span>
              {ratingZoneNames.length} zone{ratingZoneNames.length === 1 ? '' : 's'}
            </p>
            <p className="text-[11px] text-[color:var(--mantine-color-dimmed)] mt-0.5">
              Bind a drawn polygon to a zone created in Settings &gt; Pricing &gt; Zone Rates. When polygon zone rating is
              switched on for this tenant, jobs inside the polygon are rated in that zone.
            </p>
          </div>
          <DataTable
            rows={ratingZoneNames}
            columns={[
              { key: 'name', label: 'Name', sortable: true, sortValue: (n) => n.name ?? '',
                render: (n) => <span className="font-medium text-[color:var(--mantine-color-text)]">{n.name}</span> },
              { key: 'zips', label: 'Postcodes', sortable: true, align: 'right', sortValue: (n) => n.zipCount,
                render: (n) => <span className="text-[color:var(--mantine-color-text)] font-semibold">{n.zipCount}</span> },
              { key: 'actions', label: 'Actions', align: 'right',
                render: (n) => (
                  <RowActionsMenu
                    actions={[
                      { label: 'Bind Polygons', onClick: () => setBindingTarget({ kind: 'zoneName', id: n.id, label: n.name ?? '' }) },
                    ]}
                  />
                ) },
            ] as DataTableColumn<ZoneNameRow>[]}
            rowKey={(n) => n.id}
            loading={loading}
            emptyMessage="No rating zones yet."
            minWidth="min-w-[500px]"
            defaultSort={{ key: 'name', dir: 'asc' }}
          />
        </section>
      )}

      {/* ── Zone Names (US and AU) ─────────────────────────────────────── */}
      {hasZoneGroups && (
        <section>
          <div className="flex items-center justify-between mb-2 gap-2">
            <div>
              <p className="text-xs text-[color:var(--mantine-color-dimmed)]">
                <span className="font-semibold text-[color:var(--mantine-color-text)]">{zonePrefix}Zone Names</span>
                <span className="mx-2 text-[color:var(--mantine-color-dimmed)]">·</span>
                {bootstrap?.zoneNames.length ?? 0} name{(bootstrap?.zoneNames.length ?? 0) === 1 ? '' : 's'}
              </p>
              <p className="text-[11px] text-[color:var(--mantine-color-dimmed)] mt-0.5">
                {tenantIsUs ? 'US-only. ' : ''}The named containers zips bind to (Zones tab → "Zone Name" column). Each zone name may belong to a {zonePrefix}Zone Group above.
              </p>
            </div>
            <button
              onClick={() => setEditingZn('new')}
              className="bg-[color:var(--mantine-primary-color-filled)] text-[color:var(--mantine-primary-color-contrast)] font-medium px-3 py-1.5 rounded-full text-xs hover:shadow-cyan-glow transition-shadow"
            >
              + Add Zone Name
            </button>
          </div>
          <DataTable
            rows={bootstrap?.zoneNames ?? []}
            columns={[
              { key: 'name', label: 'Name', sortable: true, sortValue: (n) => n.name ?? '',
                render: (n) => <span className="font-medium text-[color:var(--mantine-color-text)]">{n.name}</span> },
              { key: 'zoneGroup', label: 'Zone Group', sortable: true, sortValue: (n) => n.zoneGroupName ?? '',
                render: (n) => <span className="text-[color:var(--mantine-color-dimmed)]">{n.zoneGroupName ?? '-'}</span> },
              { key: 'location', label: depotSingular, sortable: true, sortValue: (n) => n.locationName ?? '',
                render: (n) => <span className="text-[color:var(--mantine-color-dimmed)]">{n.locationName ?? '-'}</span> },
              { key: 'zips', label: postcodePluralLabel(tenantIsUs), sortable: true, align: 'right', sortValue: (n) => n.zipCount,
                render: (n) => <span className="text-[color:var(--mantine-color-text)] font-semibold">{n.zipCount}</span> },
              { key: 'actions', label: 'Actions', align: 'right',
                render: (n) => (
                  <RowActionsMenu
                    actions={[
                      { label: 'Edit', onClick: () => setEditingZn(n) },
                      // US only: the paste pads every entry to a 5-digit ZIP
                      // (TerritoryService.PasteZoneZipsAsync), which would
                      // corrupt 4-digit AU postcodes.
                      ...(tenantIsUs ? [{ label: 'Paste ZIPs', onClick: () => setPastingZips(n) }] : []),
                      { label: 'Bind Polygons', onClick: () => setBindingTarget({ kind: 'zoneName', id: n.id, label: n.name ?? '' }) },
                      { label: 'Delete', onClick: () => deleteZn(n), danger: true },
                    ]}
                  />
                ) },
            ] as DataTableColumn<ZoneNameRow>[]}
            rowKey={(n) => n.id}
            onRowClick={(n) => setEditingZn(n)}
            loading={loading}
            emptyMessage="No zone names yet."
            minWidth="min-w-[700px]"
            defaultSort={{ key: 'name', dir: 'asc' }}
          />
        </section>
      )}

      {detailPg !== null && (
        <PostcodeGroupDetailModal
          groupId={detailPg.id}
          initialSide={detailPg.side}
          onClose={() => setDetailPg(null)}
          onOpenSchedule={onOpenSchedule}
          onEdit={() => {
            const row = (bootstrap?.postcodeGroups ?? []).find((g) => g.id === detailPg.id);
            setDetailPg(null);
            if (row) setEditingPg(row);
          }}
          onBindPolygons={() => {
            const row = (bootstrap?.postcodeGroups ?? []).find((g) => g.id === detailPg.id);
            setDetailPg(null);
            if (row) setBindingTarget({ kind: 'postcodeGroup', id: row.id, label: row.name ?? '' });
          }}
        />
      )}
      {editingPg !== null && (
        <PostcodeGroupEditModal
          row={editingPg === 'new' ? null : editingPg}
          bootstrap={bootstrap}
          onClose={() => setEditingPg(null)}
          onSaved={async () => { setEditingPg(null); await load(); }}
        />
      )}
      {duplicatingPg !== null && (
        <PostcodeGroupDuplicateModal
          row={duplicatingPg}
          bootstrap={bootstrap}
          onClose={() => setDuplicatingPg(null)}
          onSaved={async () => { setDuplicatingPg(null); await load(); }}
        />
      )}
      {editingZn !== null && (
        <ZoneNameEditModal
          row={editingZn === 'new' ? null : editingZn}
          bootstrap={bootstrap}
          onClose={() => setEditingZn(null)}
          onSaved={async () => { setEditingZn(null); await load(); }}
        />
      )}
      {editingZg !== null && (
        <ZoneGroupEditModal
          row={editingZg === 'new' ? null : editingZg}
          areas={clearListAreas}
          onClose={() => setEditingZg(null)}
          onSaved={async () => { setEditingZg(null); await load(); }}
        />
      )}
      {pastingZips !== null && (
        <ZoneZipPasteModal
          row={pastingZips}
          bootstrap={bootstrap}
          onClose={() => setPastingZips(null)}
          onSaved={async () => { await load(); }}
        />
      )}
      {bindingTarget !== null && (
        <BindPolygonsModal
          open={true}
          onClose={() => setBindingTarget(null)}
          target={bindingTarget}
        />
      )}
    </div>
  );
}

// ─── Edit modals (small) ────────────────────────────────────────────────

/**
 * Duplicate a group (spec 3.2).
 *
 * The copy takes the original's zone membership, which is the thing that makes
 * a group a territory. It deliberately does NOT take the original's schedules:
 * a duplicate is a new area, and inheriting the references would silently
 * widen what those schedules serve. Rates are not copied either; that checkbox
 * arrives with the Pricing tab.
 */
function PostcodeGroupDuplicateModal({
  row, bootstrap, onClose, onSaved,
}: { row: PostcodeGroup; bootstrap: TerritoryBootstrap | null; onClose: () => void; onSaved: () => void; }) {
  const toast = useToast();
  const user = useAuth();
  const groupSingular = postcodeGroupLabel(user.isUsTenant, false);
  const depotSingular = depotLabel(user.isUsTenant, false);
  const memberWord = user.isUsTenant ? 'zip' : 'postcode';
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState<PostcodeGroupDuplicateBody>(() => ({
    name: `${row.name ?? ''} (copy)`,
    depotId: row.depotId ?? null,
    clientCode: row.clientCode ?? undefined,
  }));

  const save = async () => {
    if (hasInactiveDepot(bootstrap?.depots ?? [], [form.depotId])) { toast.show(INACTIVE_DEPOT_MESSAGE, 'error'); return; }
    setSaving(true);
    try {
      const res = await territoryService.duplicatePostcodeGroup(row.id, form);
      const r = res.response;
      // Polygons are counted in the same sentence rather than in a second
      // toast: they copy the same way the codes do, so they are not an
      // exception worth its own line.
      const shapes = r.polygonsCopied > 0
        ? ` and ${r.polygonsCopied} polygon${r.polygonsCopied === 1 ? '' : 's'}`
        : '';
      toast.show(
        `Copied ${r.membersCopied} ${memberWord}${r.membersCopied === 1 ? '' : 's'}${shapes} `
        + `across ${r.zonesCopied} zone${r.zonesCopied === 1 ? '' : 's'} into "${r.group.name}".`,
        'success');
      onSaved();
    } catch (e) { toast.show((e as Error).message, 'error'); }
    finally { setSaving(false); }
  };

  return (
    <Modal
      open={true}
      onClose={onClose}
      title={`Duplicate "${row.name}"`}
      size="md"
      footer={
        <div className="flex justify-end gap-2">
          <Button variant="neutral" onClick={onClose} disabled={saving}>Cancel</Button>
          <Button
            variant="secondary"
            data-primary="true"
            data-testid="pg-duplicate-save"
            onClick={save}
            disabled={saving || !form.name.trim()}
          >
            {saving ? 'Copying...' : 'Duplicate'}
          </Button>
        </div>
      }
    >
      <div className="space-y-3 text-sm">
        <p className="text-xs text-[color:var(--mantine-color-dimmed)]">
          The copy gets this {groupSingular.toLowerCase()}&apos;s zones and {memberWord}s. It does not get
          its schedules, so nothing starts serving a new area until you link it, and it does not get
          its rates.
        </p>
        <Fld label="Name" required>
          <input className={INPUT_CLASS} value={form.name} data-testid="pg-duplicate-name"
            onChange={(e) => setForm({ ...form, name: e.target.value })} />
        </Fld>
        <Fld label={depotSingular}>
          <select className={INPUT_CLASS} value={form.depotId ?? ''}
            onChange={(e) => setForm({ ...form, depotId: e.target.value ? Number(e.target.value) : null })}>
            <option value="">-</option>
            {depotOptions(bootstrap?.depots ?? [], form.depotId).map((d) => <option key={d.id} value={d.id}>{d.label}</option>)}
          </select>
        </Fld>
        <Fld label="Client Code (optional)">
          <input type="text" className={INPUT_CLASS + ' uppercase'} value={form.clientCode ?? ''}
            placeholder="blank = shared across all clients"
            onChange={(e) => setForm({ ...form, clientCode: e.target.value })} />
        </Fld>
      </div>
    </Modal>
  );
}

function PostcodeGroupEditModal({
  row, bootstrap, onClose, onSaved,
}: { row: PostcodeGroup | null; bootstrap: TerritoryBootstrap | null; onClose: () => void; onSaved: () => void; }) {
  const toast = useToast();
  const user = useAuth();
  const groupSingular = postcodeGroupLabel(user.isUsTenant, false);
  const depotSingular = depotLabel(user.isUsTenant, false);
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState<PostcodeGroupUpsertBody>(() => ({
    name: row?.name ?? '',
    depotId: row?.depotId ?? null,
    // Prefer the client CODE from the loaded group (operator-facing);
    // clientId is kept null so the server uses the resolved code.
    clientCode: row?.clientCode ?? null,
    clientId: null,
  }));
  const save = async () => {
    if (hasInactiveDepot(bootstrap?.depots ?? [], [form.depotId])) { toast.show(INACTIVE_DEPOT_MESSAGE, 'error'); return; }
    setSaving(true);
    try {
      if (row) await territoryService.updatePostcodeGroup(row.id, form);
      else await territoryService.createPostcodeGroup(form);
      toast.show(row ? 'Group updated' : 'Group created', 'success');
      onSaved();
    } catch (e) { toast.show((e as Error).message, 'error'); }
    finally { setSaving(false); }
  };
  return (
    <Modal
      open={true}
      onClose={onClose}
      title={row ? `Edit "${row.name}"` : `New ${groupSingular.toLowerCase()}`}
      size="md"
      footer={
        <div className="flex justify-end gap-2">
          <Button variant="neutral" onClick={onClose} disabled={saving}>Cancel</Button>
          <Button variant="secondary" data-primary="true" onClick={save} disabled={saving}>
            {saving ? 'Saving...' : (row ? 'Save' : 'Create')}
          </Button>
        </div>
      }
    >
      <div className="space-y-3 text-sm">
        <Fld label="Name" required>
          <input className={INPUT_CLASS} value={form.name}
            onChange={(e) => setForm({ ...form, name: e.target.value })} />
        </Fld>
        <Fld label={depotSingular}>
          <select className={INPUT_CLASS} value={form.depotId ?? ''}
            onChange={(e) => setForm({ ...form, depotId: e.target.value ? Number(e.target.value) : null })}>
            <option value="">-</option>
            {depotOptions(bootstrap?.depots ?? [], form.depotId).map((d) => <option key={d.id} value={d.id}>{d.label}</option>)}
          </select>
        </Fld>
        <Fld label="Client Code (optional)">
          <input type="text" className={INPUT_CLASS + ' uppercase'} value={form.clientCode ?? ''}
            placeholder="e.g. ACME - blank = shared across all clients"
            onChange={(e) => setForm({ ...form, clientCode: e.target.value || null })} />
        </Fld>
      </div>
    </Modal>
  );
}

function ZoneNameEditModal({
  row, bootstrap, onClose, onSaved,
}: { row: ZoneNameRow | null; bootstrap: TerritoryBootstrap | null; onClose: () => void; onSaved: () => void; }) {
  const toast = useToast();
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState<ZoneNameUpsertBody>(() => ({
    name: row?.name ?? '',
    zoneGroupId: row?.zoneGroupId ?? null,
    locationId: row?.locationId ?? null,
  }));
  const save = async () => {
    if (hasInactiveDepot(bootstrap?.depots ?? [], [form.locationId])) { toast.show(INACTIVE_DEPOT_MESSAGE, 'error'); return; }
    setSaving(true);
    try {
      if (row) await territoryService.updateZoneName(row.id, form);
      else await territoryService.createZoneName(form);
      toast.show(row ? 'Zone name updated' : 'Zone name created', 'success');
      onSaved();
    } catch (e) { toast.show((e as Error).message, 'error'); }
    finally { setSaving(false); }
  };
  return (
    <Modal
      open={true}
      onClose={onClose}
      title={row ? `Edit "${row.name}"` : 'New zone name'}
      size="md"
      footer={
        <div className="flex justify-end gap-2">
          <Button variant="neutral" onClick={onClose} disabled={saving}>Cancel</Button>
          <Button variant="secondary" data-primary="true" onClick={save} disabled={saving}>
            {saving ? 'Saving...' : (row ? 'Save' : 'Create')}
          </Button>
        </div>
      }
    >
      <div className="space-y-3 text-sm">
        <Fld label="Name" required>
          <input className={INPUT_CLASS} value={form.name}
            onChange={(e) => setForm({ ...form, name: e.target.value })} />
        </Fld>
        <Fld label="Zone Group">
          <select className={INPUT_CLASS} value={form.zoneGroupId ?? ''}
            onChange={(e) => setForm({ ...form, zoneGroupId: e.target.value ? Number(e.target.value) : null })}>
            <option value="">-</option>
            {(bootstrap?.zoneGroups ?? []).map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
          </select>
        </Fld>
        <Fld label="Location (Depot)">
          <select className={INPUT_CLASS} value={form.locationId ?? ''}
            onChange={(e) => setForm({ ...form, locationId: e.target.value ? Number(e.target.value) : null })}>
            <option value="">-</option>
            {depotOptions(bootstrap?.depots ?? [], form.locationId).map((d) => <option key={d.id} value={d.id}>{d.label}</option>)}
          </select>
          {form.locationId != null && <SettingsLink href={depotSettingsUrl(form.locationId)} label="Open depot in Settings" />}
        </Fld>
      </div>
    </Modal>
  );
}

/** "code - name" for a driver location list id, the bare id when the list is
 *  not in the loaded set, null when there is no id. */
function clearListAreaLabel(areas: ClearListArea[], id: number | null): string | null {
  if (id == null) return null;
  const a = areas.find((x) => x.id === id);
  if (!a) return String(id);
  return [a.code, a.name].filter(Boolean).join(' - ') || String(id);
}

export function ZoneGroupEditModal({
  row, areas, onClose, onSaved,
}: { row: ZoneGroupRow | null; areas: ClearListArea[]; onClose: () => void; onSaved: () => void; }) {
  const toast = useToast();
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState<ZoneGroupUpsertBody>(() => ({
    name: row?.name ?? '',
    clearListAreaId: row?.clearListAreaId ?? null,
  }));
  const save = async () => {
    setSaving(true);
    try {
      if (row) await territoryService.updateZoneGroup(row.id, form);
      else await territoryService.createZoneGroup(form);
      toast.show(row ? 'Zone group updated' : 'Zone group created', 'success');
      onSaved();
    } catch (e) { toast.show((e as Error).message, 'error'); }
    finally { setSaving(false); }
  };
  return (
    <Modal
      open={true}
      onClose={onClose}
      title={row ? `Edit "${row.name}"` : 'New zone group'}
      size="md"
      footer={
        <div className="flex justify-end gap-2">
          <Button variant="neutral" onClick={onClose} disabled={saving}>Cancel</Button>
          <Button variant="secondary" data-primary="true" onClick={save} disabled={saving}>
            {saving ? 'Saving...' : (row ? 'Save' : 'Create')}
          </Button>
        </div>
      }
    >
      <div className="space-y-3 text-sm">
        <Fld label="Name" required>
          <input className={INPUT_CLASS} value={form.name}
            onChange={(e) => setForm({ ...form, name: e.target.value })} />
        </Fld>
        <Fld label="Driver Location List">
          <select className={INPUT_CLASS} value={form.clearListAreaId ?? ''} data-testid="zg-clear-list-area"
            onChange={(e) => setForm({ ...form, clearListAreaId: e.target.value ? Number(e.target.value) : null })}>
            <option value="">-</option>
            {/* A saved id with no matching list (deleted in Configurator)
                stays selected and visible, so saving does not silently clear it. */}
            {form.clearListAreaId != null && !areas.some((a) => a.id === form.clearListAreaId) && (
              <option value={form.clearListAreaId}>#{form.clearListAreaId} (missing)</option>
            )}
            {areas.map((a) => (
              <option key={a.id} value={a.id}>{clearListAreaLabel(areas, a.id)}</option>
            ))}
          </select>
          {form.clearListAreaId != null && areas.some((a) => a.id === form.clearListAreaId) && (
            <SettingsLink href={driverLocationListUrl(form.clearListAreaId)} label="Open driver location list in Settings" />
          )}
        </Fld>
      </div>
    </Modal>
  );
}

/** A schedule count that opens the detail filtered to that side. Zero is
 *  plain text: there is no list behind it, and a link that opens an empty
 *  panel is worse than no link. stopPropagation keeps the row's own
 *  click (which opens BOTH sides) from firing as well. */
function CountLink({ value, title, onClick }: { value: number; title: string; onClick: () => void }) {
  if (value === 0) return <span className="text-[color:var(--mantine-color-dimmed)]">0</span>;
  return (
    <Button variant="ghost" size="sm"
      type="button"
      title={title}
      onClick={(e) => { e.stopPropagation(); onClick(); }}
    >
      {value}
    </Button>
  );
}

/** Link out to the matching Configurator settings page. Renders nothing when
 *  there is no Configurator host for this origin (see lib/settingsLinks). */
function SettingsLink({ href, label }: { href: string | null; label: string }) {
  if (!href) return null;
  return (
    <a href={href} target="_blank" rel="noopener noreferrer"
      className="inline-block mt-1 text-[11px] text-[color:var(--mantine-primary-color-light-color)] underline underline-offset-2">
      {label}
    </a>
  );
}

const INPUT_CLASS =
  'w-full border border-[color:var(--dd-outline-variant)] rounded-lg px-2 py-1.5 text-sm bg-[color:var(--dd-surface-container)] focus:outline-none focus:ring-1 focus:ring-[color:var(--mantine-primary-color-filled)]';

function Fld({ label, required, children }: { label: string; required?: boolean; children: React.ReactNode }) {
  return (
    <div>
      <div className="text-[11px] font-semibold text-[color:var(--mantine-color-dimmed)] mb-0.5">
        {label}{required && <span className="text-red-600"> *</span>}
      </div>
      {children}
    </div>
  );
}

/**
 * Bulk ZIP add into one US zone (US coverage spec 5.3).
 *
 * The Zones tab adds one ZIP per request, so Ruth's Cheetah file is 602 form
 * submissions across eight zones. This is the one-sitting path.
 *
 * The zone number is required and is not a formality: it is the key a
 * schedule leg tick resolves by, so a row written without one can never be
 * reached by a tick. It prefills when the zone's existing rows all agree.
 */
function ZoneZipPasteModal({
  row, bootstrap, onClose, onSaved,
}: {
  row: ZoneNameRow;
  bootstrap: TerritoryBootstrap | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const toast = useToast();
  // Prefill only when every existing row of this zone carries the same
  // number. Two different numbers on one zone is a finding worth seeing
  // rather than papering over with a guess.
  const existingNumbers = Array.from(new Set(
    (bootstrap?.usZipZones ?? [])
      .filter((z) => z.zoneNameId === row.id && z.zoneNumber != null)
      .map((z) => z.zoneNumber as number),
  ));
  const [text, setText] = useState('');
  const [zoneNumber, setZoneNumber] = useState<string>(
    existingNumbers.length === 1 ? String(existingNumbers[0]) : '',
  );
  const [allowShared, setAllowShared] = useState(false);
  const [saving, setSaving] = useState(false);
  const [result, setResult] = useState<ZoneZipPasteResult | null>(null);

  const submit = async () => {
    const n = Number(zoneNumber);
    if (!Number.isInteger(n) || n <= 0) {
      toast.show('A zone number is required.', 'error');
      return;
    }
    setSaving(true);
    try {
      // Sent as typed. The server splits, pads and de-duplicates so the
      // stored spelling is decided in one place.
      const res = await territoryService.pasteZoneZips(row.id, {
        zips: [text],
        zoneNumber: n,
        allowSharedNumber: allowShared,
      });
      setResult(res.response);
      toast.show(
        `${res.response.added.length} zip${res.response.added.length === 1 ? '' : 's'} added`,
        'success',
      );
      onSaved();
    } catch (e) { toast.show((e as Error).message, 'error'); }
    finally { setSaving(false); }
  };

  return (
    <Modal
      open={true}
      onClose={onClose}
      title={`Paste ZIPs into "${row.name}"`}
      size="2xl"
      footer={
        <div className="flex justify-end gap-2">
          <Button variant="neutral" onClick={onClose} disabled={saving}>Close</Button>
          <Button variant="secondary" data-primary="true" onClick={submit} disabled={saving}>
            {saving ? 'Adding...' : 'Add ZIPs'}
          </Button>
        </div>
      }
    >
      <div className="space-y-3 text-sm">
        <Fld label="Zone number" required>
          <input
            type="number"
            className={INPUT_CLASS}
            value={zoneNumber}
            onChange={(e) => setZoneNumber(e.target.value)}
            placeholder={existingNumbers.length > 1
              ? `This zone already uses ${existingNumbers.join(', ')}`
              : 'The number a schedule leg ticks'}
          />
          <p className="text-[11px] text-[color:var(--mantine-color-dimmed)] mt-1">
            {existingNumbers.length === 1
              ? `Prefilled from this zone's existing rows.`
              : existingNumbers.length > 1
                ? `This zone's rows carry more than one number (${existingNumbers.join(', ')}), so there is nothing to prefill.`
                : 'This zone has no numbered rows yet.'}
          </p>
        </Fld>

        <Fld label="ZIPs">
          <textarea
            className={INPUT_CLASS + ' h-32 font-mono'}
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder={'64030, 65201\n63501 64429'}
          />
          <p className="text-[11px] text-[color:var(--mantine-color-dimmed)] mt-1">
            Commas, spaces, semicolons or new lines. Four digits are padded to five,
            duplicates are dropped, and a ZIP already in another zone is added here as
            well rather than moved.
          </p>
        </Fld>

        <label className="flex items-start gap-2 text-[11px] text-[color:var(--mantine-color-dimmed)]">
          <input
            type="checkbox"
            checked={allowShared}
            onChange={(e) => setAllowShared(e.target.checked)}
            className="mt-0.5 accent-[color:var(--mantine-primary-color-filled)]"
          />
          <span>
            Allow a number another zone at this depot already uses. A schedule ticking it
            would then serve both zones, which is legitimate but widens coverage, so it is
            off unless you ask for it.
          </span>
        </label>

        {result && (
          <div className="rounded-lg border border-[color:var(--dd-outline-variant)] p-2 text-[11px] space-y-1">
            <div className="text-[color:var(--mantine-color-text)] font-semibold">Result</div>
            <div>Added: {result.added.length === 0 ? 'none' : result.added.join(', ')}</div>
            <div className="text-[color:var(--mantine-color-dimmed)]">
              Already in this zone: {result.alreadyInThisZone.length === 0
                ? 'none' : result.alreadyInThisZone.join(', ')}
            </div>
            {result.ignored.length > 0 && (
              <div className="text-[color:var(--mantine-color-orange-text)]">
                Not a ZIP, so skipped: {result.ignored.join(', ')}
              </div>
            )}
          </div>
        )}
      </div>
    </Modal>
  );
}
