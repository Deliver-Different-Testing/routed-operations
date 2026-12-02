import { useEffect, useMemo, useState } from 'react';
import { useToast } from '../context/ToastContext';
import { Badge, Button as MButton, Checkbox, NativeSelect, TextInput } from '@mantine/core';
import { Button } from '../components/common/Button';
import { Panel } from '../components/common/Panel';
import {
  autoAssignLogService,
  type AutoAssignLogEntry,
  type AutoAssignLogPage,
  type AutoAssignLogQuery,
  type UnresolvedBookingEntry,
  type UnresolvedBookingPage,
  type UnresolvedBookingQuery,
} from '../services/autoAssignLogService';

/**
 * Diagnostic page over the resolver output. Two tabs:
 *
 *   - Auto-Assign Log       -- append-only feed of every resolver run
 *                              (dbo.RouteAutoAssignLog). Answers "why did
 *                              this booking get this route?".
 *   - Unresolved Recurring  -- current-state list of recurring booking
 *     Bookings                templates on routed speeds that still have
 *                              RouteId = NULL. Answers "which recurring
 *                              bookings will land on the dispatch board
 *                              unassigned when they materialise?".
 *                              Steve spec 2026-08-03 §827 diagnostic #1.
 *
 * The audit log covers "resolver ran, here's what happened"; the
 * unresolved tab covers "resolver never ran on this booking" (pre-
 * 2026-06-12 templates that predate the create-time resolver).
 */
export default function AutoAssignLog() {
  const [tab, setTab] = useState<'log' | 'unresolved'>('log');

  return (
    <div className="h-full flex flex-col">
      <div className="flex items-center gap-4 px-3 py-1.5 border-b text-xs" style={{ background: 'var(--dd-surface-container)', borderColor: 'var(--dd-outline-variant)' }}>
        <h1 className="text-base font-semibold">Route Auto-Assign Diagnostics</h1>
        <TabButton active={tab === 'log'} onClick={() => setTab('log')}>
          Auto-Assign Log
        </TabButton>
        <TabButton active={tab === 'unresolved'} onClick={() => setTab('unresolved')}>
          Unresolved Recurring Bookings
        </TabButton>
      </div>

      <div className="flex-1 min-h-0">
        {tab === 'log' ? <AutoAssignLogTab /> : <UnresolvedRecurringBookingsTab />}
      </div>
    </div>
  );
}

function TabButton({
  active, onClick, children,
}: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <MButton type="button" size="compact-xs" fw={500} variant={active ? 'light' : 'subtle'} color={active ? 'brand' : 'gray'} onClick={onClick}>
      {children}
    </MButton>
  );
}

// ==========================================================================
// Tab 1: append-only audit feed over dbo.RouteAutoAssignLog. This is the
// original page contents, unchanged in behaviour; only the outer container
// changed to give up the top-level header slot to the tab bar.
// ==========================================================================
function AutoAssignLogTab() {
  const toast = useToast();

  const [outcome, setOutcome] = useState<string>('');
  const [side, setSide] = useState<string>('');
  const [range, setRange] = useState<'1h' | '24h' | '7d' | 'all'>('24h');
  const [routeIdText, setRouteIdText] = useState<string>('');
  const [page, setPage] = useState<number>(1);
  const [pageSize, setPageSize] = useState<number>(50);

  const [data, setData] = useState<AutoAssignLogPage | null>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [expandedId, setExpandedId] = useState<number | null>(null);

  const query = useMemo<AutoAssignLogQuery>(() => {
    const now = Date.now();
    let fromUtc: string | undefined;
    if (range === '1h') fromUtc = new Date(now - 60 * 60 * 1000).toISOString();
    else if (range === '24h') fromUtc = new Date(now - 24 * 60 * 60 * 1000).toISOString();
    else if (range === '7d') fromUtc = new Date(now - 7 * 24 * 60 * 60 * 1000).toISOString();
    if (range === 'all') fromUtc = new Date('2000-01-01T00:00:00Z').toISOString();

    const routeId = routeIdText.trim() ? Number(routeIdText.trim()) : undefined;
    return {
      outcome: outcome || undefined,
      side: side || undefined,
      fromUtc,
      routeId: Number.isFinite(routeId) ? routeId : undefined,
      page,
      pageSize,
    };
  }, [outcome, side, range, routeIdText, page, pageSize]);

  const load = async () => {
    setLoading(true);
    try {
      const res = await autoAssignLogService.getLog(query);
      setData(res.response);
    } catch (e) {
      toast.show((e as Error).message, 'error');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { void load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, []);

  const applyFilters = () => {
    setPage(1);
    void load();
  };

  const exportCsv = () => {
    if (!data || data.entries.length === 0) return;
    const header = [
      'LogId', 'CreatedAtUtc', 'Side', 'JobId', 'JobBookingId', 'SpeedId',
      'PickupZip', 'PickupAtUtc', 'BookingKind', 'ResolvedRouteId',
      'ResolvedRouteName', 'ResolvedCourier', 'ResolvedAgent', 'ResolvedNpAgent',
      'Outcome', 'MatchStrategy', 'TriggerSource', 'PriorRouteId',
    ];
    const cell = (v: unknown) => {
      if (v == null) return '';
      const s = String(v);
      return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const rows = data.entries.map((e) => [
      e.logId, e.createdAtUtc, e.side, e.jobId, e.jobBookingId, e.speedId,
      e.pickupZip, e.pickupAtUtc, e.bookingKindName, e.resolvedRouteId,
      e.resolvedRouteName, e.resolvedCourierName, e.resolvedAgentName,
      e.resolvedNpAgentName, e.outcome, e.matchStrategy, e.triggerSource,
      e.priorRouteId,
    ].map(cell).join(','));
    const blob = new Blob([[header.join(','), ...rows].join('\n')], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `auto-assign-log-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const totalPages = data ? Math.max(1, Math.ceil(data.total / (data.pageSize || 50))) : 1;

  return (
    <div className="h-full flex flex-col">
      <div className="flex items-center gap-2 px-3 py-1.5 border-b text-xs" style={{ background: 'var(--dd-surface-container)', borderColor: 'var(--dd-outline-variant)' }}>
        <span className="" style={{ color: 'var(--mantine-color-dimmed)' }}>
          {data ? `${data.total.toLocaleString()} entr${data.total === 1 ? 'y' : 'ies'} match` : 'loading…'}
        </span>
        <div className="flex-1" />
        <Button variant="neutral" size="sm" onClick={exportCsv}
          disabled={!data || data.entries.length === 0}>
          Copy filtered as CSV
        </Button>
        <Button variant="neutral" size="sm" onClick={load} disabled={loading}>
          {loading ? 'Loading…' : 'Refresh'}
        </Button>
      </div>

      <div className="flex-1 flex flex-col min-h-0 p-3 gap-3">
        <div className="shrink-0">
        <Panel title="Filters">
          <div className="flex flex-wrap items-end gap-3 text-xs p-3">
            <label className="flex-1 min-w-[12rem]">
              <span className="block mb-1" style={{ color: 'var(--mantine-color-dimmed)' }}>Outcome</span>
              <NativeSelect value={outcome} onChange={(e) => setOutcome(e.target.value)}
                size="xs">
                <option value="">All outcomes</option>
                <option value="AssignedToRoute">Assigned</option>
                <option value="AssignedToRouteViaCustomPolygon">Assigned via custom polygon</option>
                <option value="NoMatch">No match</option>
                <option value="NoWindowMatch">No window match</option>
                <option value="Ambiguous">Ambiguous</option>
              </NativeSelect>
            </label>
            <label className="flex-1 min-w-[8rem]">
              <span className="block mb-1" style={{ color: 'var(--mantine-color-dimmed)' }}>Side</span>
              <NativeSelect value={side} onChange={(e) => setSide(e.target.value)} size="xs">
                <option value="">Both</option>
                <option value="Pickup">Pickup</option>
                <option value="Delivery">Delivery</option>
              </NativeSelect>
            </label>
            <label className="flex-1 min-w-[10rem]">
              <span className="block mb-1" style={{ color: 'var(--mantine-color-dimmed)' }}>Time range</span>
              <NativeSelect value={range} onChange={(e) => setRange(e.target.value as typeof range)}
                size="xs">
                <option value="1h">Last 1 hour</option>
                <option value="24h">Last 24 hours</option>
                <option value="7d">Last 7 days</option>
                <option value="all">All history</option>
              </NativeSelect>
            </label>
            <label className="flex-1 min-w-[8rem]">
              <span className="block mb-1" style={{ color: 'var(--mantine-color-dimmed)' }}>Route id</span>
              <TextInput type="text" value={routeIdText} onChange={(e) => setRouteIdText(e.target.value)}
                size="xs" placeholder="e.g. 1" />
            </label>
            <Button variant="secondary" onClick={applyFilters}>Apply</Button>
          </div>
        </Panel>
        </div>

        <div className="flex-1 min-h-0">
        <Panel title="Entries">
          <div className="overflow-x-auto p-3">
            <table className="w-full text-xs">
              <thead className="sticky top-0" style={{ background: 'var(--dd-surface)' }}>
                <tr className="text-left" style={{ color: 'var(--mantine-color-dimmed)' }}>
                  <th className="px-2 py-1 w-40">Time (UTC)</th>
                  <th className="px-2 py-1 w-16">Side</th>
                  <th className="px-2 py-1 w-20">Zip</th>
                  <th className="px-2 py-1 w-44">Outcome</th>
                  <th className="px-2 py-1 w-28">Match strategy</th>
                  <th className="px-2 py-1">Resolved Route</th>
                  <th className="px-2 py-1">Resolved Target</th>
                  <th className="px-2 py-1 w-20">Job Id</th>
                  <th className="px-2 py-1 w-32">Trigger</th>
                </tr>
              </thead>
              <tbody>
                {data?.entries.map((e) => (
                  <TableRow key={e.logId} entry={e}
                    expanded={expandedId === e.logId}
                    onToggle={() => setExpandedId((prev) => prev === e.logId ? null : e.logId)} />
                ))}
                {data && data.entries.length === 0 && (
                  <tr><td colSpan={9} className="px-2 py-6 text-center  italic" style={{ color: 'var(--mantine-color-dimmed)' }}>
                    {loading ? 'Loading…' : 'No entries match the filters.'}
                  </td></tr>
                )}
              </tbody>
            </table>
          </div>
          {data && data.total > pageSize && (
            <div className="flex items-center gap-2 mt-3 text-xs  px-3 pb-3" style={{ color: 'var(--mantine-color-dimmed)' }}>
              <span>Page {data.page} of {totalPages}</span>
              <div className="flex-1" />
              <Button variant="neutral" size="sm" onClick={() => { setPage(1); void load(); }} disabled={data.page === 1}>First</Button>
              <Button variant="neutral" size="sm" onClick={() => { setPage(data.page - 1); void load(); }} disabled={data.page === 1}>Prev</Button>
              <Button variant="neutral" size="sm" onClick={() => { setPage(data.page + 1); void load(); }} disabled={data.page >= totalPages}>Next</Button>
              <Button variant="neutral" size="sm" onClick={() => { setPage(totalPages); void load(); }} disabled={data.page >= totalPages}>Last</Button>
              <NativeSelect value={pageSize} onChange={(e) => { setPageSize(Number(e.target.value)); setPage(1); void load(); }}
                size="xs" w={96}>
                <option value="25">25 / page</option>
                <option value="50">50 / page</option>
                <option value="100">100 / page</option>
                <option value="200">200 / page</option>
              </NativeSelect>
            </div>
          )}
        </Panel>
        </div>
      </div>
    </div>
  );
}

// ==========================================================================
// Tab 2: point-in-time list of recurring booking templates that don't have
// a RouteId. These are templates the create-time resolver never ran on
// (pre-2026-06-12 vintage or non-routed speeds that were later flipped to
// routed). Not driven off RouteAutoAssignLog since RAAL is only written
// when the resolver actually runs.
// ==========================================================================
function UnresolvedRecurringBookingsTab() {
  const toast = useToast();

  const [clientIdText, setClientIdText] = useState<string>('');
  const [scheduleIdText, setScheduleIdText] = useState<string>('');
  const [speedIdText, setSpeedIdText] = useState<string>('');
  const [missingCoordsOnly, setMissingCoordsOnly] = useState<boolean>(false);
  const [page, setPage] = useState<number>(1);
  const [pageSize, setPageSize] = useState<number>(50);

  const [data, setData] = useState<UnresolvedBookingPage | null>(null);
  const [loading, setLoading] = useState<boolean>(false);

  const query = useMemo<UnresolvedBookingQuery>(() => {
    const num = (s: string) => {
      const n = Number(s.trim());
      return Number.isFinite(n) && s.trim() !== '' ? n : undefined;
    };
    return {
      clientId: num(clientIdText),
      scheduleId: num(scheduleIdText),
      speedId: num(speedIdText),
      missingPickupCoords: missingCoordsOnly ? true : undefined,
      page,
      pageSize,
    };
  }, [clientIdText, scheduleIdText, speedIdText, missingCoordsOnly, page, pageSize]);

  const load = async () => {
    setLoading(true);
    try {
      const res = await autoAssignLogService.getUnresolvedRecurringBookings(query);
      setData(res.response);
    } catch (e) {
      toast.show((e as Error).message, 'error');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { void load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, []);

  const applyFilters = () => {
    setPage(1);
    void load();
  };

  const exportCsv = () => {
    if (!data || data.entries.length === 0) return;
    const header = [
      'UcbkId', 'JobNumber', 'ClientId', 'ClientName', 'SpeedId', 'SpeedName',
      'ScheduleId', 'ScheduleName', 'PickupZip', 'DeliveryZip',
      'MissingPickupCoords', 'MissingDeliveryCoords', 'NextDue', 'CreatedTime',
    ];
    const cell = (v: unknown) => {
      if (v == null) return '';
      const s = String(v);
      return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const rows = data.entries.map((e) => [
      e.ucbkId, e.ucbkJobNumber, e.ucbkClientId, e.clientName, e.ucbkSpeed, e.speedName,
      e.scheduleId, e.scheduleName, e.pickupZip, e.deliveryZip,
      e.missingPickupCoords, e.missingDeliveryCoords, e.ucbkNextDue, e.createdTime,
    ].map(cell).join(','));
    const blob = new Blob([[header.join(','), ...rows].join('\n')], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `unresolved-recurring-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const totalPages = data ? Math.max(1, Math.ceil(data.total / (data.pageSize || 50))) : 1;

  return (
    <div className="h-full flex flex-col">
      <div className="flex items-center gap-2 px-3 py-1.5 border-b text-xs" style={{ background: 'var(--dd-surface-container)', borderColor: 'var(--dd-outline-variant)' }}>
        <span className="" style={{ color: 'var(--mantine-color-dimmed)' }}>
          {data
            ? `${data.total.toLocaleString()} unresolved recurring booking${data.total === 1 ? '' : 's'}`
            : 'loading…'}
        </span>
        <div className="flex-1" />
        <Button variant="neutral" size="sm" onClick={exportCsv}
          disabled={!data || data.entries.length === 0}>
          Copy filtered as CSV
        </Button>
        <Button variant="neutral" size="sm" onClick={load} disabled={loading}>
          {loading ? 'Loading…' : 'Refresh'}
        </Button>
      </div>

      <div className="flex-1 flex flex-col min-h-0 p-3 gap-3">
        <div className="shrink-0">
        <Panel title="Filters">
          <div className="flex flex-wrap items-end gap-3 text-xs p-3">
            <label className="flex-1 min-w-[8rem]">
              <span className="block mb-1" style={{ color: 'var(--mantine-color-dimmed)' }}>Client id</span>
              <TextInput type="text" value={clientIdText} onChange={(e) => setClientIdText(e.target.value)}
                size="xs" placeholder="e.g. 123" />
            </label>
            <label className="flex-1 min-w-[8rem]">
              <span className="block mb-1" style={{ color: 'var(--mantine-color-dimmed)' }}>Schedule id</span>
              <TextInput type="text" value={scheduleIdText} onChange={(e) => setScheduleIdText(e.target.value)}
                size="xs" placeholder="e.g. 42" />
            </label>
            <label className="flex-1 min-w-[8rem]">
              <span className="block mb-1" style={{ color: 'var(--mantine-color-dimmed)' }}>Speed id</span>
              <TextInput type="text" value={speedIdText} onChange={(e) => setSpeedIdText(e.target.value)}
                size="xs" placeholder="e.g. 128" />
            </label>
            <label className="flex items-center gap-2 mb-1">
              <Checkbox checked={missingCoordsOnly} onChange={(e) => setMissingCoordsOnly(e.target.checked)} size="xs" />
              <span className="text-[color:var(--mantine-color-text)]">Missing pickup coords only</span>
            </label>
            <Button variant="secondary" onClick={applyFilters}>Apply</Button>
          </div>
        </Panel>
        </div>

        <div className="flex-1 min-h-0">
        <Panel title="Bookings">
          <div className="overflow-x-auto p-3">
            <table className="w-full text-xs">
              <thead className="sticky top-0" style={{ background: 'var(--dd-surface)' }}>
                <tr className="text-left" style={{ color: 'var(--mantine-color-dimmed)' }}>
                  <th className="px-2 py-1 w-20">Booking Id</th>
                  <th className="px-2 py-1 w-28">Job Number</th>
                  <th className="px-2 py-1">Client</th>
                  <th className="px-2 py-1">Speed</th>
                  <th className="px-2 py-1">Schedule</th>
                  <th className="px-2 py-1 w-20">Pickup Zip</th>
                  <th className="px-2 py-1 w-20">Delivery Zip</th>
                  <th className="px-2 py-1 w-32">Coords</th>
                  <th className="px-2 py-1 w-32">Next Due</th>
                  <th className="px-2 py-1 w-32">Created</th>
                </tr>
              </thead>
              <tbody>
                {data?.entries.map((e) => (
                  <UnresolvedRow key={e.ucbkId} entry={e} />
                ))}
                {data && data.entries.length === 0 && (
                  <tr><td colSpan={10} className="px-2 py-6 text-center  italic" style={{ color: 'var(--mantine-color-dimmed)' }}>
                    {loading ? 'Loading…' : 'No unresolved recurring bookings match the filters.'}
                  </td></tr>
                )}
              </tbody>
            </table>
          </div>
          {data && data.total > pageSize && (
            <div className="flex items-center gap-2 mt-3 text-xs  px-3 pb-3" style={{ color: 'var(--mantine-color-dimmed)' }}>
              <span>Page {data.page} of {totalPages}</span>
              <div className="flex-1" />
              <Button variant="neutral" size="sm" onClick={() => { setPage(1); void load(); }} disabled={data.page === 1}>First</Button>
              <Button variant="neutral" size="sm" onClick={() => { setPage(data.page - 1); void load(); }} disabled={data.page === 1}>Prev</Button>
              <Button variant="neutral" size="sm" onClick={() => { setPage(data.page + 1); void load(); }} disabled={data.page >= totalPages}>Next</Button>
              <Button variant="neutral" size="sm" onClick={() => { setPage(totalPages); void load(); }} disabled={data.page >= totalPages}>Last</Button>
              <NativeSelect value={pageSize} onChange={(e) => { setPageSize(Number(e.target.value)); setPage(1); void load(); }}
                size="xs" w={96}>
                <option value="25">25 / page</option>
                <option value="50">50 / page</option>
                <option value="100">100 / page</option>
                <option value="200">200 / page</option>
              </NativeSelect>
            </div>
          )}
        </Panel>
        </div>
      </div>
    </div>
  );
}

function UnresolvedRow({ entry: e }: { entry: UnresolvedBookingEntry }) {
  const coordsBadge = e.missingPickupCoords || e.missingDeliveryCoords
    ? <Badge variant="light" size="xs" color="orange"
        title={[e.missingPickupCoords ? 'Pickup coords missing' : null,
                e.missingDeliveryCoords ? 'Delivery coords missing' : null]
          .filter(Boolean).join(' + ')}>
        {e.missingPickupCoords && e.missingDeliveryCoords ? 'both missing'
          : e.missingPickupCoords ? 'pickup missing'
          : 'delivery missing'}
      </Badge>
    : <span className="" style={{ color: 'var(--mantine-color-dimmed)' }}>ok</span>;

  return (
    <tr className="border-t" style={{ borderColor: 'var(--dd-outline-variant)' }}>
      <td className="px-2 py-1" style={{ color: 'var(--mantine-color-dimmed)' }}>#{e.ucbkId}</td>
      <td className="px-2 py-1">{e.ucbkJobNumber ?? '-'}</td>
      <td className="px-2 py-1">
        {e.clientName
          ? <><span className="font-medium">{e.clientName}</span>
              {e.ucbkClientId != null && <span className="ml-1" style={{ color: 'var(--mantine-color-dimmed)' }}>#{e.ucbkClientId}</span>}</>
          : e.ucbkClientId != null ? <span className="" style={{ color: 'var(--mantine-color-dimmed)' }}>#{e.ucbkClientId}</span>
          : <span className="" style={{ color: 'var(--mantine-color-dimmed)' }}>-</span>}
      </td>
      <td className="px-2 py-1">
        {e.speedName ?? (e.ucbkSpeed != null ? `#${e.ucbkSpeed}` : '-')}
      </td>
      <td className="px-2 py-1 text-[color:var(--mantine-color-text)] truncate max-w-[16rem]" title={e.scheduleName ?? ''}>
        {e.scheduleName ?? (e.scheduleId != null ? `#${e.scheduleId}` : <span className="" style={{ color: 'var(--mantine-color-dimmed)' }}>none</span>)}
      </td>
      <td className="px-2 py-1">{e.pickupZip ?? '-'}</td>
      <td className="px-2 py-1">{e.deliveryZip ?? '-'}</td>
      <td className="px-2 py-1">{coordsBadge}</td>
      <td className="px-2 py-1" style={{ color: 'var(--mantine-color-dimmed)' }}>{formatDateShort(e.ucbkNextDue)}</td>
      <td className="px-2 py-1" style={{ color: 'var(--mantine-color-dimmed)' }}>{formatDateShort(e.createdTime)}</td>
    </tr>
  );
}

function formatDateShort(iso: string | null): string {
  if (!iso) return '-';
  try {
    return new Date(iso).toISOString().slice(0, 10);
  } catch { return iso; }
}

// Feature 5.2 writes the raw code; these are the operator-facing words for
// the three delivery attempts the resolver makes, in order. Anything else
// renders as the raw value rather than being swallowed.
const MATCH_STRATEGY_LABELS: Record<string, string> = {
  'FM-Depot': 'Depot',
  'FM-Addr': 'Address radius',
  Legacy: 'Legacy',
};

const OUTCOME_COLOURS: Record<string, string> = {
  AssignedToRoute: 'green',
  AssignedToRouteViaCustomPolygon: 'brand',
  NoMatch: 'red',
  NoWindowMatch: 'orange',
  Ambiguous: 'orange',
};

function TableRow({ entry: e, expanded, onToggle }: {
  entry: AutoAssignLogEntry;
  expanded: boolean;
  onToggle: () => void;
}) {
  const target = e.resolvedCourierName
    ? `Courier: ${e.resolvedCourierName}`
    : e.resolvedAgentName
    ? `Agent: ${e.resolvedAgentName}`
    : e.resolvedNpAgentName
    ? `NP: ${e.resolvedNpAgentName}`
    : '-';
  const outcomeColour = OUTCOME_COLOURS[e.outcome] ?? 'gray';
  return (
    <>
      <tr className="border-t cursor-pointer" style={{ borderColor: 'var(--dd-outline-variant)' }}
        onClick={onToggle}>
        <td className="px-2 py-1  whitespace-nowrap" style={{ color: 'var(--mantine-color-dimmed)' }}>
          {formatDate(e.createdAtUtc)}
        </td>
        <td className="px-2 py-1">{e.side}</td>
        <td className="px-2 py-1">{e.pickupZip ?? '-'}</td>
        <td className="px-2 py-1">
          <Badge variant="light" size="xs" color={outcomeColour}>{e.outcome}</Badge>
        </td>
        <td className="px-2 py-1 whitespace-nowrap">
          {e.matchStrategy
            ? <Badge variant="light" size="xs" color="gray">
                {MATCH_STRATEGY_LABELS[e.matchStrategy] ?? e.matchStrategy}
              </Badge>
            : <span className="" style={{ color: 'var(--mantine-color-dimmed)' }}>-</span>}
        </td>
        <td className="px-2 py-1">
          {e.resolvedRouteId != null
            ? <><span className="font-medium">{e.resolvedRouteName ?? '(unnamed)'}</span>
                <span className="ml-1" style={{ color: 'var(--mantine-color-dimmed)' }}>#{e.resolvedRouteId}</span></>
            : <span className="" style={{ color: 'var(--mantine-color-dimmed)' }}>-</span>}
        </td>
        <td className="px-2 py-1 text-[color:var(--mantine-color-text)]">{target}</td>
        <td className="px-2 py-1" style={{ color: 'var(--mantine-color-dimmed)' }}>
          {e.jobId ?? e.jobBookingId ?? '-'}
        </td>
        <td className="px-2 py-1  truncate max-w-[8rem]" style={{ color: 'var(--mantine-color-dimmed)' }} title={e.triggerSource}>
          {e.triggerSource}
        </td>
      </tr>
      {expanded && (
        <tr className="border-t" style={{ borderColor: 'var(--dd-outline-variant)', background: 'var(--dd-surface)' }}>
          <td colSpan={9} className="px-4 py-2">
            <pre className="text-[10px] p-2 rounded border overflow-x-auto" style={{ background: 'var(--dd-surface-container)', borderColor: 'var(--dd-outline-variant)' }}>
              {JSON.stringify(e, null, 2)}
            </pre>
          </td>
        </tr>
      )}
    </>
  );
}

function formatDate(iso: string): string {
  try {
    const d = new Date(iso);
    return d.toISOString().replace('T', ' ').slice(0, 19);
  } catch { return iso; }
}

