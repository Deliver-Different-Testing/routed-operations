import { Copy, Trash2, User as UserIcon, X } from 'lucide-react';
import { Pager } from '../components/common/Pager';
import { Icon } from '../components/common/icon/Icon';
import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useSearchParams } from 'react-router';
import {
  schedulesV2Keys,
  useSchedulesV2Bundles,
  useSchedulesV2List,
  scheduleRowSwitchKey,
} from '../hooks/queries/useSchedulesV2';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { useConfirm } from '../context/ConfirmContext';
import {
  schedulesV2Service,
  type ScheduleBundle,
  type SchedulesV2Type,
  type SchedulesV2Sort,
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
import { DrawerShell } from '../components/dialog/DrawerShell';
import { BundleModal } from '../components/schedules-new/BundleModal';
import { postcodeGroupLabel, postcodePluralLabel } from '../lib/tenantLabels';
// Territory maintenance, reused verbatim from the legacy /schedules page.
// Those two tabs are the ONLY surface that maintains the zone / zip /
// zone-group rows themselves (BulkZonePostcode, ZoneZip, ZoneName,
// ZoneGroup), and they lived on a page scheduled for
// retirement once ops sign off on this one. Picking a schedule's active
// zones is a different thing and already lives in the detail modal's
// Coverage tab; this is the data those ticks choose from.
import { ZonesTab } from './schedules/ZonesTab';
import { ZoneGroupsTab } from './schedules/ZoneGroupsTab';
import { PricingTab } from './schedules/PricingTab';
import { LinehaulTab } from './schedules/LinehaulTab';
import { TextInput, Textarea, UnstyledButton, Box, Text, Group, Checkbox, VisuallyHidden, Tabs, Badge, Radio, Switch, Table, SegmentedControl, Stack } from '@mantine/core';
import { EMPTY_FILTERS, hasActiveFilters, parseFilters, sortFor, writeFilters, type ActiveFilter, type ScheduleFilters } from './schedulesFilters';
import { useListFilters, useOptimisticSearchParams } from '../hooks/useListFilters';
import { FilterLabel, ListFrame } from '../components/common/list-frame/ListFrame';
import { anyFieldMatches } from '../lib/wildcardMatch';
import { ChangedByLine, ZoneNote } from '../components/common/ChangedByLine';
import { CheckMultiSelect } from '../components/common/CheckMultiSelect';
import { NameList } from '../components/common/NameList';
import { SortTh } from '../components/common/SortHeader';
import { nextSort, sortRows, type SortDir } from '../lib/listSort';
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

/** Sub-views inside the Zone groups tab (pricing spec 3.2: ZoneGroupsTab
 *  and ZonesTab are re-homed as sub-views, not as sibling tabs). The Depots
 *  sub-view went in spec 2026-12-09 B2: its only job beyond a read-only list
 *  was the per-client depot limit, whose table held no rows on any tenant. */
type ZoneGroupsView = 'groups' | 'zones';

const ZONE_GROUP_VIEWS: ZoneGroupsView[] = ['groups', 'zones'];

/** Sub-view labels.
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
        // A tab change drops every list filter (schedulesFilters keys), so one
        // tab's search or picks never leak into another and a shared link stays clean.
        const nextParams = next === tab ? new URLSearchParams(prev) : writeFilters(prev, EMPTY_FILTERS);
        if (next === 'schedules') nextParams.delete('tab');
        else nextParams.set('tab', next);
        // Spec A6: run= and client= open a run on the Linehaul tab; they mean nothing elsewhere.
        if (next !== 'linehaul') { nextParams.delete('run'); nextParams.delete('client'); }
        return nextParams;
      },
      { replace: true },
    );
  };
  // Sub-view inside the Zone groups tab, in the URL as ?view=zones (absent =
  // groups) so a pasted link opens the same sub-view.
  // Optimistic so the radio shows the pick on the click (FE6).
  const [viewParams, setViewParams] = useOptimisticSearchParams();
  const zoneGroupsView: ZoneGroupsView = parseFilters(viewParams).view;
  const setZoneGroupsView = (next: ZoneGroupsView) =>
    setViewParams((prev) => {
      // A sub-view switch starts that sub-view with no filters.
      const p = writeFilters(prev, { ...EMPTY_FILTERS, view: next });
      return p;
    });
  // Keep-alive for the territory sub-views. ZoneGroupsTab and ZonesTab each
  // bootstrap the whole territory payload on mount, which on a NZ tenant is
  // every BulkZonePostcode row; unmounting on every sub-view switch would
  // refetch it each time. The schedule tabs stay conditionally rendered -
  // they are React Query backed, so their cache already survives a switch.
  const [mountedViews, setMountedViews] = useState<Set<ZoneGroupsView>>(() => new Set([zoneGroupsView]));
  const selectZoneGroupsView = (next: ZoneGroupsView) => {
    setZoneGroupsView(next);
    setMountedViews((prev) => (prev.has(next) ? prev : new Set(prev).add(next)));
  };
  // Hide with the [hidden] attribute, not a 'hidden' class: there is no .hidden
  // rule since Tailwind went (styles/base.css only styles [hidden]), so a class
  // left every visited sub-view on screen, stacked (spec 2026-12-09 M1).
  const viewHidden = (v: ZoneGroupsView) => zoneGroupsView !== v;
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
  // FE3: the badge counts ACTIVE schedules, the list's default view. The
  // status line under the filters names the view it counts, so an Inactive
  // or All view is never read against this number.
  const schedulesCountQuery = useSchedulesV2List({ page: 0, pageSize: 1, active: 'active' });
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
            {postcodeGroupLabel(isUs, true).toLowerCase()} and zones that
            schedules point at.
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
            <Tabs.Tab value="schedules" rightSection={<CountBadge count={schedulesCount} label="active schedules" />}>Schedules</Tabs.Tab>
            <Tabs.Tab value="bundles" rightSection={<CountBadge count={bundlesCount} label="bundles" />}>Schedule Bundles</Tabs.Tab>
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
              visible: these two sit INSIDE Zone groups. */}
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
            <div hidden={viewHidden('groups')}><ZoneGroupsTab onOpenSchedule={openBase} active={!viewHidden('groups')} /></div>
          )}
          {mountedViews.has('zones') && (
            <div hidden={viewHidden('zones')}><ZonesTab /></div>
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
  // `'overrides'` goes to the server, which keeps base schedules with at
  // least one override before total and paging (FE7, rule 9).
  // Filters live in the URL (?type=&q=&depot=&clients=&active=&speeds=
  // &allclients=&page=, see schedulesFilters.ts) so a view survives opening a
  // modal, a refresh and sharing the link. Any filter change goes back to page 1.
  const { filters, patch: patchFilters, q, setQ, debouncedQ, clear: clearListFilters, clearSearch } = useListFilters();
  const type = filters.type;
  const depotFilter = filters.depots;
  const viewAsClientIds = filters.clientIds;
  const activeFilter = filters.active;
  const speedFilter = filters.speedIds;
  const page = filters.page;
  const setPage = (p: number) => patchFilters({ page: p });
  const setType = (t: ScheduleFilters['type']) => patchFilters({ type: t });
  const setDepotFilter = (depots: string[]) => patchFilters({ depots });
  const setViewAsClientIds = (clientIds: number[]) => patchFilters({ clientIds });
  // SP2 (Nisa 2.2): a client view hides the "All clients" schedules unless
  // the operator asks for them, so the client's own schedules stand out.
  // Local mirror of ?allclients= so the checkbox flips on the click itself;
  // the data router applies the URL write a tick later.
  const [showAllClientsSchedules, setShowAllClientsSchedules] = useState(filters.showAllClients);
  useEffect(() => { setShowAllClientsSchedules(filters.showAllClients); }, [filters.showAllClients]);
  const [copySource, setCopySource] = useState<ScheduleGroupSummary | null>(null);
  const scheduleSort = SCHEDULE_SORTS.find((k) => k === filters.sort);
  const onSort = (key: string) => patchFilters(nextSort(filters, key));
  const query = useSchedulesV2List({
    type,
    q: debouncedQ || undefined,
    clientIds: viewAsClientIds.length > 0 ? viewAsClientIds : undefined,
    // S1: filtered on the server before paging, so the total and page
    // count reflect the depot choice.
    depots: depotFilter.length > 0 ? depotFilter : undefined,
    hideAllClients: viewAsClientIds.length > 0 && !showAllClientsSchedules,
    // FE3: Active view and speeds are filtered on the server before total
    // and paging, like depots. `*` in q is a wildcard on the server.
    active: activeFilter,
    speedIds: speedFilter.length > 0 ? speedFilter : undefined,
    page,
    pageSize: PAGE_SIZE,
    // Rule 9: server sort over the whole result. No sort = today's order.
    sort: scheduleSort,
    dir: scheduleSort ? filters.dir : undefined,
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
    mutationKey: scheduleRowSwitchKey,
    mutationFn: ({ id }: { id: number; name: string | null }) => scheduleService.toggleAutoBook(id),
    onMutate: async ({ id }) => {
      // Drop the cached detail: a drawer seeded from the old copy would write
      // the old switch back on Save. Its next read waits for this request.
      qc.removeQueries({ queryKey: schedulesV2Keys.detail(tenantId, id) });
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
      toast.show(`Couldn’t change AutoBook on "${vars.name ?? `#${vars.id}`}": ${e.message}`, 'error');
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
    mutationKey: scheduleRowSwitchKey,
    mutationFn: ({ id, isActive }: { id: number; isActive: boolean; name: string | null }) =>
      schedulesV2Service.toggleIsActive(id, isActive),
    onMutate: async ({ id, isActive }) => {
      // Drop the cached detail: a drawer seeded from the old copy would write
      // the old switch back on Save. Its next read waits for this request.
      qc.removeQueries({ queryKey: schedulesV2Keys.detail(tenantId, id) });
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
    onError: (_e: Error, vars, ctx) => {
      if (ctx?.previous) for (const [key, data] of ctx.previous) qc.setQueryData(key, data);
      // Plain message, no raw server text; the switch is already back as it was.
      toast.show(`Couldn't change Active on "${vars.name ?? `#${vars.id}`}". It is back as it was; please try again.`, 'error');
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

  // Speed filter options: every tenant speed from the same lookups call.
  const speedOptions = useMemo(
    () => (lookupsQuery.data?.speeds ?? [])
      .filter((sp) => !!sp.name)
      .map((sp) => ({ value: String(sp.id), label: sp.name }))
      .sort((a, b) => a.label.localeCompare(b.label)),
    [lookupsQuery.data],
  );
  const speedName = (id: number) => lookupsQuery.data?.speeds?.find((sp) => sp.id === id)?.name ?? `#${id}`;

  // Every filter, including Overrides, runs on the server.
  const filtered = serverRows;

  const clearFilters = clearListFilters;
  const anyFilter = hasActiveFilters({ ...filters, q: debouncedQ });
  // Active is the default view and the switch above says so; the caption
  // names the other two views in words.
  const viewWord = activeFilter === 'inactive' ? 'inactive ' : '';
  const viewSuffix = activeFilter === 'all' ? ' (active and inactive)' : '';

  // Server pagination: total from server, page rows from current fetch.
  const pageCount = Math.max(1, Math.ceil(serverTotal / PAGE_SIZE));
  const boundedPage = Math.min(page, pageCount - 1);
  const pageRows = filtered;

  return (
    <Box bd="1px solid var(--dd-outline-variant)" bdrs="sm" p="md" className={classes.box5}>
      <ListFrame
        label="Schedules list"
        testId="schedules-list"
        search={{
          value: q,
          onChange: setQ,
          label: 'Search schedules',
          placeholder: 'Search schedules by name, ID, speed, route, client or run... (* = any text)',
        }}
        filters={
          <>
            <SegmentedControl
              size="xs"
              aria-label="Active filter"
              data-testid="schedules-active-filter"
              value={activeFilter}
              onChange={(v) => patchFilters({ active: v as ActiveFilter })}
              data={[
                { value: 'active', label: 'Active' },
                { value: 'inactive', label: 'Inactive' },
                { value: 'all', label: 'All' },
              ]}
            />
            <Group gap={8} wrap="nowrap">
              <FilterLabel>View as</FilterLabel>
              <ClientMultiPicker
                selected={viewAsClientIds}
                onChange={(ids) => setViewAsClientIds(ids)}
                placeholder="All schedules"
                panelTitle="View as clients"
                compact
              />
              {viewAsClientIds.length > 0 && (
                <label className={classes.showAllClients}>
                  <Checkbox
                    size="xs"
                    checked={showAllClientsSchedules}
                    onChange={(e) => {
                      const on = e.currentTarget.checked;
                      setShowAllClientsSchedules(on);
                      patchFilters({ showAllClients: on });
                    }}
                  />
                  Show All clients schedules
                </label>
              )}
            </Group>

            <Radio.Group
              value={type}
              onChange={(v) => setType(v as ScheduleFilters['type'])}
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
              <FilterLabel>Speed</FilterLabel>
              <CheckMultiSelect
                size="xs"
                w={200}
                aria-label="Filter by speed"
                data={speedOptions}
                value={speedFilter.map(String)}
                onChange={(v) => patchFilters({ speedIds: v.map(Number).filter((n) => Number.isInteger(n) && n > 0) })}
                placeholder="All speeds"
                nothingFoundMessage={speedOptions.length === 0 ? 'No speeds defined.' : 'No speeds match.'}
                data-testid="speed-multi-picker"
              />
            </Group>

            <Group gap={8} wrap="nowrap">
              <FilterLabel>Depot</FilterLabel>
              <DepotMultiPicker
                selected={depotFilter}
                options={depotOptions}
                onChange={(names) => setDepotFilter(names)}
                placeholder="All depots"
                panelTitle="Filter by depot"
                inactive={inactiveDepotNames}
              />
            </Group>
          </>
        }
        status={query.data
          ? viewAsClientIds.length > 0
            ? `View as ${viewAsClientIds.length} client${viewAsClientIds.length === 1 ? '' : 's'} - ${serverTotal} ${viewWord}bookable${viewSuffix}`
            : `Showing ${pageRows.length} of ${serverTotal} ${viewWord}schedule${serverTotal === 1 ? '' : 's'}${viewSuffix}`
          : ''}
        chips={anyFilter && (
          <Group gap={8} wrap="wrap" aria-label="Applied filters" role="group">
            {activeFilter !== 'active' && (
              <FilterChip label={`Showing: ${activeFilter === 'inactive' ? 'Inactive' : 'All'}`} onRemove={() => patchFilters({ active: 'active' })} />
            )}
            {type !== 'all' && (
              <FilterChip label={`Type: ${type === 'default' ? 'Defaults' : type === 'shared' ? 'Shared' : 'Overrides'}`} onRemove={() => setType('all')} />
            )}
            {debouncedQ && (
              <FilterChip label={`Search: "${debouncedQ}"`} onRemove={clearSearch} />
            )}
            {viewAsClientIds.length > 0 && (
              <FilterChip label={`View as ${viewAsClientIds.length} client${viewAsClientIds.length === 1 ? '' : 's'}`} onRemove={() => setViewAsClientIds([])} />
            )}
            {speedFilter.map((id) => (
              <FilterChip key={`speed-${id}`} label={`Speed: ${speedName(id)}`} onRemove={() => patchFilters({ speedIds: speedFilter.filter((x) => x !== id) })} />
            ))}
            {depotFilter.map((d) => (
              <FilterChip key={d} label={`Depot: ${d}`} onRemove={() => setDepotFilter(depotFilter.filter((x) => x !== d))} />
            ))}
            <UnstyledButton type="button" fz="xs" c="var(--mantine-color-brand-text, inherit)" td="underline" onClick={clearFilters}>
              Clear all
            </UnstyledButton>
          </Group>
        )}
        loading={query.isLoading}
        loadingText="Loading schedules..."
        error={query.isError}
        errorText="Couldn't load the schedules."
        onRetry={() => { void query.refetch(); }}
        empty={!!query.data && filtered.length === 0}
        filtered={anyFilter}
        emptyTitle="No schedules yet."
        emptyMessage="Use + New Schedule to add one."
        filteredEmptyTitle="No schedules match these filters."
        onClearFilters={clearFilters}
        footer={
          <Pager
            page={boundedPage + 1}
            pageCount={pageCount}
            summary={`${boundedPage * PAGE_SIZE + 1}-${Math.min((boundedPage + 1) * PAGE_SIZE, serverTotal)} of ${serverTotal}`}
            onChange={(p) => setPage(p - 1)}
          />
        }
      >
        {pageRows.some((r) => (r.modifiedBy ?? 0) > 0) && (
          <ZoneNote isUsTenant={user.isUsTenant} timeZone={user.timeZone} testId="schedules-zone-note" />
        )}
        <SchedulesTable
          rows={pageRows}
          sort={scheduleSort ?? ''}
          dir={filters.dir}
          onSort={onSort}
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
      </ListFrame>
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

// ─── Table + row rendering ──────────────────────────────────────────

const SCHEDULE_SORTS: readonly SchedulesV2Sort[] =
  ['name', 'days', 'route', 'window', 'cutoff', 'clients', 'roster', 'active', 'autobook'];

function SchedulesTable({
  rows,
  sort,
  dir,
  onSort,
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
  sort: string;
  dir: SortDir;
  onSort: (key: string) => void;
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
    // Scroll container gives the sticky <Table.Thead> something to stick
    // within. Height caps at the viewport so a 50-row page scrolls
    // internally while the surrounding page stays put.
    <Box pos="relative" className={classes.box6}>
      <Table className={classes.el4}>
        {/* Explicit column widths - without these, the table auto-layouts on
            intrinsic content and overflows the container (the reason we
            previously had a horizontal scrollbar). Percentages sum >100
            deliberately; table-fixed distributes the shortfall. */}
        <VisuallyHidden component="caption">Schedules</VisuallyHidden>
        <colgroup>
          {/* Column widths sum to 100%. Active column (Steve F21) added
              alongside AutoBook: Active gates whether the schedule is
              bookable at all; AutoBook gates book-now vs stage. Sizes
              trimmed from Name / Clients / Roster to make room. At 1366 px
              the AutoBook, Actions and Active headers ran past their cells,
              so they took 5% from Name, Route and Clients. */}
          <col style={{ width: '19%' }} />
          <col style={{ width: '9%' }} />
          <col style={{ width: '16%' }} />
          <col style={{ width: '8%' }} />
          <col style={{ width: '7%' }} />
          <col style={{ width: '9%' }} />
          <col style={{ width: '7%' }} />
          <col style={{ width: '7%' }} />
          <col style={{ width: '10%' }} />
          <col style={{ width: '8%' }} />
        </colgroup>
        {/* Sticky header per audit HIGH #2 (2026-09-17). Was scrolling
            out of view once operators paged past ~15 rows. Wrapper div
            below gives it a scroll container to stick within. */}
        <Table.Thead className={classes.el5}>
          <Table.Tr>
            {([
              ['Name', 'name'], ['Days', 'days'], ['Route', 'route'], ['Window', 'window'], ['Cut-off', 'cutoff'],
              ['Clients', 'clients'], ['Roster', 'roster'], ['Active', 'active'], ['AutoBook', 'autobook'],
            ] as const).map(([label, key]) => (
              <SortTh key={key} label={label} sortKey={key} sort={sort} dir={dir} onSort={onSort} className={classes.headCell1} />
            ))}
            <Table.Th scope="col" className={classes.headCell1}>Actions</Table.Th>
          </Table.Tr>
        </Table.Thead>
        <Table.Tbody>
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
        </Table.Tbody>
      </Table>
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
  // per client that owns a delta on this schedule; each nested <Table.Tr>
  // routes the operator back to the same detail modal so the Client
  // Overrides tab is one click away. Falls through to [] on legacy
  // rows that pre-date the field.
  const overrides = s.overrides ?? [];
  // Part F: who last changed the schedule, shown under the name. Nothing for
  // rows nobody has changed since the audit columns arrived.
  const auth = useAuth();
  return (
    <>
    <Table.Tr
      onClick={() => onOpen(s.scheduleId)}
      className={classes.row1}
    >
      <Table.Td className={classes.cell1}>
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
        <ChangedByLine
          testId={`schedule-changed-by-${s.scheduleId}`}
          modifiedDate={s.modifiedDate}
          modifiedBy={s.modifiedBy}
          modifiedByName={s.modifiedByName}
          isUsTenant={auth.isUsTenant}
          timeZone={auth.timeZone}
        />
      </Table.Td>
      <Table.Td className={classes.cell1}>
        <DayPills active={s.activeDays} />
      </Table.Td>
      <Table.Td className={classes.cell2}>
        {/* pickupDepotName is null for client AND direct origin, so the
            stored originType decides which of the two labels to show
            (2026-10-08). A depot name still wins when there is one. */}
        {s.regionName ? `${originLabel} to ${s.regionName}` : originLabel}
      </Table.Td>
      <Table.Td className={classes.cell3}>{window}</Table.Td>
      <Table.Td className={classes.cell3}>{cutoff}</Table.Td>
      <Table.Td className={classes.cell1}><ClientChips row={s} /></Table.Td>
      <Table.Td className={classes.cell1}>
        <RosterChips routeCount={s.routeCount} linehaulHint={s.linehaulHint} />
      </Table.Td>
      <Table.Td
        className={classes.cell1}
        onClick={(e) => e.stopPropagation()}
        data-testid={`schedule-active-cell-${s.scheduleId}`}
      >
        <Stack gap={2} align="flex-start" data-testid={`schedule-active-state-${s.scheduleId}`}>
          <ToggleSwitch
            label={`Active: ${s.name ?? `#${s.scheduleId}`}`}
            on={s.isActive === true}
            onClick={() => onToggleIsActive(s)}
            disabled={isActivePending}
          />
          {s.isActive !== true && (
            <Text component="span" fz="xs" className={classes.text1}>Inactive</Text>
          )}
        </Stack>
      </Table.Td>
      <Table.Td className={classes.cell1} onClick={(e) => e.stopPropagation()}>
        <ToggleSwitch
          label={`AutoBook: ${s.name ?? `#${s.scheduleId}`}`}
          on={s.autoBook === true}
          onClick={() => onToggleAutoBook(s)}
          disabled={autoBookPending}
        />
      </Table.Td>
      <Table.Td className={classes.cell1}>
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
      </Table.Td>
    </Table.Tr>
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
    <Table.Tr
      onClick={openThisOverride}
      className={classes.row2}
    >
      <Table.Td className={classes.cell4}>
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
      </Table.Td>
      <Table.Td className={classes.cell1}><Text component="span" className={classes.text1}>-</Text></Table.Td>
      <Table.Td className={classes.cell1}><Text component="span" className={classes.text1}>-</Text></Table.Td>
      <Table.Td className={classes.cell1}><Text component="span" className={classes.text1}>-</Text></Table.Td>
      <Table.Td className={classes.cell1}><Text component="span" className={classes.text1}>-</Text></Table.Td>
      <Table.Td className={classes.cell1}>
        <Text
          component="span" display="inline-block" fw={500} bd="1px solid var(--dd-outline-variant)" px={6} py={1} bdrs="sm" className={classes.text7}
          title={o.clientName ?? o.clientCode}
        >
          {o.clientCode ?? `#${o.clientId}`}
        </Text>
      </Table.Td>
      <Table.Td className={classes.cell1}>
        <Text component="span" fs="italic" className={classes.box7}>as base</Text>
      </Table.Td>
      <Table.Td className={classes.cell1}>
        <Text component="span" fs="italic" className={classes.box7}>as base</Text>
      </Table.Td>
      <Table.Td className={classes.cell1}>
        <Text component="span" fs="italic" className={classes.box7}>as base</Text>
      </Table.Td>
      <Table.Td className={classes.cell1}>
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
      </Table.Td>
    </Table.Tr>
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
            title={`Every client can book this schedule. ${row.clientCount} `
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
  // Rule 5: codes on the row, code and name on hover and focus.
  const linked = row.linkedClients ?? [];
  return (
    <Group gap={4} maw="20rem">
      <NameList
        testId={`row-${row.scheduleId}-clients`}
        label="Clients"
        names={linked.length > 0 ? linked.map((c) => c.code || c.name || `Client #${c.id}`) : codes}
        fullList={linked.length > 0 ? linked.map((c) => (c.code && c.name ? `${c.code} - ${c.name}` : c.code || c.name || `Client #${c.id}`)) : undefined}
        total={row.clientCount}
        empty="No clients"
        renderName={(code) => (
          <Text component="span" fw={500} bd="1px solid var(--dd-outline-variant)" px={6} py={1} bdrs="sm" className={classes.text7}>
            {code}
          </Text>
        )}
      />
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
  /** Called with the value the switch would flip to. */
  onClick?: (next: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <Switch
      size="sm"
      checked={on}
      aria-label={label}
      disabled={disabled || !onClick}
      onClick={(e) => e.stopPropagation()}
      onChange={(e) => onClick?.(e.currentTarget.checked)}
    />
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
function CountBadge({ count, label }: { count: number | null; label: string }) {
  if (count == null) return null;
  return <Badge size="sm" variant="light" title={`${count.toLocaleString()} ${label}`}>{count.toLocaleString()}</Badge>;
}

// ─── Schedule Bundles tab ───────────────────────────────────────────
//
// Steve 2026-10-16 (SCHEDULE-BUNDLES-UI-2026-10-16): the overview stays a
// list; everything else happens in BundleModal (schedules on the left,
// clients on the right, searchable pickers, no ids typed). The previous
// expand-in-place card + window.prompt flows are gone.

function ScheduleBundlesTab({ onScheduleClick }: { onScheduleClick: (id: number) => void }) {
  const query = useSchedulesV2Bundles();
  const auth = useAuth();
  const [createOpen, setCreateOpen] = useState(false);
  // Rule 10: the bundle a Copy starts from; null = a blank New bundle.
  const [copyFrom, setCopyFrom] = useState<ScheduleBundle | null>(null);
  const [openBundleId, setOpenBundleId] = useState<number | null>(null);
  // Search (rule 7: every word, `*` wildcard, lib/wildcardMatch), a Client
  // filter (rule 8) and column sort (rule 9), all in the browser over every
  // bundle. No Active filter (Kevin 30 Dec).
  const { filters, patch, q, setQ, clear } = useListFilters();
  const clientFilter = filters.clientIds;
  const allBundles = query.data ?? [];
  const bundleSort = sortFor(BUNDLE_SORTS, filters.sort);
  const bundles = useMemo(() => {
    const hits = allBundles.filter((b) =>
      anyFieldMatches([b.name, b.description, ...b.scheduleNames, ...(b.clients ?? []).flatMap((c) => [c.name, c.code])], q)
      && (clientFilter.length === 0 || (b.clients ?? []).some((c) => clientFilter.includes(c.id))));
    return bundleSort ? sortRows(hits, bundleSort, filters.dir) : hits;
  }, [allBundles, q, clientFilter, bundleSort, filters.dir]);
  const searching = q.trim() !== '' || clientFilter.length > 0;
  const clientNameById = useMemo(() => {
    const m = new Map<number, string>();
    for (const b of allBundles) for (const c of b.clients ?? []) m.set(c.id, c.name || c.code || `Client #${c.id}`);
    return m;
  }, [allBundles]);
  const onSort = (key: string) => patch(nextSort(filters, key));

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
          onClick={() => { setCopyFrom(null); setCreateOpen(true); }}
        >
          + New bundle
        </Button>
      </Group>

      <ListFrame
        label="Schedule bundles list"
        testId="bundles-list"
        search={{
          value: q,
          onChange: setQ,
          label: 'Search bundles',
          placeholder: 'Search bundles by name, description, schedule or client... (* = any text)',
        }}
        filters={
          <Group gap={8} wrap="nowrap">
            <FilterLabel>Client</FilterLabel>
            <ClientMultiPicker
              selected={clientFilter}
              onChange={(clientIds) => patch({ clientIds })}
              placeholder="All clients"
              panelTitle="Filter by client"
              compact
            />
          </Group>
        }
        chips={clientFilter.length > 0 && (
          <Group gap={8} wrap="wrap" aria-label="Applied filters" role="group">
            {clientFilter.map((id) => (
              <FilterChip
                key={id}
                label={`Client: ${clientNameById.get(id) ?? `#${id}`}`}
                onRemove={() => patch({ clientIds: clientFilter.filter((x) => x !== id) })}
              />
            ))}
            <UnstyledButton type="button" fz="xs" c="brand" onClick={clear}>Clear all</UnstyledButton>
          </Group>
        )}
        status={query.data ? `Showing ${bundles.length} of ${allBundles.length} bundle${allBundles.length === 1 ? '' : 's'}` : ''}
        loading={query.isLoading}
        loadingText="Loading bundles..."
        error={query.isError}
        errorText="Couldn't load the bundles."
        onRetry={() => { void query.refetch(); }}
        empty={!!query.data && bundles.length === 0}
        filtered={searching}
        emptyTitle="No schedule bundles yet."
        emptyMessage="Click + New bundle to create one."
        filteredEmptyTitle="No bundles match these filters."
        onClearFilters={clear}
        clearFiltersText="Clear all"
      >
        {bundles.some((b) => (b.modifiedBy ?? 0) > 0) && (
          <ZoneNote isUsTenant={auth.isUsTenant} timeZone={auth.timeZone} testId="bundles-zone-note" />
        )}
        <Table className={classes.el6}>
          <Table.Thead className={classes.el7}>
            <Table.Tr>
              {([['Bundle', 'name'], ['Schedules', 'schedules'], ['Clients', 'clients'], ['Status', 'status']] as const).map(([label, key]) => (
                <SortTh key={key} label={label} sortKey={key} sort={bundleSort ? filters.sort : ''} dir={filters.dir} onSort={onSort} className={classes.headCell2} />
              ))}
              <Table.Th className={classes.headCell3}><VisuallyHidden>Actions</VisuallyHidden></Table.Th>
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {bundles.map((b) => (
              <Table.Tr
                key={b.bundleId}
                className={classes.row3}
                onClick={() => setOpenBundleId(b.bundleId)}
              >
                <Table.Td className={classes.headCell3}>
                  <Box fw={500} className={classes.text4}>{b.name}</Box>
                  {b.description && <Box className={classes.box7}>{b.description}</Box>}
                  <ChangedByLine
                    testId={`bundle-changed-by-${b.bundleId}`}
                    modifiedDate={b.modifiedDate}
                    modifiedBy={b.modifiedBy}
                    modifiedByName={b.modifiedByName}
                    isUsTenant={auth.isUsTenant}
                    timeZone={auth.timeZone}
                  />
                </Table.Td>
                <Table.Td className={classes.cell5}>
                  <Box maw="28rem">
                    <NameList testId={`bundle-${b.bundleId}-schedules`} label="Schedules" names={b.scheduleNames} total={b.scheduleCount} />
                  </Box>
                </Table.Td>
                <Table.Td className={classes.cell5}>
                  <BundleClients bundle={b} />
                </Table.Td>
                <Table.Td className={classes.headCell3}>
                  <span
                    className={`${classes.text20} ${
                      b.isActive
                        ? classes.text21
                        : classes.text22
                    }`}
                  >
                    {b.isActive ? 'Active' : 'Inactive'}
                  </span>
                </Table.Td>
                <Table.Td className={classes.cell6}>
                  <Group gap={6} wrap="nowrap" justify="flex-end">
                    <Button variant="neutral" size="sm"
                      type="button"
                      aria-label={`Copy bundle ${b.name}`}
                      onClick={(e) => { e.stopPropagation(); setCopyFrom(b); setCreateOpen(true); }}
                    >
                      Copy
                    </Button>
                    <Button variant="neutral" size="sm"
                      type="button"
                      onClick={(e) => { e.stopPropagation(); setOpenBundleId(b.bundleId); }}
                    >
                      Open
                    </Button>
                  </Group>
                </Table.Td>
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
      </ListFrame>

      <CreateBundleModal
        open={createOpen}
        source={copyFrom}
        // copyFrom is set by both openers; clearing it here would flip the
        // title to "New" during the close animation.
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

/** Bundle clients on the row (rule 5): names, falling back to code. Before
 *  the list carries names it says how many, never a bare number. */
function BundleClients({ bundle: b }: { bundle: ScheduleBundle }) {
  if (!b.clients && b.clientCount > 0) {
    return <Text span fz="sm">{`${b.clientCount} client${b.clientCount === 1 ? '' : 's'}`}</Text>;
  }
  return <NameList testId={`bundle-${b.bundleId}-clients`} label="Clients" names={(b.clients ?? []).map((c) => c.name || c.code || `Client #${c.id}`)} />;
}

/** Browser sort keys for the Bundles list. */
const BUNDLE_SORTS: Record<string, (b: ScheduleBundle) => string | number | boolean | null> = {
  name: (b) => b.name,
  schedules: (b) => b.scheduleCount,
  clients: (b) => b.clientCount,
  status: (b) => b.isActive,
};

function CreateBundleModal({
  open,
  source,
  onClose,
  onCreated,
}: {
  open: boolean;
  /** Rule 10: prefill from this bundle (Copy). The source is not changed. */
  source?: ScheduleBundle | null;
  onClose: () => void;
  onCreated: (bundleId: number) => void;
}) {
  const qc = useQueryClient();
  const auth = useAuth();
  const initialName = source ? `${source.name} (copy)` : '';
  const initialDescription = source?.description ?? '';
  const [name, setName] = useState(initialName);
  const [description, setDescription] = useState(initialDescription);
  const [error, setError] = useState<string | null>(null);
  // Re-seed when the panel opens, so a Copy starts from its source.
  useEffect(() => {
    if (!open) return;
    setName(initialName);
    setDescription(initialDescription);
    setError(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, source?.bundleId]);

  // Not dirty until the operator changes what was prefilled.
  const dirty = name !== initialName || description !== initialDescription;
  const reset = () => { setName(''); setDescription(''); setError(null); };
  const nameMissing = name.trim().length === 0;

  const createMut = useMutation({
    mutationFn: () =>
      schedulesV2Service.createBundle({
        name: name.trim(),
        description: description.trim() || undefined,
        scheduleIds: source?.scheduleIds ?? [],
      }),
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: schedulesV2Keys.bundles(auth.currentTenantId ?? 0) });
      reset();
      onCreated(r.bundleId);
    },
    onError: (e: Error) => setError(e.message),
  });

  return (
    <DrawerShell
      opened={open}
      onClose={() => { reset(); onClose(); }}
      panelKey="new-bundle"
      title={source ? 'Copy schedule bundle' : 'New schedule bundle'}
      dirty={dirty}
      saving={createMut.isPending}
      loadingMessage="Creating bundle..."
      footer={(requestClose) => (
        <Group gap={8} justify="flex-end" wrap="nowrap" w="100%">
          {nameMissing && !createMut.isPending && (
            <Text id="new-bundle-save-reason" fz="xs" c="dimmed" mr="auto">Enter a name to create the bundle.</Text>
          )}
          <Button variant="neutral" size="sm" type="button" onClick={requestClose}>
            Cancel
          </Button>
          <Button variant="primary" size="sm"
            type="button"
            onClick={() => createMut.mutate()}
            disabled={createMut.isPending || nameMissing}
            aria-describedby={nameMissing && !createMut.isPending ? 'new-bundle-save-reason' : undefined}
          >
            {createMut.isPending ? 'Creating...' : 'Create bundle'}
          </Button>
        </Group>
      )}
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
            data-autofocus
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
        {source ? (
          <Box data-testid="copy-bundle-note">
            <Text component="p" fz="xs" className={classes.text1}>
              {source.scheduleIds.length === 0
                ? 'The bundle you are copying has no schedules.'
                : `Copies ${source.scheduleIds.length} schedule${source.scheduleIds.length === 1 ? '' : 's'}: ${source.scheduleNames.join(', ')}.`}
            </Text>
            <Text component="p" fz="xs" fs="italic" className={classes.text1}>
              Clients come from the schedules, so the copy shows the same clients. {source.name} is not changed.
            </Text>
          </Box>
        ) : (
          <Text component="p" fz="xs" fs="italic" className={classes.text1}>
            The bundle opens straight after it is created so you can add schedules and clients.
          </Text>
        )}
      </Box>
    </DrawerShell>
  );
}
