import { useEffect, useRef, useState } from 'react';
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
  type ZoneGroupHealth,
} from '../../services/territoryService';
import { messageWithRef } from '../../services/api';
import { RowActionsMenu } from '../../components/tenant/RowActionsMenu';
import { DrawerPresence } from '../../components/dialog/DrawerPresence';
import { DrawerShell } from '../../components/dialog/DrawerShell';
import { Button } from '../../components/common/Button';
import { StatusBadge } from '../../components/common/StatusBadge';
import { ChangedByLine, ZoneNote } from '../../components/common/ChangedByLine';
import { NameList } from '../../components/common/NameList';
import { DataTable, type DataTableColumn } from '../../components/common/DataTable';
import { BindPolygonsModal } from '../../components/territory/BindPolygonsModal';
import { PostcodeGroupDetailModal, type ScheduleSide } from '../../components/territory/PostcodeGroupDetailModal';
import { Anchor, Checkbox, NativeSelect, Textarea, TextInput, Box, Group, Text } from '@mantine/core';
import styles from './ZoneGroupsTab.module.css';
import { Select } from '@mantine/core';
import { FilterLabel, ListFrame } from '../../components/common/list-frame/ListFrame';
import { DepotMultiPicker } from '../../components/schedules-new/DepotMultiPicker';
import { ClientMultiPicker } from '../../components/schedules-new/ClientMultiPicker';
import { useListFilters } from '../../hooks/useListFilters';
import { anyFieldMatches } from '../../lib/wildcardMatch';
import { hasActiveFilters, type ScopeFilter } from '../schedulesFilters';

// Zone Groups tab. Three sub-grids. Same shell as SchedulesTab /
// ZonesTab: white rounded-xl container, surface-cream header row,
// kebab-menu row actions, cyan pill "Add" buttons.

export function ZoneGroupsTab({ onOpenSchedule, active = true }: {
  /** Z7: open a schedule listed in the group detail. Schedules NEW passes
   *  its base-edit opener; the legacy Schedules page passes nothing. */
  onOpenSchedule?: (scheduleId: number) => void;
  /** UC #1207: both hosts keep this tab mounted while hidden, so its list
   *  counts go stale when a schedule changes elsewhere. It reloads each time
   *  it becomes visible again. */
  active?: boolean;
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
  // FE3: the search and filters live in the URL (?q=, ?depot=, ?clients=,
  // ?scope=; schedulesFilters.ts) and `*` is a wildcard (lib/wildcardMatch).
  // No Active filter: zone groups have no Active column (Kevin, 30 Dec).
  const { filters, patch: patchFilters, q: pgSearch, setQ: setPgSearch, clear: clearFilters } = useListFilters();
  const [loadFailed, setLoadFailed] = useState(false);
  // ZG6: a needle that looks like a postcode (digits, * as the wildcard) also
  // asks the server which groups hold a matching member. The members are not
  // in the bootstrap, so this one part cannot stay client-side.
  const [memberHitIds, setMemberHitIds] = useState<Set<number> | null>(null);
  useEffect(() => {
    const code = pgSearch.trim();
    // Review S3: drop the previous code's hits now, so a pending lookup never
    // filters the new text by them. Name / depot / client still match meanwhile.
    setMemberHitIds(null);
    if (!/^[0-9*%]+$/.test(code) || !/[0-9]/.test(code)) return;
    let cancelled = false;
    const t = setTimeout(async () => {
      try {
        const res = await territoryService.postcodeGroupIdsByMember(code);
        if (!cancelled) setMemberHitIds(new Set(res.response ?? []));
      } catch {
        if (!cancelled) setMemberHitIds(null);
      }
    }, 250);
    return () => { cancelled = true; clearTimeout(t); };
  }, [pgSearch]);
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

  // UC #1207 review F6: every list read takes a ticket. A light reload
  // answers only if nothing newer started since, so a reload fired by closing
  // the modal mid-delete cannot put the deleted row back.
  const listSeq = useRef(0);
  const load = async () => {
    listSeq.current++;
    setLoading(true);
    try {
      const res = await territoryService.bootstrap();
      setBootstrap(res.response);
      setLoadFailed(false);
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
    } catch {
      // The frame shows a plain error with Try again; no raw server text.
      // A failed refresh over a loaded list keeps the rows and says so.
      setLoadFailed(true);
      toast.show("Couldn't refresh the list. Please try again.", 'error');
    }
    finally { setLoading(false); }
  };
  useEffect(() => { void load(); }, []);
  // UC #1207: refresh only the group list (and its counts), not the whole
  // bootstrap. The bootstrap carries every BulkZonePostcode row, which is why
  // the hosts keep this tab mounted instead of refetching it. Both lists come
  // from the same GetPostcodeGroupsAsync on the server.
  const reloadGroups = async () => {
    const seq = ++listSeq.current;
    try {
      const res = await territoryService.postcodeGroups();
      if (seq !== listSeq.current) return;
      setBootstrap((b) => (b ? { ...b, postcodeGroups: res.response ?? [] } : b));
    } catch { /* keep the list already shown */ }
  };
  // On re-activation only; the first activation is the mount above.
  const wasActive = useRef(active);
  useEffect(() => {
    if (active && !wasActive.current) void reloadGroups();
    wasActive.current = active;
  }, [active]);

  // UC #1207: the server deletes the group's members and empty rate sheets
  // with it (legacy confirm: "This will also delete all postcodes associated
  // with this group"), so the confirm says so. Returns whether it deleted.
  // Review F6: one delete at a time. The ref answers a second click in the
  // same tick, before the state below has re-rendered the buttons disabled.
  const [deletingPg, setDeletingPg] = useState(false);
  const deletingPgRef = useRef(false);
  const deletePg = async (g: PostcodeGroup, memberCount = g.postcodeCount): Promise<boolean> => {
    if (deletingPgRef.current) return false;
    deletingPgRef.current = true;
    try {
      const members = `${memberCount} ${postcodePluralLabel(tenantIsUs).toLowerCase()}`;
      if (!(await askConfirm({
        message: `Permanently delete ${groupSingular.toLowerCase()} "${g.name}"? This also deletes its ${members}.`,
        confirmLabel: 'Delete',
        danger: true,
      }))) return false;
      setDeletingPg(true);
      // A light reload already in flight answers with the row still there.
      listSeq.current++;
      try {
        await territoryService.removePostcodeGroup(g.id);
        await load();
        toast.show(`${groupSingular} deleted`, 'success');
        return true;
      }
      catch (e) { toast.show(messageWithRef(e), 'error'); return false; }
    } finally {
      deletingPgRef.current = false;
      setDeletingPg(false);
    }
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

  // FE3 filters over the fully loaded bootstrap (no paging, so nothing is
  // filtered over one page only).
  const needle = pgSearch.trim();
  const depotPick = filters.depots;
  const clientPick = filters.clientIds;
  const scopePick: ScopeFilter = filters.scope;
  const allPg = bootstrap?.postcodeGroups ?? [];
  const shownPg = allPg.filter((g) => {
    if (scopePick !== 'any' && postcodeGroupScope(g) !== scopePick) return false;
    if (depotPick.length > 0 && !(g.depotName && depotPick.includes(g.depotName))) return false;
    if (clientPick.length > 0 && !(g.clientId && clientPick.includes(g.clientId))) return false;
    if (!needle) return true;
    if (memberHitIds?.has(g.id)) return true;
    return anyFieldMatches([g.name, g.depotName, g.clientCode,
      ...(g.deliveryScheduleNames ?? []), ...(g.pickupScheduleNames ?? [])], needle);
  });
  const allZg = bootstrap?.zoneGroups ?? [];
  // Zone groups carry no depot, so a depot pick hides them all.
  const shownZg = allZg.filter((g) => depotPick.length === 0
    && anyFieldMatches([g.name, clearListAreaLabel(clearListAreas, g.clearListAreaId)], needle));
  const allZn = bootstrap?.zoneNames ?? [];
  const shownZn = allZn.filter((n) => (depotPick.length === 0 || (!!n.locationName && depotPick.includes(n.locationName)))
    && anyFieldMatches([n.name, n.zoneGroupName, n.locationName], needle));
  const shownRz = ratingZoneNames.filter((n) => depotPick.length === 0 && anyFieldMatches([n.name], needle));
  const anyFilter = hasActiveFilters({ ...filters, q: pgSearch });
  const onlySearch = needle !== '' && depotPick.length === 0 && clientPick.length === 0 && scopePick === 'any';
  const depotChoices = Array.from(new Set(
    (tenantIsUs || hasZoneGroups ? allZn.map((n) => n.locationName) : allPg.map((g) => g.depotName))
      .filter((n): n is string => !!n),
  )).sort((a, b) => a.localeCompare(b));
  const nothingShown = !tenantIsUs
    ? shownPg.length === 0 && (hasZoneGroups ? shownZg.length === 0 && shownZn.length === 0 : shownRz.length === 0)
    : shownZg.length === 0 && shownZn.length === 0;
  const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
  const statusParts: string[] = [];
  if (!tenantIsUs) statusParts.push(`${shownPg.length} of ${plural(allPg.length, groupSingular.toLowerCase(), groupPlural.toLowerCase())}`);
  if (hasZoneGroups) {
    statusParts.push(`${shownZg.length} of ${plural(allZg.length, 'zone group', 'zone groups')}`);
    statusParts.push(`${shownZn.length} of ${plural(allZn.length, 'zone name', 'zone names')}`);
  } else if (ratingZoneNames.length > 0) {
    statusParts.push(`${shownRz.length} of ${plural(ratingZoneNames.length, 'rating zone', 'rating zones')}`);
  }

  return (
    <Box className={styles.s1}>
      <ListFrame
        label="Zone groups list"
        testId="zonegroups-list"
        search={{
          value: pgSearch,
          onChange: setPgSearch,
          label: tenantIsUs ? 'Search zone groups and zone names' : `Search ${groupPlural.toLowerCase()}`,
          placeholder: tenantIsUs
            ? 'Search by name, zone group, location or clear-list area (* = any text)'
            : 'Name, depot, client, schedule or postcode (21*); * = any text',
        }}
        filters={
          <>
            {!tenantIsUs && (
              <Group gap={8} wrap="nowrap">
                <FilterLabel>Type</FilterLabel>
                <Select
                  size="xs"
                  w={140}
                  aria-label={`${groupSingular} type`}
                  data-testid="zonegroups-scope-filter"
                  value={scopePick}
                  onChange={(v) => patchFilters({ scope: (v ?? 'any') as ScopeFilter })}
                  allowDeselect={false}
                  data={[
                    { value: 'any', label: 'All types' },
                    { value: 'client', label: 'Client' },
                    { value: 'default', label: 'Default' },
                  ]}
                  comboboxProps={{ withinPortal: true }}
                />
              </Group>
            )}
            {depotChoices.length > 0 && (
              <Group gap={8} wrap="nowrap">
                <FilterLabel>{depotSingular}</FilterLabel>
                <DepotMultiPicker
                  selected={depotPick}
                  options={depotChoices}
                  onChange={(names) => patchFilters({ depots: names })}
                  placeholder={`All ${depotLabel(tenantIsUs, true).toLowerCase()}`}
                  panelTitle={`Filter by ${depotSingular.toLowerCase()}`}
                />
              </Group>
            )}
            {!tenantIsUs && (
              <Group gap={8} wrap="nowrap">
                <FilterLabel>Client</FilterLabel>
                <ClientMultiPicker
                  selected={clientPick}
                  onChange={(ids) => patchFilters({ clientIds: ids })}
                  placeholder="All clients"
                  panelTitle={`Filter ${groupPlural.toLowerCase()} by client`}
                  compact
                />
              </Group>
            )}
          </>
        }
        status={loading && !bootstrap ? '' : `Showing ${statusParts.join(', ')}`}
        error={loadFailed && !bootstrap}
        errorText={`Couldn't load the ${tenantIsUs ? 'zone groups' : groupPlural.toLowerCase()}.`}
        onRetry={() => { void load(); }}
        empty={!loading && !!bootstrap && anyFilter && nothingShown}
        filtered={anyFilter}
        filteredEmptyTitle={onlySearch
          ? `No ${tenantIsUs ? 'zone groups or zone names' : groupPlural.toLowerCase()} match "${needle}".`
          : 'Nothing matches these filters.'}
        clearFiltersText={onlySearch ? 'Clear search' : 'Clear filters'}
        onClearFilters={clearFilters}
      >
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
        <Group gap={8} justify="space-between" wrap="nowrap" mb={8}>
          <div>
            <Text component="p" fz="xs" className={styles.s2}>
              <Text component="span" fw={600} className={styles.s3}>{groupPlural}</Text>
              <Text component="span" mx={8} className={styles.s2}>·</Text>
              {loading ? 'Loading...' : `${bootstrap?.postcodeGroups.length ?? 0} group${(bootstrap?.postcodeGroups.length ?? 0) === 1 ? '' : 's'}`}
            </Text>
            <Text component="p" mt={2} className={styles.s4}>
              Named clusters shared by schedules + rating. Same rows the Zones tab's "{groupSingular}" column references.
              A schedule can point at a group for its delivery coverage, its pickup coverage, or both, which is why the two are counted apart.
            </Text>
          </div>
          <Button variant="primary" size="sm"
            onClick={() => setEditingPg('new')}
          >
            + Add {groupSingular}
          </Button>
        </Group>
        {shownPg.some((g) => g.modifiedBy) && (
          <ZoneNote isUsTenant={user.isUsTenant} timeZone={user.timeZone} testId="zone-groups-zone-note" />
        )}
        <DataTable
          rows={shownPg}
          columns={[
            { key: 'name', label: 'Name', sortable: true, sortValue: (g) => g.name ?? '',
              render: (g) => (
                <>
                  <Text component="span" fw={500} className={styles.s3}>{g.name}</Text>
                  <ChangedByLine
                    testId={`zone-group-changed-by-${g.id}`}
                    modifiedDate={g.modifiedDate}
                    modifiedBy={g.modifiedBy}
                    modifiedByName={g.modifiedByName}
                    isUsTenant={user.isUsTenant}
                    timeZone={user.timeZone}
                  />
                </>
              ) },
            // Derived, not stored. There is no Type column on the table;
            // which of client and depot is set is the only distinction the
            // data carries, and it is the one operators ask about.
            { key: 'type', label: 'Type', sortable: true, sortValue: (g) => postcodeGroupScope(g),
              render: (g) => postcodeGroupScope(g) === 'client'
                ? <StatusBadge label="Client" kind="info" />
                : <StatusBadge label="Default" kind="default" /> },
            { key: 'depot', label: depotSingular, sortable: true, sortValue: (g) => g.depotName ?? '',
              render: (g) => <Text component="span" className={styles.s2}>{g.depotName ?? 'any'}</Text> },
            { key: 'client', label: 'Client', sortable: true, sortValue: (g) => g.clientCode ?? '',
              render: (g) => (
                <Text component="span" className={styles.s2} title={g.clientId ? `Client id ${g.clientId}` : ''}>
                  {g.clientCode ?? (g.clientId ? `#${g.clientId}` : '-')}
                </Text>
              ) },
            { key: 'zones', label: 'Zones', sortable: true, align: 'right', sortValue: (g) => g.zoneCount,
              render: (g) => <Text component="span" className={styles.s3}>{g.zoneCount}</Text> },
            { key: 'codes', label: 'Codes', sortable: true, align: 'right', sortValue: (g) => g.postcodeCount,
              render: (g) => <Text component="span" fw={600} className={styles.s3}>{g.postcodeCount}</Text> },
            { key: 'polygons', label: 'Polygons', sortable: true, align: 'right', sortValue: (g) => g.polygonCount,
              render: (g) => (
                <span style={{ color: g.polygonCount === 0 ? 'var(--mantine-color-dimmed)' : 'var(--mantine-color-text)' }}>
                  {g.polygonCount}
                </span>
              ) },
            // Two columns, not one total. Plenty of groups are pickup-only
            // ("PU Regional Tauranga Z1" is 0 delivery / 329 pickup day
            // rows on Urgent production) and a single figure shows them as
            // unused, which invites someone to change or delete them.
            { key: 'delSchedules', label: 'Delivery', sortable: true,
              sortValue: (g) => g.deliveryScheduleCount,
              render: (g) => (
                <ScheduleNames
                  names={g.deliveryScheduleNames}
                  count={g.deliveryScheduleCount}
                  testId={`zone-group-${g.id}-delivery`}
                  label="Delivery schedules"
                  title={`Delivery schedules using ${g.name ?? 'this group'}`}
                  onClick={() => openDetail(g.id, 'delivery')}
                />
              ) },
            { key: 'pickSchedules', label: 'Pickup', sortable: true,
              sortValue: (g) => g.pickupScheduleCount,
              render: (g) => (
                <ScheduleNames
                  names={g.pickupScheduleNames}
                  count={g.pickupScheduleCount}
                  testId={`zone-group-${g.id}-pickup`}
                  label="Pickup schedules"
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
                    { label: 'Delete', onClick: () => deletePg(g), danger: true, disabled: deletingPg },
                  ]}
                />
              ) },
          ] as DataTableColumn<PostcodeGroup>[]}
          rowKey={(g) => g.id}
          onRowClick={(g) => openDetail(g.id)}
          loading={loading}
          emptyMessage={onlySearch
            ? `No ${groupPlural.toLowerCase()} match "${needle}".`
            : anyFilter
            ? `No ${groupPlural.toLowerCase()} match these filters.`
            : `No ${groupPlural.toLowerCase()} yet. Click "+ Add ${groupSingular}" to create one.`}
          minWidth="min-w-[1000px]"
          defaultSort={{ key: 'name', dir: 'asc' }}
        />
        {/* UC #1152/#1153: read only. US groups hold zips, not BulkZonePostcode rows. */}
        {!tenantIsUs && <ZoneGroupHealthList refreshKey={bootstrap} />}
      </section>
      )}

      {/* ── Zone Groups (US and AU) - the ZoneGroup entity, different from
             postcode groups above. Groups multiple Zone Names into a
             rating tier. ─────────────────────────────────────────────── */}
      {hasZoneGroups && (
        <section>
          <Group gap={8} justify="space-between" wrap="nowrap" mb={8}>
            <div>
              <Text component="p" fz="xs" className={styles.s2}>
                <Text component="span" fw={600} className={styles.s3}>{zonePrefix}Zone Groups</Text>
                <Text component="span" mx={8} className={styles.s2}>·</Text>
                {bootstrap?.zoneGroups.length ?? 0} group{(bootstrap?.zoneGroups.length ?? 0) === 1 ? '' : 's'}
              </Text>
              <Text component="p" mt={2} className={styles.s4}>
                {tenantIsUs ? 'US-only, and it' : 'It'} does NOT affect booking. Groups <em>zone names</em> (below)
                for despatch views and clear lists. The groups above are the ones that
                decide which schedules a client is offered.
              </Text>
            </div>
            <Button variant="primary" size="sm"
              onClick={() => setEditingZg('new')}
            >
              + Add Zone Group
            </Button>
          </Group>
          <DataTable
            rows={shownZg}
            columns={[
              { key: 'name', label: 'Name', sortable: true, sortValue: (g) => g.name ?? '',
                render: (g) => <Text component="span" fw={500} className={styles.s3}>{g.name}</Text> },
              { key: 'zoneNames', label: 'Zone Names', sortable: true, align: 'right',
                sortValue: (g) => g.zoneNameCount,
                render: (g) => <Text component="span" fw={600} className={styles.s3}>{g.zoneNameCount}</Text> },
              { key: 'clearList', label: 'Clear-List Area', sortable: true,
                sortValue: (g) => clearListAreaLabel(clearListAreas, g.clearListAreaId) ?? '',
                render: (g) => <Text component="span" className={styles.s2}>{clearListAreaLabel(clearListAreas, g.clearListAreaId) ?? '-'}</Text> },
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
            emptyMessage={anyFilter ? 'No zone groups match these filters.' : 'No zone groups yet.'}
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
          <Box mb={8}>
            <Text component="p" fz="xs" className={styles.s2}>
              <Text component="span" fw={600} className={styles.s3}>Rating Zones</Text>
              <Text component="span" mx={8} className={styles.s2}>·</Text>
              {ratingZoneNames.length} zone{ratingZoneNames.length === 1 ? '' : 's'}
            </Text>
            <Text component="p" mt={2} className={styles.s4}>
              Bind a drawn polygon to a zone created in Settings &gt; Pricing &gt; Zone Rates. When polygon zone rating is
              switched on for this tenant, jobs inside the polygon are rated in that zone.
            </Text>
          </Box>
          <DataTable
            rows={shownRz}
            columns={[
              { key: 'name', label: 'Name', sortable: true, sortValue: (n) => n.name ?? '',
                render: (n) => <Text component="span" fw={500} className={styles.s3}>{n.name}</Text> },
              { key: 'zips', label: 'Postcodes', sortable: true, align: 'right', sortValue: (n) => n.zipCount,
                render: (n) => <Text component="span" fw={600} className={styles.s3}>{n.zipCount}</Text> },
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
          <Group gap={8} justify="space-between" wrap="nowrap" mb={8}>
            <div>
              <Text component="p" fz="xs" className={styles.s2}>
                <Text component="span" fw={600} className={styles.s3}>{zonePrefix}Zone Names</Text>
                <Text component="span" mx={8} className={styles.s2}>·</Text>
                {bootstrap?.zoneNames.length ?? 0} name{(bootstrap?.zoneNames.length ?? 0) === 1 ? '' : 's'}
              </Text>
              <Text component="p" mt={2} className={styles.s4}>
                {tenantIsUs ? 'US-only. ' : ''}The named containers zips bind to (Zones tab → "Zone Name" column). Each zone name may belong to a {zonePrefix}Zone Group above.
              </Text>
            </div>
            <Button variant="primary" size="sm"
              onClick={() => setEditingZn('new')}
            >
              + Add Zone Name
            </Button>
          </Group>
          <DataTable
            rows={shownZn}
            columns={[
              { key: 'name', label: 'Name', sortable: true, sortValue: (n) => n.name ?? '',
                render: (n) => <Text component="span" fw={500} className={styles.s3}>{n.name}</Text> },
              { key: 'zoneGroup', label: 'Zone Group', sortable: true, sortValue: (n) => n.zoneGroupName ?? '',
                render: (n) => <Text component="span" className={styles.s2}>{n.zoneGroupName ?? '-'}</Text> },
              { key: 'location', label: depotSingular, sortable: true, sortValue: (n) => n.locationName ?? '',
                render: (n) => <Text component="span" className={styles.s2}>{n.locationName ?? '-'}</Text> },
              { key: 'zips', label: postcodePluralLabel(tenantIsUs), sortable: true, align: 'right', sortValue: (n) => n.zipCount,
                render: (n) => <Text component="span" fw={600} className={styles.s3}>{n.zipCount}</Text> },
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
            emptyMessage={anyFilter ? 'No zone names match these filters.' : 'No zone names yet.'}
            minWidth="min-w-[700px]"
            defaultSort={{ key: 'name', dir: 'asc' }}
          />
        </section>
      )}
      </ListFrame>

      <DrawerPresence value={detailPg}>
        {(group) => (
          <PostcodeGroupDetailModal
            groupId={group.id}
            initialSide={group.side}
            onClose={() => {
              setDetailPg(null);
              // The modal reads fresh counts; reload so the row agrees with it.
              void reloadGroups();
            }}
            onOpenSchedule={onOpenSchedule}
            deleting={deletingPg}
            onDelete={async (memberCount) => {
              const row = (bootstrap?.postcodeGroups ?? []).find((g) => g.id === group.id);
              if (row && (await deletePg(row, memberCount))) setDetailPg(null);
            }}
            onEdit={() => {
              const row = (bootstrap?.postcodeGroups ?? []).find((g) => g.id === group.id);
              setDetailPg(null);
              if (row) setEditingPg(row);
            }}
            onBindPolygons={() => {
              const row = (bootstrap?.postcodeGroups ?? []).find((g) => g.id === group.id);
              setDetailPg(null);
              if (row) setBindingTarget({ kind: 'postcodeGroup', id: row.id, label: row.name ?? '' });
            }}
          />
        )}
      </DrawerPresence>
      <DrawerPresence value={editingPg}>
        {(target) => (
          <PostcodeGroupEditModal
            row={target === 'new' ? null : target}
            bootstrap={bootstrap}
            onClose={() => setEditingPg(null)}
            onSaved={async () => { setEditingPg(null); await load(); }}
          />
        )}
      </DrawerPresence>
      <DrawerPresence value={duplicatingPg}>
        {(source) => (
          <PostcodeGroupDuplicateModal
            row={source}
            bootstrap={bootstrap}
            onClose={() => setDuplicatingPg(null)}
            onSaved={async () => { setDuplicatingPg(null); await load(); }}
          />
        )}
      </DrawerPresence>
      <DrawerPresence value={editingZn}>
        {(target) => (
          <ZoneNameEditModal
            row={target === 'new' ? null : target}
            bootstrap={bootstrap}
            onClose={() => setEditingZn(null)}
            onSaved={async () => { setEditingZn(null); await load(); }}
          />
        )}
      </DrawerPresence>
      <DrawerPresence value={editingZg}>
        {(target) => (
          <ZoneGroupEditModal
            row={target === 'new' ? null : target}
            areas={clearListAreas}
            onClose={() => setEditingZg(null)}
            onSaved={async () => { setEditingZg(null); await load(); }}
          />
        )}
      </DrawerPresence>
      <DrawerPresence value={pastingZips}>
        {(zone) => (
          <ZoneZipPasteModal
            row={zone}
            bootstrap={bootstrap}
            onClose={() => setPastingZips(null)}
            onSaved={async () => { await load(); }}
          />
        )}
      </DrawerPresence>
      {bindingTarget !== null && (
        <BindPolygonsModal
          open={true}
          onClose={() => setBindingTarget(null)}
          target={bindingTarget}
        />
      )}
    </Box>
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

  const [initial] = useState(form);
  const dirty = JSON.stringify(form) !== JSON.stringify(initial);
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
    } catch (e) { toast.show(messageWithRef(e), 'error'); }
    finally { setSaving(false); }
  };

  return (
    <DrawerShell
      opened={true}
      onClose={onClose}
      panelKey="zone-group-duplicate"
      title={`Duplicate "${row.name}"`}
      dirty={dirty}
      saving={saving}
      loadingMessage="Copying..."
      footer={(requestClose) => (
        <Group gap={8} align="center" justify="flex-end" wrap="nowrap">
          {!saving && !form.name.trim() && (
            <Text id="pg-duplicate-reason" data-testid="pg-duplicate-reason" fz="sm" c="dimmed">
              Enter a name to duplicate.
            </Text>
          )}
          <Button variant="neutral" onClick={requestClose} disabled={saving}>Cancel</Button>
          <Button
            variant="secondary"
            data-primary="true"
            data-testid="pg-duplicate-save"
            onClick={save}
            disabled={saving || !form.name.trim()}
            aria-describedby={!saving && !form.name.trim() ? 'pg-duplicate-reason' : undefined}
          >
            {saving ? 'Copying...' : 'Duplicate'}
          </Button>
        </Group>
      )}
    >
      <Box fz="sm" className={styles.s5}>
        <Text component="p" fz="xs" className={styles.s2}>
          The copy gets this {groupSingular.toLowerCase()}&apos;s zones and {memberWord}s. It does not get
          its schedules, so nothing starts serving a new area until you link it, and it does not get
          its rates.
        </Text>
        <Fld label="Name" required>
          <TextInput value={form.name} data-testid="pg-duplicate-name"
            onChange={(e) => setForm({ ...form, name: e.target.value })} />
        </Fld>
        <Fld label={depotSingular}>
          <NativeSelect value={form.depotId ?? ''}
            onChange={(e) => setForm({ ...form, depotId: e.target.value ? Number(e.target.value) : null })}>
            <option value="">-</option>
            {depotOptions(bootstrap?.depots ?? [], form.depotId).map((d) => <option key={d.id} value={d.id}>{d.label}</option>)}
          </NativeSelect>
        </Fld>
        <Fld label="Client Code (optional)">
          <TextInput type="text" styles={{ input: { textTransform: 'uppercase' } }} value={form.clientCode ?? ''}
            placeholder="blank = shared across all clients"
            onChange={(e) => setForm({ ...form, clientCode: e.target.value })} />
        </Fld>
      </Box>
    </DrawerShell>
  );
}

function plural(n: number, word: string) {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

/** Groups whose postcode, rate or schedule rows sit on another depot (UC #1152, #1153). */
function ZoneGroupHealthList({ refreshKey }: { refreshKey: unknown }) {
  const [items, setItems] = useState<ZoneGroupHealth[] | null>(null);
  useEffect(() => {
    let live = true;
    territoryService.zoneGroupHealth()
      .then((r) => { if (live) setItems(r.response); })
      .catch(() => { if (live) setItems(null); });
    return () => { live = false; };
  }, [refreshKey]);
  if (items == null) return null;
  return (
    <Box data-testid="zone-group-health" mt={16}>
      <Text component="p" fz="xs" fw={600} className={styles.s3}>Zone group health</Text>
      {items.length === 0 ? (
        <Text component="p" fz="xs" mt={4} className={styles.s2}>
          Every zone group is on one depot: its postcodes, rates and delivery schedules all match.
        </Text>
      ) : (
        <ul style={{ margin: '4px 0 0 18px', fontSize: 'var(--mantine-font-size-xs)' }}>
          {items.map((h) => (
            <li key={h.postcodeGroupId}>
              <Text component="span" fw={500}>{h.name}</Text>
              {' '}({h.depotName ?? 'no depot'}):{' '}
              {[
                h.postcodeRowsOffDepot > 0 && `${plural(h.postcodeRowsOffDepot, 'postcode row')} on another depot`,
                h.rateRowsOffDepot > 0 && `${plural(h.rateRowsOffDepot, 'rate row')} on another depot`,
                h.schedulesOnOtherRegion > 0 && `${plural(h.schedulesOnOtherRegion, 'schedule')} deliver${h.schedulesOnOtherRegion === 1 ? 's' : ''} from another depot`,
                h.duplicatePostcodes > 0 && `${plural(h.duplicatePostcodes, 'postcode')} listed twice`,
              ].filter(Boolean).join(', ')}
            </li>
          ))}
        </ul>
      )}
    </Box>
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
  const [initial] = useState(form);
  const dirty = JSON.stringify(form) !== JSON.stringify(initial);
  const askConfirm = useConfirm();
  const confirmDepotChange = async (groupId: number, depotId: number) => {
    const { response: p } = await territoryService.depotChangePreview(groupId, depotId);
    const depotName = bootstrap?.depots.find((d) => d.id === depotId)?.name ?? `#${depotId}`;
    return askConfirm({
      title: `Move to ${depotName}?`,
      confirmLabel: `Move to ${depotName}`,
      message: (
        <div data-testid="depot-change-confirm">
          <Text fz="sm">
            {plural(p.postcodeRows, 'postcode row')} and {plural(p.rateRows, 'rate row')} move to {depotName} with the group.
          </Text>
          {p.schedules.length > 0 && (
            <>
              <Text fz="sm" mt={8}>
                These schedules deliver from another {depotSingular.toLowerCase()} and will offer none of this group&apos;s postcodes until their region is {depotName}:
              </Text>
              <ul style={{ margin: '4px 0 0 18px' }}>
                {p.schedules.map((s) => (
                  <li key={s.scheduleId}>{s.name} ({s.regionName ?? 'no region'})</li>
                ))}
              </ul>
            </>
          )}
        </div>
      ),
    });
  };
  const save = async () => {
    if (hasInactiveDepot(bootstrap?.depots ?? [], [form.depotId])) { toast.show(INACTIVE_DEPOT_MESSAGE, 'error'); return; }
    setSaving(true);
    try {
      // UC #1152/#1153: a depot change moves the group's postcode and rate
      // rows with it, so say what moves and which schedules stay behind first.
      if (row && form.depotId != null && form.depotId !== row.depotId
          && !(await confirmDepotChange(row.id, form.depotId))) return;
      if (row) await territoryService.updatePostcodeGroup(row.id, form);
      else await territoryService.createPostcodeGroup(form);
      toast.show(row ? 'Group updated' : 'Group created', 'success');
      onSaved();
    } catch (e) { toast.show(messageWithRef(e), 'error'); }
    finally { setSaving(false); }
  };
  return (
    <DrawerShell
      opened={true}
      onClose={onClose}
      panelKey="zone-group-edit"
      title={row ? `Edit "${row.name}"` : `New ${groupSingular.toLowerCase()}`}
      dirty={dirty}
      saving={saving}
      loadingMessage="Saving..."
      footer={(requestClose) => (
        <Group gap={8} align="stretch" justify="flex-end" wrap="nowrap">
          <Button variant="neutral" onClick={requestClose} disabled={saving}>Cancel</Button>
          <Button variant="secondary" data-primary="true" onClick={save} disabled={saving}>
            {saving ? 'Saving...' : (row ? 'Save' : 'Create')}
          </Button>
        </Group>
      )}
    >
      <Box fz="sm" className={styles.s5}>
        <Fld label="Name" required>
          <TextInput value={form.name}
            onChange={(e) => setForm({ ...form, name: e.target.value })} />
        </Fld>
        <Fld label={depotSingular}>
          <NativeSelect value={form.depotId ?? ''}
            onChange={(e) => setForm({ ...form, depotId: e.target.value ? Number(e.target.value) : null })}>
            <option value="">-</option>
            {depotOptions(bootstrap?.depots ?? [], form.depotId).map((d) => <option key={d.id} value={d.id}>{d.label}</option>)}
          </NativeSelect>
        </Fld>
        <Fld label="Client Code (optional)">
          <TextInput type="text" styles={{ input: { textTransform: 'uppercase' } }} value={form.clientCode ?? ''}
            placeholder="e.g. ACME - blank = shared across all clients"
            onChange={(e) => setForm({ ...form, clientCode: e.target.value || null })} />
        </Fld>
      </Box>
    </DrawerShell>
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
  const [initial] = useState(form);
  const dirty = JSON.stringify(form) !== JSON.stringify(initial);
  const save = async () => {
    if (hasInactiveDepot(bootstrap?.depots ?? [], [form.locationId])) { toast.show(INACTIVE_DEPOT_MESSAGE, 'error'); return; }
    setSaving(true);
    try {
      if (row) await territoryService.updateZoneName(row.id, form);
      else await territoryService.createZoneName(form);
      toast.show(row ? 'Zone name updated' : 'Zone name created', 'success');
      onSaved();
    } catch (e) { toast.show(messageWithRef(e), 'error'); }
    finally { setSaving(false); }
  };
  return (
    <DrawerShell
      opened={true}
      onClose={onClose}
      panelKey="zone-name-edit"
      title={row ? `Edit "${row.name}"` : 'New zone name'}
      dirty={dirty}
      saving={saving}
      loadingMessage="Saving..."
      footer={(requestClose) => (
        <Group gap={8} align="stretch" justify="flex-end" wrap="nowrap">
          <Button variant="neutral" onClick={requestClose} disabled={saving}>Cancel</Button>
          <Button variant="secondary" data-primary="true" onClick={save} disabled={saving}>
            {saving ? 'Saving...' : (row ? 'Save' : 'Create')}
          </Button>
        </Group>
      )}
    >
      <Box fz="sm" className={styles.s5}>
        <Fld label="Name" required>
          <TextInput value={form.name}
            onChange={(e) => setForm({ ...form, name: e.target.value })} />
        </Fld>
        <Fld label="Zone Group">
          <NativeSelect value={form.zoneGroupId ?? ''}
            onChange={(e) => setForm({ ...form, zoneGroupId: e.target.value ? Number(e.target.value) : null })}>
            <option value="">-</option>
            {(bootstrap?.zoneGroups ?? []).map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
          </NativeSelect>
        </Fld>
        <Fld label="Location (Depot)">
          <NativeSelect value={form.locationId ?? ''}
            onChange={(e) => setForm({ ...form, locationId: e.target.value ? Number(e.target.value) : null })}>
            <option value="">-</option>
            {depotOptions(bootstrap?.depots ?? [], form.locationId).map((d) => <option key={d.id} value={d.id}>{d.label}</option>)}
          </NativeSelect>
          {form.locationId != null && <SettingsLink href={depotSettingsUrl(form.locationId)} label="Open depot in Settings" />}
        </Fld>
      </Box>
    </DrawerShell>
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
  const [initial] = useState(form);
  const dirty = JSON.stringify(form) !== JSON.stringify(initial);
  const save = async () => {
    setSaving(true);
    try {
      if (row) await territoryService.updateZoneGroup(row.id, form);
      else await territoryService.createZoneGroup(form);
      toast.show(row ? 'Zone group updated' : 'Zone group created', 'success');
      onSaved();
    } catch (e) { toast.show(messageWithRef(e), 'error'); }
    finally { setSaving(false); }
  };
  return (
    <DrawerShell
      opened={true}
      onClose={onClose}
      panelKey="us-zone-group-edit"
      title={row ? `Edit "${row.name}"` : 'New zone group'}
      dirty={dirty}
      saving={saving}
      loadingMessage="Saving..."
      footer={(requestClose) => (
        <Group gap={8} align="stretch" justify="flex-end" wrap="nowrap">
          <Button variant="neutral" onClick={requestClose} disabled={saving}>Cancel</Button>
          <Button variant="secondary" data-primary="true" onClick={save} disabled={saving}>
            {saving ? 'Saving...' : (row ? 'Save' : 'Create')}
          </Button>
        </Group>
      )}
    >
      <Box fz="sm" className={styles.s5}>
        <Fld label="Name" required>
          <TextInput value={form.name}
            onChange={(e) => setForm({ ...form, name: e.target.value })} />
        </Fld>
        <Fld label="Driver Location List">
          <NativeSelect value={form.clearListAreaId ?? ''} data-testid="zg-clear-list-area"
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
          </NativeSelect>
          {form.clearListAreaId != null && areas.some((a) => a.id === form.clearListAreaId) && (
            <SettingsLink href={driverLocationListUrl(form.clearListAreaId)} label="Open driver location list in Settings" />
          )}
        </Fld>
      </Box>
    </DrawerShell>
  );
}

/** Schedule names for one side, opening the detail filtered to that side.
 *  "None" when no schedule uses it; "N schedules" when the server sent no
 *  names. stopPropagation keeps the row's own click (which opens BOTH
 *  sides) from firing as well. */
function ScheduleNames({ names, count, testId, title, label, onClick }: {
  names?: string[]; count: number; testId: string; title: string; label: string; onClick: () => void;
}) {
  if (count === 0) return <NameList names={[]} testId={testId} label={label} />;
  if (!names || names.length === 0) {
    return (
      <Button variant="ghost" size="sm" type="button" data-testid={testId} title={title}
        onClick={(e) => { e.stopPropagation(); onClick(); }}
      >
        {count} {count === 1 ? 'schedule' : 'schedules'}
      </Button>
    );
  }
  return <NameList names={names} total={count} testId={testId} label={label} onClick={onClick} />;
}

/** Link out to the matching Configurator settings page. Renders nothing when
 *  there is no Configurator host for this origin (see lib/settingsLinks). */
function SettingsLink({ href, label }: { href: string | null; label: string }) {
  if (!href) return null;
  return (
    <Anchor href={href} target="_blank" rel="noopener noreferrer"
      className={styles.s6}>
      {label}
    </Anchor>
  );
}


function Fld({ label, required, children }: { label: string; required?: boolean; children: React.ReactNode }) {
  return (
    <div>
      <Box fw={600} mb={2} className={styles.s4}>
        {label}{required && <Text component="span" className={styles.s7}> *</Text>}
      </Box>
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
  // Unsaved input: ZIPs typed since the last successful add.
  const [sentText, setSentText] = useState('');
  const dirty = text.trim() !== '' && text !== sentText;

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
      setSentText(text);
      toast.show(
        `${res.response.added.length} zip${res.response.added.length === 1 ? '' : 's'} added`,
        'success',
      );
      onSaved();
    } catch (e) { toast.show(messageWithRef(e), 'error'); }
    finally { setSaving(false); }
  };

  return (
    <DrawerShell
      opened={true}
      onClose={onClose}
      panelKey="zone-zip-paste"
      title={`Paste ZIPs into "${row.name}"`}
      dirty={dirty}
      saving={saving}
      loadingMessage="Adding..."
      footer={(requestClose) => (
        <Group gap={8} align="stretch" justify="flex-end" wrap="nowrap">
          <Button variant="neutral" onClick={requestClose} disabled={saving}>Close</Button>
          <Button variant="secondary" data-primary="true" onClick={submit} disabled={saving}>
            {saving ? 'Adding...' : 'Add ZIPs'}
          </Button>
        </Group>
      )}
    >
      <Box fz="sm" className={styles.s5}>
        <Fld label="Zone number" required>
          <TextInput
            type="number"
            value={zoneNumber}
            onChange={(e) => setZoneNumber(e.target.value)}
            placeholder={existingNumbers.length > 1
              ? `This zone already uses ${existingNumbers.join(', ')}`
              : 'The number a schedule leg ticks'}
          />
          <Text component="p" mt={4} className={styles.s4}>
            {existingNumbers.length === 1
              ? `Prefilled from this zone's existing rows.`
              : existingNumbers.length > 1
                ? `This zone's rows carry more than one number (${existingNumbers.join(', ')}), so there is nothing to prefill.`
                : 'This zone has no numbered rows yet.'}
          </Text>
        </Fld>

        <Fld label="ZIPs">
          <Textarea
            minRows={8}
            styles={{ input: { fontFamily: 'var(--mantine-font-family-monospace)' } }}
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder={'64030, 65201\n63501 64429'}
          />
          <Text component="p" mt={4} className={styles.s4}>
            Commas, spaces, semicolons or new lines. Four digits are padded to five,
            duplicates are dropped, and a ZIP already in another zone is added here as
            well rather than moved.
          </Text>
        </Fld>

        <label className={styles.s8}>
          <Checkbox
            size="xs"
            checked={allowShared}
            onChange={(e) => setAllowShared(e.target.checked)}
          />
          <span>
            Allow a number another zone at this depot already uses. A schedule ticking it
            would then serve both zones, which is legitimate but widens coverage, so it is
            off unless you ask for it.
          </span>
        </label>

        {result && (
          <Box bdrs="sm" bd="1px solid var(--dd-outline-variant)" p={8} className={styles.s9}>
            <Box fw={600} className={styles.s3}>Result</Box>
            <div>Added: {result.added.length === 0 ? 'none' : result.added.join(', ')}</div>
            <Box className={styles.s2}>
              Already in this zone: {result.alreadyInThisZone.length === 0
                ? 'none' : result.alreadyInThisZone.join(', ')}
            </Box>
            {result.ignored.length > 0 && (
              <Box className={styles.s10}>
                Not a ZIP, so skipped: {result.ignored.join(', ')}
              </Box>
            )}
          </Box>
        )}
      </Box>
    </DrawerShell>
  );
}
