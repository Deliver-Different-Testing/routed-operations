import { Copy, Search, Trash2, User as UserIcon, X } from 'lucide-react';
import { Icon } from '../components/common/icon/Icon';
import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useSearchParams } from 'react-router';
import {
  schedulesV2Keys,
  useSchedulesV2Bundles,
  useSchedulesV2List,
} from '../hooks/queries/useSchedulesV2';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { useConfirm } from '../context/ConfirmContext';
import {
  schedulesV2Service,
  type ScheduleBundle,
  type SchedulesV2Type,
} from '../services/schedulesV2Service';
import {
  scheduleService,
  type ScheduleGroupSummary,
} from '../services/scheduleService';
import { ScheduleDetailModal, type OverrideEditContext } from '../components/schedules-new/ScheduleDetailModal';
import { ClientMultiPicker } from '../components/schedules-new/ClientMultiPicker';
import { DepotMultiPicker } from '../components/schedules-new/DepotMultiPicker';
import { AttachClientsModal } from '../components/schedules-new/AttachClientsModal';
import { NewScheduleModal } from '../components/schedules-new/NewScheduleModal';
import { CopyScheduleModal } from '../components/schedules-new/CopyScheduleModal';
import { Modal } from '../components/common/Modal';
import { BundleModal } from '../components/schedules-new/BundleModal';
import { depotLabel, postcodeGroupLabel, postcodePluralLabel } from '../lib/tenantLabels';
// Territory maintenance, reused verbatim from the legacy /schedules page.
// Those three tabs are the ONLY surface that maintains the zone / zip /
// zone-group / depot rows themselves (BulkZonePostcode, ZoneZip, ZoneName,
// ZoneGroup, tblBulkRegion), and they lived on a page scheduled for
// retirement once ops sign off on this one. Picking a schedule's active
// zones is a different thing and already lives in the detail modal's
// Coverage tab; this is the data those ticks choose from.
import { ZonesTab } from './schedules/ZonesTab';
import { ZoneGroupsTab } from './schedules/ZoneGroupsTab';
import { DepotsTab } from './schedules/DepotsTab';
import { PricingTab } from './schedules/PricingTab';
import { LinehaulTab } from './schedules/LinehaulTab';
import { TextInput, Textarea, UnstyledButton, Box, Text, Group, Checkbox, VisuallyHidden, Tabs, Badge, Radio } from '@mantine/core';
import { EMPTY_FILTERS, hasActiveFilters, parseFilters, writeFilters, type ScheduleFilters } from './schedulesFilters';
import { Button } from '../components/common/Button';
import classes from './SchedulesNew.module.css';

// Schedules NEW - Steve's 2026-09-08 id-keyed multi-client schedules
// view (KEVIN-NEW-SCHEDULES-VIEW-MULTI-CLIENT-2026-09-08). Uses the
// standard Routed Operations light theme (matches Configurator +
// legacy Schedules); Steve's mockup was aspirational but every real
// content page in the shell is light, so we mirror that convention
// and add a per-tab theme toggle later if operators ask for one.
//
// Perf notes:
//  - Tables paginate at PAGE_SIZE rows. Rendering all 2000+ schedules
//    at once trashes layout on resize.
//  - Tab-count pills read from the ACTIVE tab's own React Query cache
//    only. Non-active tabs render a plain label; we do NOT prefetch a
//    count list per tab (that fanned out 3-4 heavy queries on mount).
//  - Detail modal query disables retry so a slow endpoint surfaces
//    the error immediately instead of blocking the spinner for the
//    full retry backoff.

// Pricing spec 3.1. Linehaul is its own tab rather than a Pricing sub-view
// because a run is a depot-to-depot leg with no zone group, which is the
// point Marcus made on 15 Oct; the zone group banner must not show above it.
type Tab = 'schedules' | 'bundles' | 'zonegroups' | 'pricing' | 'linehaul';

const TABS: Tab[] = ['schedules', 'bundles', 'zonegroups', 'pricing', 'linehaul'];

function isTab(v: string | null): v is Tab {
  return v != null && (TABS as string[]).includes(v);
}

/** Sub-views inside the Zone groups tab (pricing spec 3.2: ZoneGroupsTab,
 *  ZonesTab and DepotsTab are re-homed as sub-views, not as sibling tabs). */
type ZoneGroupsView = 'groups' | 'zones' | 'depots';

const ZONE_GROUP_VIEWS: ZoneGroupsView[] = ['groups', 'zones', 'depots'];

/** Sub-view labels. Depots are the same DB entity on both tenants under
 *  different operator words, so that one reads from tenantLabels.
 *  ZG5 / D3 (Marcus 11 Nov): on NZ the "zones" view is a list of every
 *  postcode with its group and zone, so it reads "Postcodes" there. US
 *  keeps "Zones": its grid is ZoneZip rows under zone names, and nobody
 *  has asked for a change on US.
 *
 *  The first view is NOT symmetric. On NZ it holds postcode groups. On US
 *  the postcode-group section is hidden (Steve 23 Oct: US resolves
 *  zip -> ZoneName -> LocationId and never reads BulkZonePostcodeGroup),
 *  so what remains there is the US ZoneGroup and ZoneName grids. Labelling
 *  that pill "Zip Groups" would point at the one thing the view no longer
 *  shows, so it reads "Zone Groups" on US. */
function zoneGroupsViewLabel(v: ZoneGroupsView, isUs: boolean): string {
  if (v === 'groups') return isUs ? 'Zone Groups' : postcodeGroupLabel(false, true);
  if (v === 'depots') return depotLabel(isUs, true);
  return isUs ? 'Zones' : postcodePluralLabel(false);
}

const DAY_LABELS: Array<{ n: number; label: string }> = [
  { n: 1, label: 'M' },
  { n: 2, label: 'T' },
  { n: 3, label: 'W' },
  { n: 4, label: 'T' },
  { n: 5, label: 'F' },
  { n: 6, label: 'S' },
  { n: 7, label: 'S' },
];

const PAGE_SIZE = 50;

export default function SchedulesNew() {
  const user = useAuth();
  const isUs = user.isUsTenant;
  const [searchParams, setSearchParams] = useSearchParams();
  // Pricing spec 3.1: "Tabs are local state, not routes; keep that, but add
  // ?tab= so a pricing link can be shared." So the tab stays out of the route
  // table and is read from / written to the query string instead. An unknown
  // or absent ?tab= falls back to Schedules rather than rendering nothing.
  const tab: Tab = isTab(searchParams.get('tab')) ? (searchParams.get('tab') as Tab) : 'schedules';
  const setTab = (next: Tab) => {
    setSearchParams(
      (prev) => {
        const nextParams = new URLSearchParams(prev);
        if (next === 'schedules') nextParams.delete('tab');
        else nextParams.set('tab', next);
        return nextParams;
      },
      { replace: true },
    );
  };
  // Sub-view inside the Zone groups tab. Local state only: the spec asks for
  // ?tab= on the tab, not on the sub-view.
  const [zoneGroupsView, setZoneGroupsView] = useState<ZoneGroupsView>('groups');
  // Keep-alive for the territory sub-views. ZoneGroupsTab and ZonesTab each
  // bootstrap the whole territory payload on mount, which on a NZ tenant is
  // every BulkZonePostcode row; unmounting on every sub-view switch would
  // refetch it each time. The schedule tabs stay conditionally rendered -
  // they are React Query backed, so their cache already survives a switch.
  const [mountedViews, setMountedViews] = useState<Set<ZoneGroupsView>>(() => new Set(['groups']));
  const selectZoneGroupsView = (next: ZoneGroupsView) => {
    setZoneGroupsView(next);
    setMountedViews((prev) => (prev.has(next) ? prev : new Set(prev).add(next)));
  };
  const viewHidden = (v: ZoneGroupsView) => (zoneGroupsView === v ? '' : 'hidden');
  // Sync openScheduleId with the ?edit=<id> query param so schedule
  // detail modals get sharable URLs and survive page reload.
  const openScheduleId = useMemo(() => {
    const raw = searchParams.get('edit');
    if (!raw) return null;
    const n = Number(raw);
    // Number.isInteger rejects 0.5 / NaN / Infinity - integer-only ids
    // per the DB PK contract. Audit HIGH #7 (2026-09-17).
    return Number.isInteger(n) && n > 0 ? n : null;
  }, [searchParams]);
  const setOpenScheduleId = (id: number | null) => {
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (id == null) next.delete('edit');
        else next.set('edit', String(id));
        return next;
      },
      { replace: true },
    );
  };
  // Kevin 2026-09-25: modal open-mode. The base ?edit=<id> URL param
  // still drives the schedule id; a separate piece of local state
  // carries the override-mode client context (not URL-persisted because
  // override state is transient and the client picker isn't sharable
  // via a link today). Both nested-row clicks and the Clients tab
  // "Edit / Configure override" buttons converge on setOverrideMode()
  // together with the same setOpenScheduleId().
  const [overrideMode, setOverrideMode] = useState<OverrideEditContext | null>(null);
  const openBase = (id: number | null) => {
    setOverrideMode(null);
    setOpenScheduleId(id);
  };
  const openOverride = (id: number, client: OverrideEditContext) => {
    setOverrideMode(client);
    setOpenScheduleId(id);
  };
  const closeModal = () => {
    setOverrideMode(null);
    setOpenScheduleId(null);
  };
  const [attachScheduleId, setAttachScheduleId] = useState<number | null>(null);
  const [newScheduleOpen, setNewScheduleOpen] = useState(false);

  // Tab count badges (Steve's mockup). Each tab shows its total row
  // count in a pill so operators see the workload at a glance.
  // - Schedules: total from the paginated list envelope (pageSize=1
  //   means we don't fetch the whole list just for the count; the
  //   Schedules tab itself has its own list query with the full
  //   pageSize=50, so this doesn't duplicate work meaningfully).
  // - Schedule Bundles: full-list length. Small enough
  //   (dozens, not thousands) that this is cheap.
  const schedulesCountQuery = useSchedulesV2List({ page: 0, pageSize: 1 });
  const bundlesCountQuery = useSchedulesV2Bundles();
  const schedulesCount = schedulesCountQuery.data?.total ?? null;
  const bundlesCount = bundlesCountQuery.data?.length ?? null;

  return (
    // AppLayout's <main> is `overflow-hidden` so each page owns its
    // own scroll container. Dashboard uses `h-full ... overflow-auto`;
    // we follow the same pattern.
    <Box h="100%" p="md" className={classes.box1}>
      <header className={classes.el1}>
        <Box className={classes.box2}>
          <h1 className={classes.el2}>Schedules</h1>
          <Text component="p" fz="xs" maw="42rem" className={classes.text1}>
            One schedule, many clients. Each schedule has its own id; clients
            are attached to it, overrides stay linked to their base, and the
            recurring routes and linehaul runs that deliver it sit alongside
            instead of on a separate page. Zone groups maintains the{' '}
            {postcodeGroupLabel(isUs, true).toLowerCase()}, zones and{' '}
            {depotLabel(isUs, true).toLowerCase()} that schedules point at.
          </Text>
        </Box>
        {/* New Schedule belongs to the schedule tabs only. Under Zone groups
            the primary action is "+ Add group / postcode", which each
            sub-view renders itself. */}
        <Box miw={140} ta="right">
          {tab !== 'zonegroups' && tab !== 'linehaul' && tab !== 'pricing' && (
            <Button variant="primary" size="md"
              type="button"
              onClick={() => setNewScheduleOpen(true)}
            >
              + New Schedule
            </Button>
          )}
        </Box>
      </header>

      <Box className={classes.box3}>
        <Tabs value={tab} onChange={(v) => v && setTab(v as Tab)}>
          <Tabs.List aria-label="Schedules sections">
            <Tabs.Tab value="schedules" rightSection={<CountBadge count={schedulesCount} />}>Schedules</Tabs.Tab>
            <Tabs.Tab value="bundles" rightSection={<CountBadge count={bundlesCount} />}>Schedule Bundles</Tabs.Tab>
            {/* Territory maintenance (pricing spec 3.1). No count: the
                sub-views own their own fetch, and prefetching the territory
                payload just to render a number is the fan-out the note at
                the top of this file warns about. */}
            <Tabs.Tab value="zonegroups">Zone groups</Tabs.Tab>
            <Tabs.Tab value="pricing">Pricing</Tabs.Tab>
            <Tabs.Tab value="linehaul">Linehaul</Tabs.Tab>
          </Tabs.List>
        </Tabs>
      </Box>

      {tab === 'schedules' && (
        <SchedulesTab
          onRowClick={openBase}
          onOverrideRowClick={openOverride}
          onAttachClients={setAttachScheduleId}
        />
      )}
      {tab === 'bundles' && <ScheduleBundlesTab onScheduleClick={openBase} />}
      {tab === 'pricing' && <PricingTab />}
      {tab === 'linehaul' && <LinehaulTab />}

      {tab === 'zonegroups' && (
        <Box className={classes.box4}>
          {/* Sub-view switcher. Deliberately a different control from the
              tab bar above (pills, not underlined tabs) so the nesting is
              visible: these three sit INSIDE Zone groups. */}
          <Radio.Group
            value={zoneGroupsView}
            onChange={(v) => selectZoneGroupsView(v as ZoneGroupsView)}
            aria-label="Zone groups view"
          >
            <Group gap="md" wrap="nowrap">
              {ZONE_GROUP_VIEWS.map((v) => (
                <Radio key={v} value={v} label={zoneGroupsViewLabel(v, isUs)} />
              ))}
            </Group>
          </Radio.Group>

          {mountedViews.has('groups') && (
            <div className={viewHidden('groups')}><ZoneGroupsTab onOpenSchedule={openBase} /></div>
          )}
          {mountedViews.has('zones') && (
            <div className={viewHidden('zones')}><ZonesTab /></div>
          )}
          {mountedViews.has('depots') && (
            <div className={viewHidden('depots')}><DepotsTab /></div>
          )}
        </Box>
      )}

      <ScheduleDetailModal
        scheduleId={openScheduleId}
        onClose={closeModal}
        onAttachClients={setAttachScheduleId}
        onOpenSchedule={openBase}
        onOpenOverride={openOverride}
        overrideMode={overrideMode}
      />
      <AttachClientsModal
        scheduleId={attachScheduleId}
        onClose={() => setAttachScheduleId(null)}
        includeInactive
      />
      <NewScheduleModal
        open={newScheduleOpen}
        onClose={() => setNewScheduleOpen(false)}
      />
    </Box>
  );
}

// ─── Schedules tab ──────────────────────────────────────────────────

function SchedulesTab({
  onRowClick,
  onOverrideRowClick,
  onAttachClients,
}: {
  onRowClick: (id: number) => void;
  /** Kevin 2026-09-25: nested override row click. Opens the same
   *  ScheduleDetailModal but in override-edit mode. */
  onOverrideRowClick: (scheduleId: number, client: OverrideEditContext) => void;
  onAttachClients: (id: number) => void;
}) {
  const user = useAuth();
  const tenantId = user.currentTenantId ?? 0;
  // `'overrides'` is a UI-only fourth chip layered over the three
  // backend-recognised values in SchedulesV2Type. The server does not
  // know about it - we ask the server for 'all' when it's active and
  // then filter the returned rows client-side to those with at least
  // one override row (same client-side-over-current-page pattern as
  // the depot filter below). Kevin 2026-09-25.
  // Filters live in the URL (?type=&q=&depot=&clients=) so a view survives
  // opening a modal, a refresh and sharing the link.
  const [searchParams, setSearchParams] = useSearchParams();
  const filters = useMemo(() => parseFilters(searchParams), [searchParams]);
  const type = filters.type;
  const depotFilter = filters.depots;
  const viewAsClientIds = filters.clientIds;
  const patchFilters = (patch: Partial<ScheduleFilters>) =>
    setSearchParams((prev) => writeFilters(prev, { ...parseFilters(prev), ...patch }), { replace: true });
  const setType = (t: ScheduleFilters['type']) => patchFilters({ type: t });
  const setDepotFilter = (depots: string[]) => patchFilters({ depots });
  const setViewAsClientIds = (clientIds: number[]) => patchFilters({ clientIds });
  const [q, setQ] = useState(filters.q);
  // Debounced mirror of q, fed to the query key. Fires the backend
  // 250ms after the last keystroke instead of on every character.
  // Audit HIGH #13 (2026-09-17): the pickers already debounce, the
  // main list search did not.
  const [debouncedQ, setDebouncedQ] = useState(filters.q.trim());
  useEffect(() => {
    const t = window.setTimeout(() => setDebouncedQ(q.trim()), 250);
    return () => window.clearTimeout(t);
  }, [q]);
  // Mirror the settled search text into the URL.
  useEffect(() => {
    if (debouncedQ !== parseFilters(searchParams).q.trim()) patchFilters({ q: debouncedQ });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [debouncedQ]);
  // Multi-select depot filter. Empty array = "All depots" (no filter).
  // Was previously a single string 'all' | depot-name; changed to
  // string[] so operators can filter by multiple depots at once
  // (Kevin 2026-09-17).
  const [page, setPage] = useState(0);
  // SP2 (Nisa 2.2): a client view hides the "All clients" schedules unless
  // the operator asks for them, so the client's own schedules stand out.
  const [showAllClientsSchedules, setShowAllClientsSchedules] = useState(false);
  const [copySource, setCopySource] = useState<ScheduleGroupSummary | null>(null);
  const query = useSchedulesV2List({
    // 'overrides' is a client-side filter (not a backend value); ask
    // the server for 'all' and prune below.
    type: type === 'overrides' ? 'all' : type,
    q: debouncedQ || undefined,
    clientIds: viewAsClientIds.length > 0 ? viewAsClientIds : undefined,
    // S1: filtered on the server before paging, so the total and page
    // count reflect the depot choice.
    depots: depotFilter.length > 0 ? depotFilter : undefined,
    hideAllClients: viewAsClientIds.length > 0 && !showAllClientsSchedules,
    page,
    pageSize: PAGE_SIZE,
  });

  // When viewing as a single client, tag each visible schedule with
  // why it's bookable (override / shared / default) per Steve's §5
  // resolution rule. Skip the query in multi-client mode - the source
  // tag is ambiguous when the union of two clients produces the row.
  const singleClientId = viewAsClientIds.length === 1 ? viewAsClientIds[0] : null;
  const sourceQuery = useQuery({
    queryKey: schedulesV2Keys.clientScheduleSources(tenantId, singleClientId ?? 0),
    queryFn: () =>
      singleClientId ? schedulesV2Service.clientSchedules(singleClientId) : Promise.resolve([]),
    enabled: singleClientId != null,
    staleTime: 30_000,
  });
  const sourceByScheduleId = useMemo(() => {
    const m = new Map<number, 'override' | 'shared' | 'default'>();
    for (const row of sourceQuery.data ?? []) m.set(row.scheduleId, row.source);
    return m;
  }, [sourceQuery.data]);
  const qc = useQueryClient();
  const toast = useToast();
  const confirm = useConfirm();

  const retireMut = useMutation({
    mutationFn: (id: number) => schedulesV2Service.retire(id),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: schedulesV2Keys.listAll(tenantId)});
      toast.show('Schedule retired.', 'success');
    },
    onError: (e: Error) => toast.show(`Retire failed: ${e.message}`, 'error'),
  });

  // Row-level AutoBook toggle. Fires the same endpoint the detail
  // modal Save would use so no drift between the two write paths.
  // Optimistic - flip the cache immediately so the pill feels
  // instant, then invalidate on settle so the server value wins.
  const autoBookMut = useMutation({
    mutationFn: ({ id }: { id: number; name: string | null }) => scheduleService.toggleAutoBook(id),
    onMutate: async ({ id }) => {
      await qc.cancelQueries({ queryKey: schedulesV2Keys.listAll(tenantId)});
      const previous = qc.getQueriesData<{ rows: ScheduleGroupSummary[]; total: number }>(
        { queryKey: schedulesV2Keys.listAll(tenantId)},
      );
      for (const [key, data] of previous) {
        if (!data) continue;
        qc.setQueryData(key, {
          ...data,
          rows: data.rows.map((r) =>
            r.scheduleId === id ? { ...r, autoBook: !r.autoBook } : r,
          ),
        });
      }
      return { previous };
    },
    onError: (e: Error, vars, ctx) => {
      // Roll back the optimistic flip if the server rejected.
      if (ctx?.previous) for (const [key, data] of ctx.previous) qc.setQueryData(key, data);
      toast.show(`Could not change AutoBook on "${vars.name ?? `#${vars.id}`}": ${e.message}`, 'error');
    },
    onSettled: () => {
      qc.invalidateQueries({ queryKey: schedulesV2Keys.listAll(tenantId)});
    },
  });
  const handleToggleAutoBook = (row: ScheduleGroupSummary) => autoBookMut.mutate({ id: row.scheduleId, name: row.name });

  // F21 (Steve 2026-09-20): row-level Active toggle. Independent of the
  // AutoBook toggle above. Optimistic pattern mirrors AutoBook: flip
  // the cache immediately, roll back on failure, invalidate on settle.
  const isActiveMut = useMutation({
    mutationFn: ({ id, isActive }: { id: number; isActive: boolean; name: string | null }) =>
      schedulesV2Service.toggleIsActive(id, isActive),
    onMutate: async ({ id, isActive }) => {
      await qc.cancelQueries({ queryKey: schedulesV2Keys.listAll(tenantId)});
      const previous = qc.getQueriesData<{ rows: ScheduleGroupSummary[]; total: number }>(
        { queryKey: schedulesV2Keys.listAll(tenantId)},
      );
      for (const [key, data] of previous) {
        if (!data) continue;
        qc.setQueryData(key, {
          ...data,
          rows: data.rows.map((r) =>
            r.scheduleId === id ? { ...r, isActive } : r,
          ),
        });
      }
      return { previous };
    },
    onError: (e: Error, vars, ctx) => {
      if (ctx?.previous) for (const [key, data] of ctx.previous) qc.setQueryData(key, data);
      toast.show(`Could not change Active on "${vars.name ?? `#${vars.id}`}": ${e.message}`, 'error');
    },
    onSettled: () => {
      qc.invalidateQueries({ queryKey: schedulesV2Keys.listAll(tenantId)});
    },
  });
  const handleToggleIsActive = async (row: ScheduleGroupSummary) => {
    if (row.isActive) {
      const n = row.clientCount;
      const ok = await confirm({
        title: 'Turn off schedule?',
        message: `Turn off "${row.name ?? `#${row.scheduleId}`}"? It stops being bookable${n > 0 ? ` for its ${n} client${n === 1 ? '' : 's'}` : ''} until you turn it back on.`,
        confirmLabel: 'Turn off',
        danger: true,
      });
      if (!ok) return;
    }
    isActiveMut.mutate({ id: row.scheduleId, isActive: !row.isActive, name: row.name });
  };

  // Copy is triggered via CopyScheduleModal (rendered below). The row
  // action just puts the source row into state; the modal owns the
  // mutation + POST wire.
  const handleCopy = (row: ScheduleGroupSummary) => setCopySource(row);

  const handleRetire = async (row: ScheduleGroupSummary) => {
    const ok = await confirm({
      title: 'Retire schedule?',
      message: `Retire "${row.name}" (#${row.scheduleId})? Sets RetiredUtc on the header - existing bookings + history stay; the schedule stops appearing on live paths immediately.`,
      confirmLabel: 'Retire',
      danger: true,
    });
    if (!ok) return;
    retireMut.mutate(row.scheduleId);
  };

  // Backend returns a paged envelope; the server owns page + total.
  // The depot filter is applied server-side (S1); only the
  // overrides-only chip still prunes the current page.
  const serverRows = query.data?.rows ?? [];
  const serverTotal = query.data?.total ?? 0;

  // Depot options: prefer the full tenant depot list from
  // /api/schedules/lookups so operators can filter by depots that
  // don't happen to be represented in the current page. Falls back to
  // the set-derived approach if lookups hasn't loaded.
  const lookupsQuery = useQuery({
    queryKey: schedulesV2Keys.lookups(tenantId),
    queryFn: () => scheduleService.lookups().then((r) => r.response),
    staleTime: 5 * 60_000,
  });
  // Every depot, inactive ones included: a filter has to reach schedules that
  // still sit on a retired depot. The picker marks them "(inactive)". The
  // filter matches by name, so a name shared with an active depot is not marked.
  const inactiveDepotNames = useMemo(() => {
    const depots = lookupsQuery.data?.depots ?? [];
    const activeNames = new Set(depots.filter((d) => d.active !== false).map((d) => d.name));
    return new Set(depots.filter((d) => d.active === false && !activeNames.has(d.name)).map((d) => d.name));
  }, [lookupsQuery.data]);
  const depotOptions = useMemo(() => {
    if (lookupsQuery.data?.depots?.length) {
      return Array.from(new Set(lookupsQuery.data.depots.map((d) => d.name)))
        .filter((n) => !!n)
        .sort((a, b) => a.localeCompare(b));
    }
    // Fallback: derive from the current page.
    const set = new Set<string>();
    for (const s of serverRows) {
      if (s.pickupDepotName) set.add(s.pickupDepotName);
      if (s.regionName) set.add(s.regionName);
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [lookupsQuery.data, serverRows]);

  const filtered = useMemo(() => {
    let rows = serverRows;
    // Overrides-only chip: keep just base schedules that have at least
    // one nested override row. The base + its overrides stay together
    // in the render because ScheduleRow emits its nested <tr>s inline.
    if (type === 'overrides') {
      rows = rows.filter((s) => (s.overrides?.length ?? 0) > 0);
    }
    return rows;
  }, [serverRows, type]);

  const clearFilters = () => {
    setQ('');
    setDebouncedQ('');
    patchFilters(EMPTY_FILTERS);
    setPage(0);
  };

  // Server pagination: total from server, page rows from current fetch.
  const pageCount = Math.max(1, Math.ceil(serverTotal / PAGE_SIZE));
  const boundedPage = Math.min(page, pageCount - 1);
  const pageRows = filtered;

  return (
    <Box bd="1px solid var(--dd-outline-variant)" bdrs="sm" p="md" className={classes.box5}>
      <Box pos="relative">
        <Text component="span" pos="absolute" left={10} className={classes.text2}>
          <Icon lucide={Search} size={14} />
        </Text>
        <TextInput w="100%"
          type="search"
          placeholder="Search schedules by name, ID, route, client or run..."
          value={q}
          onChange={(e) => { setQ(e.target.value); setPage(0); }}
        />
      </Box>

      <Group gap="md">
        <Group gap={8} wrap="nowrap">
          <Text component="span" fz="xs" className={classes.text3}>View as</Text>
          <ClientMultiPicker
            selected={viewAsClientIds}
            onChange={(ids) => { setViewAsClientIds(ids); setPage(0); }}
            placeholder="All schedules"
            panelTitle="View as clients"
            triggerWidth="w-44"
            compact
          />
          {viewAsClientIds.length > 0 && (
            <label className={classes.showAllClients}>
              <Checkbox
                size="xs"
                checked={showAllClientsSchedules}
                onChange={(e) => { setShowAllClientsSchedules(e.currentTarget.checked); setPage(0); }}
              />
              Show All clients schedules
            </label>
          )}
        </Group>

        <Radio.Group
          value={type}
          onChange={(v) => { setType(v as ScheduleFilters['type']); setPage(0); }}
          aria-label="Schedule type"
        >
          <Group gap="md" wrap="nowrap">
            <Radio value="all" label="All" />
            <Radio value="default" label="Defaults" />
            <Radio value="shared" label="Shared" />
            <Radio value="overrides" label="Overrides" />
          </Group>
        </Radio.Group>

        <Group gap={8} wrap="nowrap">
          <Text component="span" fz="xs" className={classes.text3}>Depot</Text>
          <DepotMultiPicker
            selected={depotFilter}
            options={depotOptions}
            onChange={(names) => { setDepotFilter(names); setPage(0); }}
            placeholder="All depots"
            panelTitle="Filter by depot"
            triggerWidth="w-44"
            inactive={inactiveDepotNames}
          />
        </Group>

        <Text component="span" ml="auto" fz="xs" className={classes.text1} role="status" aria-live="polite">
          {query.data
            ? viewAsClientIds.length > 0
              ? `View as ${viewAsClientIds.length} client${viewAsClientIds.length === 1 ? '' : 's'} - ${serverTotal} bookable`
              : `Showing ${pageRows.length} of ${serverTotal} schedule${serverTotal === 1 ? '' : 's'}`
            : ''}
        </Text>
      </Group>

      {hasActiveFilters({ type, q: debouncedQ, depots: depotFilter, clientIds: viewAsClientIds }) && (
        <Group gap={8} wrap="wrap" aria-label="Applied filters" role="group">
          {type !== 'all' && (
            <FilterChip label={`Type: ${type === 'default' ? 'Defaults' : type === 'shared' ? 'Shared' : 'Overrides'}`} onRemove={() => { setType('all'); setPage(0); }} />
          )}
          {debouncedQ && (
            <FilterChip label={`Search: "${debouncedQ}"`} onRemove={() => { setQ(''); setDebouncedQ(''); patchFilters({ q: '' }); setPage(0); }} />
          )}
          {viewAsClientIds.length > 0 && (
            <FilterChip label={`View as ${viewAsClientIds.length} client${viewAsClientIds.length === 1 ? '' : 's'}`} onRemove={() => { setViewAsClientIds([]); setPage(0); }} />
          )}
          {depotFilter.map((d) => (
            <FilterChip key={d} label={`Depot: ${d}`} onRemove={() => { setDepotFilter(depotFilter.filter((x) => x !== d)); setPage(0); }} />
          ))}
          <UnstyledButton type="button" fz="xs" c="var(--mantine-color-brand-text, inherit)" td="underline" onClick={clearFilters}>
            Clear all
          </UnstyledButton>
        </Group>
      )}
      {query.isLoading && (
        <Box fz="sm" py="xl" ta="center" className={classes.text1}>Loading schedules...</Box>
      )}
      {query.isError && (
        <Box fz="sm" c="red" py="xl" ta="center">
          Failed to load schedules: {(query.error as Error).message}
        </Box>
      )}
      {query.data && filtered.length === 0 && (
        <Box fz="sm" py="xl" ta="center" className={classes.text1}>
          {hasActiveFilters({ type, q: debouncedQ, depots: depotFilter, clientIds: viewAsClientIds }) ? 'No schedules match these filters.' : 'No schedules yet.'}
          {hasActiveFilters({ type, q: debouncedQ, depots: depotFilter, clientIds: viewAsClientIds }) && (
            <Box mt={8}>
              <Button variant="neutral" size="sm" type="button" onClick={clearFilters}>Clear filters</Button>
            </Box>
          )}
        </Box>
      )}
      {pageRows.length > 0 && (
        <>
          <SchedulesTable
            rows={pageRows}
            sourceByScheduleId={singleClientId ? sourceByScheduleId : null}
            onRowClick={onRowClick}
            onOverrideRowClick={onOverrideRowClick}
            onAttachClients={onAttachClients}
            onRetire={handleRetire}
            onCopy={handleCopy}
            onToggleAutoBook={handleToggleAutoBook}
            // Audit HIGH #4 (2026-09-17): rapid clicks on the toggle
            // fire concurrent mutations that race. Disable the toggle
            // for whichever id is currently in flight.
            autoBookPendingId={autoBookMut.isPending ? autoBookMut.variables?.id ?? null : null}
            onToggleIsActive={handleToggleIsActive}
            isActivePendingId={isActiveMut.isPending ? isActiveMut.variables?.id ?? null : null}
          />
          <Pager
            page={boundedPage}
            pageCount={pageCount}
            total={serverTotal}
            onPage={setPage}
          />
        </>
      )}
      <CopyScheduleModal
        source={copySource}
        onClose={() => setCopySource(null)}
        onSuccess={() => toast.show('Schedule copied.', 'success')}
      />
    </Box>
  );
}

function FilterChip({ label, onRemove }: { label: string; onRemove: () => void }) {
  return (
    <Group gap={4} wrap="nowrap" bd="1px solid var(--dd-outline-variant)" bdrs="sm" pl={8} pr={2} py={1} fz="xs">
      <span>{label}</span>
      <UnstyledButton type="button" aria-label={`Remove filter: ${label}`} onClick={onRemove} display="inline-flex" p={4}>
        <Icon lucide={X} size={12} />
      </UnstyledButton>
    </Group>
  );
}

// ─── Pagination ─────────────────────────────────────────────────────

function Pager({
  page,
  pageCount,
  total,
  onPage,
}: {
  page: number;
  pageCount: number;
  total: number;
  onPage: (n: number) => void;
}) {
  if (pageCount <= 1) return null;
  const start = page * PAGE_SIZE + 1;
  const end = Math.min((page + 1) * PAGE_SIZE, total);
  return (
    <Group gap={0} justify="space-between" wrap="nowrap" fz="xs" pt={8} className={classes.group3}>
      <span>
        {start}-{end} of {total}
      </span>
      <Group gap={4} wrap="nowrap">
        <PagerBtn disabled={page === 0} onClick={() => onPage(0)}>« First</PagerBtn>
        <PagerBtn disabled={page === 0} onClick={() => onPage(page - 1)}>‹ Prev</PagerBtn>
        <Text component="span" px="sm">
          Page {page + 1} of {pageCount}
        </Text>
        <PagerBtn disabled={page >= pageCount - 1} onClick={() => onPage(page + 1)}>Next ›</PagerBtn>
        <PagerBtn disabled={page >= pageCount - 1} onClick={() => onPage(pageCount - 1)}>Last »</PagerBtn>
      </Group>
    </Group>
  );
}

function PagerBtn({
  disabled,
  onClick,
  children,
}: {
  disabled: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <Button variant="neutral" size="sm"
      type="button"
      disabled={disabled}
      onClick={onClick}
    >
      {children}
    </Button>
  );
}

// ─── Table + row rendering ──────────────────────────────────────────

function SchedulesTable({
  rows,
  sourceByScheduleId,
  onRowClick,
  onOverrideRowClick,
  onAttachClients,
  onRetire,
  onCopy,
  onToggleAutoBook,
  autoBookPendingId,
  onToggleIsActive,
  isActivePendingId,
}: {
  rows: ScheduleGroupSummary[];
  sourceByScheduleId?: Map<number, 'override' | 'shared' | 'default'> | null;
  onRowClick: (id: number) => void;
  onOverrideRowClick: (scheduleId: number, client: OverrideEditContext) => void;
  onAttachClients: (id: number) => void;
  onRetire: (row: ScheduleGroupSummary) => void;
  onCopy: (row: ScheduleGroupSummary) => void;
  onToggleAutoBook: (row: ScheduleGroupSummary) => void;
  autoBookPendingId: number | null | undefined;
  onToggleIsActive: (row: ScheduleGroupSummary) => void;
  isActivePendingId: number | null | undefined;
}) {
  return (
    // Scroll container gives the sticky <thead> something to stick
    // within. Height caps at the viewport so a 50-row page scrolls
    // internally while the surrounding page stays put.
    <Box pos="relative" className={classes.box6}>
      <table className={classes.el4}>
        {/* Explicit column widths - without these, the table auto-layouts on
            intrinsic content and overflows the container (the reason we
            previously had a horizontal scrollbar). Percentages sum >100
            deliberately; table-fixed distributes the shortfall. */}
        <VisuallyHidden component="caption">Schedules</VisuallyHidden>
        <colgroup>
          {/* Column widths sum to 100%. Active column (Steve F21) added
              alongside AutoBook: Active gates whether the schedule is
              bookable at all; AutoBook gates book-now vs stage. Sizes
              trimmed from Name / Clients / Roster to make room. */}
          <col style={{ width: '22%' }} />
          <col style={{ width: '9%' }} />
          <col style={{ width: '17%' }} />
          <col style={{ width: '8%' }} />
          <col style={{ width: '7%' }} />
          <col style={{ width: '10%' }} />
          <col style={{ width: '7%' }} />
          <col style={{ width: '6%' }} />
          <col style={{ width: '7%' }} />
          <col style={{ width: '7%' }} />
        </colgroup>
        {/* Sticky header per audit HIGH #2 (2026-09-17). Was scrolling
            out of view once operators paged past ~15 rows. Wrapper div
            below gives it a scroll container to stick within. */}
        <thead className={classes.el5}>
          <tr>
            <th scope="col" className={classes.headCell1}>Name</th>
            <th scope="col" className={classes.headCell1}>Days</th>
            <th scope="col" className={classes.headCell1}>Route</th>
            <th scope="col" className={classes.headCell1}>Window</th>
            <th scope="col" className={classes.headCell1}>Cut-off</th>
            <th scope="col" className={classes.headCell1}>Clients</th>
            <th scope="col" className={classes.headCell1}>Roster</th>
            <th scope="col" className={classes.headCell1}>Active</th>
            <th scope="col" className={classes.headCell1}>AutoBook</th>
            <th scope="col" className={classes.headCell1}>Actions</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((s) => (
            <ScheduleRow
              key={s.scheduleId}
              row={s}
              sourceTag={sourceByScheduleId?.get(s.scheduleId) ?? null}
              onOpen={onRowClick}
              onOverrideOpen={onOverrideRowClick}
              onAttachClients={onAttachClients}
              onRetire={onRetire}
              onCopy={onCopy}
              onToggleAutoBook={onToggleAutoBook}
              autoBookPending={autoBookPendingId === s.scheduleId}
              onToggleIsActive={onToggleIsActive}
              isActivePending={isActivePendingId === s.scheduleId}
            />
          ))}
        </tbody>
      </table>
    </Box>
  );
}

function ScheduleRow({
  row: s,
  sourceTag,
  onOpen,
  onOverrideOpen,
  onAttachClients,
  onRetire,
  onCopy,
  onToggleAutoBook,
  autoBookPending,
  onToggleIsActive,
  isActivePending,
}: {
  row: ScheduleGroupSummary;
  sourceTag: 'override' | 'shared' | 'default' | null;
  onOpen: (id: number) => void;
  onOverrideOpen: (scheduleId: number, client: OverrideEditContext) => void;
  onAttachClients: (id: number) => void;
  onRetire: (row: ScheduleGroupSummary) => void;
  onCopy: (row: ScheduleGroupSummary) => void;
  onToggleAutoBook: (row: ScheduleGroupSummary) => void;
  autoBookPending: boolean;
  onToggleIsActive: (row: ScheduleGroupSummary) => void;
  isActivePending: boolean;
}) {
  const window = s.windowStart && s.windowEnd ? `${s.windowStart}-${s.windowEnd}` : '-';
  const cutoff = formatCutoff(s.monCutoffHours, s.otherCutoffHours);
  const originLabel = s.pickupDepotName ?? (s.originType === 'direct' ? 'Direct' : 'Client address');
  // Nested override rows (Steve nested-override brief 2026-09-24). One
  // per client that owns a delta on this schedule; each nested <tr>
  // routes the operator back to the same detail modal so the Client
  // Overrides tab is one click away. Falls through to [] on legacy
  // rows that pre-date the field.
  const overrides = s.overrides ?? [];
  return (
    <>
    <tr
      onClick={() => onOpen(s.scheduleId)}
      className={classes.row1}
    >
      <td className={classes.cell1}>
        <Group gap={8} wrap="nowrap">
          <UnstyledButton
            type="button"
            ta="left"
            fz="xs"
            fw={600}
            className={classes.text4}
            onClick={(e) => { e.stopPropagation(); onOpen(s.scheduleId); }}
          >
            {s.name ?? '(unnamed)'}
          </UnstyledButton>
          {sourceTag && <SourceTag source={sourceTag} />}
        </Group>
        <Box mt={2} lh={1.25} className={classes.box7}>
          {/* Shape indicator (collapse plan 4.2). It rides on the name
              cell's metadata line rather than beside the day pills: that
              cell is sized for five pills and the chip either wrapped,
              losing its first characters, or overflowed into the Origin
              column. Deliberately quiet either way, because an old-shape
              schedule is not broken, it has just not been saved since the
              collapse shipped. */}
          {s.isCollapsed && (
            <Text
              title={s.occurrencesAhead != null
                ? `One row for the whole schedule. Offers ${s.occurrencesAhead} upcoming runs.`
                : 'One row for the whole schedule.'}
              component="span" mr={4} px={4} bdrs="sm" tt="uppercase" bd="1px solid var(--dd-outline-variant)" className={classes.text5}
              data-testid="schedule-collapsed-chip"
            >
              1-row
            </Text>
          )}
          {`#${s.scheduleId}${s.description ? ` · ${s.description}` : ''}`}
        </Box>
      </td>
      <td className={classes.cell1}>
        <DayPills active={s.activeDays} />
      </td>
      <td className={classes.cell2}>
        {/* pickupDepotName is null for client AND direct origin, so the
            stored originType decides which of the two labels to show
            (2026-10-08). A depot name still wins when there is one. */}
        {s.regionName ? `${originLabel} to ${s.regionName}` : originLabel}
      </td>
      <td className={classes.cell3}>{window}</td>
      <td className={classes.cell3}>{cutoff}</td>
      <td className={classes.cell1}><ClientChips row={s} /></td>
      <td className={classes.cell1}>
        <RosterChips routeCount={s.routeCount} linehaulHint={s.linehaulHint} />
      </td>
      <td
        className={classes.cell1}
        onClick={(e) => e.stopPropagation()}
        data-testid={`schedule-active-cell-${s.scheduleId}`}
      >
        <ToggleSwitch
          label={`Active: ${s.name ?? `#${s.scheduleId}`}`}
          on={s.isActive === true}
          onClick={() => onToggleIsActive(s)}
          disabled={isActivePending}
        />
      </td>
      <td className={classes.cell1} onClick={(e) => e.stopPropagation()}>
        <ToggleSwitch
          label={`AutoBook: ${s.name ?? `#${s.scheduleId}`}`}
          on={s.autoBook === true}
          onClick={() => onToggleAutoBook(s)}
          disabled={autoBookPending}
        />
      </td>
      <td className={classes.cell1}>
        <Group gap={4} align="stretch" wrap="nowrap" onClick={(e) => e.stopPropagation()}>
          <ActionIcon
            label="Configure for client"
            icon="user"
            onClick={() => onAttachClients(s.scheduleId)}
          />
          <ActionIcon
            label="Copy schedule"
            icon="copy"
            onClick={() => onCopy(s)}
          />
          <ActionIcon
            label="Retire schedule"
            icon="trash"
            onClick={() => onRetire(s)}
          />
        </Group>
      </td>
    </tr>
    {overrides.map((o) => (
      <OverrideNestedRow
        key={`${s.scheduleId}-o-${o.clientId}`}
        baseRow={s}
        override={o}
        onOpenOverride={onOverrideOpen}
        onAttachClients={onAttachClients}
        onCopy={onCopy}
      />
    ))}
    </>
  );
}

/**
 * Nested override row under a base schedule (Steve nested-override brief
 * 2026-09-24, Kevin mockup pass 2026-09-25).
 *
 * Layout:
 *  - NAME  : indented; small "o" marker; line 1 repeats the base
 *            schedule name; line 2 (xs muted) is "Based on #<baseId>"
 *            plus the delta labels joined by " . " when present.
 *  - DAYS / ORIGIN / DEST / WINDOW / CUT-OFF : all render "-" (a plain
 *            hyphen). Overrides inherit these from the base today.
 *  - CLIENTS: single client-code chip for the one client that owns
 *            this override. Same neutral pill styling as base rows.
 *  - ROSTER / ACTIVE / AUTOBOOK: "as base" placeholder text - the
 *            override table has no independent fields for these yet.
 *  - ACTIONS: same three icons as the base row, but Attach + Copy are
 *            wired to the BASE (attach more clients / copy the base
 *            schedule); Trash is greyed out because deleting from an
 *            override row would misleadingly retire the whole base.
 *
 * Row click still opens the ScheduleDetailModal for the base
 * scheduleId. Operators tab across to Clients from there to edit the
 * specific override.
 */
function OverrideNestedRow({
  baseRow: s,
  override: o,
  onOpenOverride,
  onAttachClients,
  onCopy,
}: {
  baseRow: ScheduleGroupSummary;
  override: NonNullable<ScheduleGroupSummary['overrides']>[number];
  /** Kevin 2026-09-25: opens the ScheduleDetailModal in override-edit
   *  mode for this override's client, not the base schedule editor. */
  onOpenOverride: (scheduleId: number, client: OverrideEditContext) => void;
  onAttachClients: (id: number) => void;
  onCopy: (row: ScheduleGroupSummary) => void;
}) {
  const baseScheduleId = s.scheduleId;
  const subtitle = o.deltaLabels.length > 0
    ? `Based on #${baseScheduleId} · ${o.deltaLabels.join(' · ')}`
    : `Based on #${baseScheduleId}`;
  const openThisOverride = () =>
    onOpenOverride(baseScheduleId, {
      clientId: o.clientId,
      clientCode: o.clientCode,
      clientName: o.clientName,
      deltaLabels: o.deltaLabels,
    });
  return (
    <tr
      onClick={openThisOverride}
      className={classes.row2}
    >
      <td className={classes.cell4}>
        <Group gap={8} wrap="nowrap">
          <Text
            component="span" display="inline-flex" w={16} h={16} bd="1px solid var(--dd-outline-variant)" fw={600} className={classes.text6}
            title="Client override"
          >
            o
          </Text>
          <Text component="span" fz="xs" fw={600} className={classes.text4}>
            {s.name ?? '(unnamed)'}
          </Text>
        </Group>
        <Box mt={2} lh={1.25} className={classes.box7}>
          {subtitle}
        </Box>
      </td>
      <td className={classes.cell1}><Text component="span" className={classes.text1}>-</Text></td>
      <td className={classes.cell1}><Text component="span" className={classes.text1}>-</Text></td>
      <td className={classes.cell1}><Text component="span" className={classes.text1}>-</Text></td>
      <td className={classes.cell1}><Text component="span" className={classes.text1}>-</Text></td>
      <td className={classes.cell1}>
        <Text
          component="span" display="inline-block" fw={500} bd="1px solid var(--dd-outline-variant)" px={6} py={1} bdrs="sm" className={classes.text7}
          title={o.clientName ?? o.clientCode}
        >
          {o.clientCode ?? `#${o.clientId}`}
        </Text>
      </td>
      <td className={classes.cell1}>
        <Text component="span" fs="italic" className={classes.box7}>as base</Text>
      </td>
      <td className={classes.cell1}>
        <Text component="span" fs="italic" className={classes.box7}>as base</Text>
      </td>
      <td className={classes.cell1}>
        <Text component="span" fs="italic" className={classes.box7}>as base</Text>
      </td>
      <td className={classes.cell1}>
        <Group gap={4} align="stretch" wrap="nowrap" onClick={(e) => e.stopPropagation()}>
          <ActionIcon
            label="Configure base schedule for client"
            icon="user"
            onClick={() => onAttachClients(baseScheduleId)}
          />
          <ActionIcon
            label="Copy base schedule"
            icon="copy"
            onClick={() => onCopy(s)}
          />
          <ActionIcon
            label="Retire from base row - not available on override"
            icon="trash"
            disabled
          />
        </Group>
      </td>
    </tr>
  );
}

function formatCutoff(mon: number | null, other: number | null): string {
  if (mon == null && other == null) return '-';
  if (mon != null && other != null) return `${mon}/${other}h`;
  if (mon != null) return `${mon}h`;
  return `${other}h`;
}

function DayPills({ active }: { active: number[] }) {
  const set = new Set(active);
  return (
    <Group gap={1} align="stretch" wrap="nowrap">
      {DAY_LABELS.map(({ n, label }) => (
        <span
          key={n}
          className={`${classes.text8} ${
            set.has(n)
              ? classes.text9
              : classes.text10
          }`}
        >
          {label}
        </span>
      ))}
    </Group>
  );
}

function SourceTag({ source }: { source: 'override' | 'shared' | 'default' }) {
  const styles = source === 'override'
    ? classes.tagOverride
    : source === 'shared'
      ? classes.tagShared
      : classes.tagDefault;
  const label = source === 'override' ? 'Own override' : source === 'shared' ? 'Shared' : 'Default';
  return (
    <span
      title="Why this schedule is bookable for the selected client (Steve's §5 resolution rule)."
      className={`${classes.text11} ${styles}`}
    >
      {label}
    </span>
  );
}

/** Exported for its render test (D2 badge). */
export function ClientChips({ row }: { row: ScheduleGroupSummary }) {
  // Spec 6.1 rule 4. This used to read "clientCount === 0 && legacyClientId
  // == null", which is the same inference the modal made and is wrong for a
  // default that has clients configured on it: the row dropped the "All
  // clients" chip and showed the client codes instead, so the list said the
  // schedule was client-specific when the header says every client can book
  // it. The flag is the answer; the count is a separate fact about the same
  // schedule and now renders alongside it.
  //
  // `isDefault` is optional on the DTO for legacy payloads, where absent
  // means true, so the fallback keeps the old reading for a cached response
  // that pre-dates the field.
  const isDefault = row.isDefault ?? (row.clientCount === 0 && row.legacyClientId == null);
  if (isDefault) {
    return (
      <Group gap={4}>
        <Text component="span" bg="var(--mantine-color-green-light)" c="green" bd="1px solid var(--dd-outline-variant)" px={6} py={1} bdrs="sm" fw={500} className={classes.text12}>
          All clients
        </Text>
        {row.clientCount > 0 && (
          <Text
            component="span" className={classes.text13}
            title={`Every client can book this schedule. ${row.clientCount}`
              + `${row.clientCount === 1 ? 'client has' : 'clients have'} it `
              + `configured, which does not restrict who else can book it.`}
          >
            +{row.clientCount} configured
          </Text>
        )}
      </Group>
    );
  }
  const codes = row.linkedClientCodes.length > 0
    ? row.linkedClientCodes
    : row.legacyClientCode
      ? [row.legacyClientCode]
      : [];
  const overflow = row.clientCount - codes.length;
  return (
    <Group gap={4} maw="20rem">
      {codes.map((code) => (
        <Text
          key={code}
          component="span" fw={500} bd="1px solid var(--dd-outline-variant)" px={6} py={1} bdrs="sm" className={classes.text7}
        >
          {code}
        </Text>
      ))}
      {overflow > 0 && (
        <Text component="span" className={classes.text13}>+{overflow}</Text>
      )}
      {row.blockDefaults && (
        <Text
          component="span" fw={500} bg="var(--mantine-color-orange-light)" c="orange" bd="1px solid var(--dd-outline-variant)" px={6} py={1} bdrs="sm" className={classes.text14}
          title="D2: these clients do not see the default schedules on this lane (same delivery depot, origin depot and speed) while this schedule is active."
          data-testid={`row-${row.scheduleId}-hides-defaults`}
        >
          Hides defaults
        </Text>
      )}
    </Group>
  );
}

function RosterChips({ routeCount, linehaulHint }: { routeCount: number; linehaulHint: string | null }) {
  if (routeCount === 0 && !linehaulHint) {
    return <Text component="span" className={classes.box7}>-</Text>;
  }
  return (
    <Group gap={4}>
      {routeCount > 0 && (
        <Text component="span" fw={500} bd="1px solid var(--dd-outline-variant)" px={6} py={1} bdrs="sm" className={classes.text15}>
          {routeCount} route{routeCount === 1 ? '' : 's'}
        </Text>
      )}
      {linehaulHint && (
        <Text component="span" fw={500} bg="var(--mantine-color-orange-light)" c="orange" bd="1px solid var(--dd-outline-variant)" px={6} py={1} bdrs="sm" className={classes.text14}>
          {linehaulHint}
        </Text>
      )}
    </Group>
  );
}

function ToggleSwitch({
  label,
  on,
  onClick,
  disabled,
}: {
  /** What the switch controls and for which row, e.g. "Active: Weekday run". */
  label: string;
  on: boolean;
  /** When set, the toggle becomes an interactive button. Click calls
   *  onClick with the target boolean (the value the toggle would flip
   *  to). Callers own the row's stopPropagation so a click here does
   *  not also trigger a row-level navigation. */
  onClick?: (next: boolean) => void;
  disabled?: boolean;
}) {
  const clickable = !!onClick && !disabled;
  const cls = `${classes.toggle} ${on ? classes.toggleOn : classes.toggleOff} ${clickable ? classes.toggleClickable : ''} ${disabled ? classes.toggleDisabled : ''}`;
  const knob = (
    <span
      className={`${classes.text16} ${
        on ? classes.knobOn : ''
      }`}
    />
  );
  if (!clickable) {
    return (
      <div className={cls} title={`${label} - ${on ? 'on' : 'off'}`}>
        {knob}
      </div>
    );
  }
  return (
    <UnstyledButton
      type="button"
      className={cls}
      title={`${label} - ${on ? 'on, click to turn off' : 'off, click to turn on'}`}
      role="switch"
      aria-checked={on}
      aria-label={label}
      onClick={(e) => {
        e.stopPropagation();
        onClick!(!on);
      }}
      disabled={disabled}
    >
      {knob}
    </UnstyledButton>
  );
}

function ActionIcon({
  label,
  icon,
  onClick,
  disabled,
}: {
  label: string;
  icon: 'user' | 'copy' | 'trash';
  onClick?: () => void;
  /** Explicit disabled state for icons that render but should not be
   *  clickable (e.g. Trash on an override row). Renders with an
   *  opacity-40 muted look and swallows clicks. */
  disabled?: boolean;
}) {
  const glyph = icon === 'user' ? UserIcon : icon === 'copy' ? Copy : Trash2;
  const clickable = !!onClick && !disabled;
  return (
    <UnstyledButton
      type="button"
      onClick={clickable ? onClick : undefined}
      disabled={!clickable}
      title={label}
      aria-label={label}
      className={`${classes.unstyledbutton1} ${
        disabled
          ? classes.unstyledbutton2
          : clickable
            ? classes.unstyledbutton3
            : classes.unstyledbutton4
      }`}
    >
      <Icon lucide={glyph} size={14} />
    </UnstyledButton>
  );
}

// ─── Tab + pill bits ────────────────────────────────────────────────

/** Row-count badge beside a tab label. Null hides it (count still loading). */
function CountBadge({ count }: { count: number | null }) {
  if (count == null) return null;
  return <Badge size="sm" variant="light">{count.toLocaleString()}</Badge>;
}

// ─── Schedule Bundles tab ───────────────────────────────────────────
//
// Steve 2026-10-16 (SCHEDULE-BUNDLES-UI-2026-10-16): the overview stays a
// list; everything else happens in BundleModal (schedules on the left,
// clients on the right, searchable pickers, no ids typed). The previous
// expand-in-place card + window.prompt flows are gone.

function ScheduleBundlesTab({ onScheduleClick }: { onScheduleClick: (id: number) => void }) {
  const query = useSchedulesV2Bundles();
  const [createOpen, setCreateOpen] = useState(false);
  const [openBundleId, setOpenBundleId] = useState<number | null>(null);

  return (
    <Box bd="1px solid var(--dd-outline-variant)" bdrs="sm" p="lg" className={classes.box8}>
      <Group gap={0} justify="space-between" wrap="nowrap">
        <Text component="p" fz="xs" fs="italic" maw="48rem" className={classes.text1}>
          A bundle is a named set of schedules, like a rate card in Settings. Open one to see
          its schedules and clients; adding a client links it to every client-specific member
          in one go. The link table stays the only record of who uses what.
        </Text>
        <Button variant="primary" size="md"
          type="button"
          onClick={() => setCreateOpen(true)}
        >
          + New bundle
        </Button>
      </Group>

      {query.isLoading && (
        <Box fz="sm" py="xl" ta="center" className={classes.text1}>Loading bundles...</Box>
      )}
      {query.isError && (
        <Box fz="sm" c="red" py="xl" ta="center">
          Failed to load bundles: {(query.error as Error).message}
        </Box>
      )}
      {query.data && query.data.length === 0 && (
        <Box fz="sm" py="xl" ta="center" className={classes.text1}>
          No schedule bundles yet. Click <strong>+ New bundle</strong> to create one.
        </Box>
      )}
      {query.data && query.data.length > 0 && (
        <table className={classes.el6}>
          <thead className={classes.el7}>
            <tr>
              <th className={classes.headCell2}>Bundle</th>
              <th className={classes.headCell2}>Schedules</th>
              <th className={classes.headCell2}>Clients</th>
              <th className={classes.headCell2}>Status</th>
              <th className={classes.headCell3} />
            </tr>
          </thead>
          <tbody>
            {query.data.map((b) => (
              <tr
                key={b.bundleId}
                className={classes.row3}
                onClick={() => setOpenBundleId(b.bundleId)}
              >
                <td className={classes.headCell3}>
                  <Box fw={500} className={classes.text4}>{b.name}</Box>
                  {b.description && <Box className={classes.box7}>{b.description}</Box>}
                </td>
                <td className={classes.cell5}>
                  <div>{b.scheduleCount}</div>
                  <Box maw="28rem" className={classes.box9} title={b.scheduleNames.join(', ')}>
                    {b.scheduleNames.join(' - ')}
                  </Box>
                </td>
                <td className={classes.cell5}>{b.clientCount}</td>
                <td className={classes.headCell3}>
                  <span
                    className={`${classes.text20} ${
                      b.isActive
                        ? classes.text21
                        : classes.text22
                    }`}
                  >
                    {b.isActive ? 'Active' : 'Inactive'}
                  </span>
                </td>
                <td className={classes.cell6}>
                  <Button variant="neutral" size="sm"
                    type="button"
                    onClick={(e) => { e.stopPropagation(); setOpenBundleId(b.bundleId); }}
                  >
                    Open
                  </Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      <CreateBundleModal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        onCreated={(bundleId) => {
          setCreateOpen(false);
          setOpenBundleId(bundleId);
        }}
      />
      <BundleModal
        bundleId={openBundleId}
        onClose={() => setOpenBundleId(null)}
        onScheduleClick={onScheduleClick}
      />
    </Box>
  );
}

function CreateBundleModal({
  open,
  onClose,
  onCreated,
}: {
  open: boolean;
  onClose: () => void;
  onCreated: (bundleId: number) => void;
}) {
  const toast = useToast();
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [error, setError] = useState<string | null>(null);

  const createMut = useMutation({
    mutationFn: () =>
      schedulesV2Service.createBundle({
        name: name.trim(),
        description: description.trim() || undefined,
        scheduleIds: [],
      }),
    onSuccess: (r) => {
      setName('');
      setDescription('');
      setError(null);
      onCreated(r.bundleId);
    },
    onError: (e: Error) => setError(e.message),
  });

  const cancel = () => { setName(''); setDescription(''); setError(null); onClose(); };
  return (
    <Modal
      open={open}
      onClose={onClose}
      title="New schedule bundle"
      size="md"
      footer={
        <>
          <Button variant="neutral" size="sm" type="button" onClick={cancel}>
            Cancel
          </Button>
          <Button variant="primary" size="sm"
            type="button"
            onClick={() => createMut.mutate()}
            disabled={createMut.isPending || name.trim().length === 0}
          >
            {createMut.isPending ? 'Creating...' : 'Create bundle'}
          </Button>
        </>
      }
    >
      <Box className={classes.box4}>
        {error && (
          <Box fz="xs" c="red" bd="1px solid var(--dd-outline-variant)" bdrs="sm" px="sm" py={8} className={classes.box10}>
            {error}
          </Box>
        )}
        <label className={classes.label1}>
          <Text component="span" fz="xs" tt="uppercase" className={classes.text3}>Name</Text>
          <TextInput mt={4} w="100%"
            type="text"
            autoFocus
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="AKL medical overnight bundle"
          />
        </label>
        <label className={classes.label1}>
          <Text component="span" fz="xs" tt="uppercase" className={classes.text3}>Description</Text>
          <Textarea mt={4} w="100%"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            rows={2}
            placeholder="What a new medical client gets on day one..."
          />
        </label>
        <Text component="p" fz="xs" fs="italic" className={classes.text1}>
          The bundle opens straight after it is created so you can add schedules and clients.
        </Text>
      </Box>
    </Modal>
  );
  // toast import kept for downstream extensions (attach clients etc)
  void toast;
}
