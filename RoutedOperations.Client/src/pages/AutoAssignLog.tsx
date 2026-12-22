import { useEffect, useMemo, useState } from 'react';
import { useToast } from '../context/ToastContext';
import { Badge, Checkbox, NativeSelect, TextInput, Stack, Group, Box, Text, Table } from '@mantine/core';
import { Button } from '../components/common/Button';
import { Panel } from '../components/common/Panel';
import { PanelHeader } from '../components/common/PanelHeader';
import { TabStrip } from '../components/common/TabStrip';
import {
  autoAssignLogService,
  type AutoAssignLogEntry,
  type AutoAssignLogPage,
  type AutoAssignLogQuery,
  type UnresolvedBookingEntry,
  type UnresolvedBookingPage,
  type UnresolvedBookingQuery,
} from '../services/autoAssignLogService';
import styles from './AutoAssignLog.module.css';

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
    <Stack gap={0} h="100%">
      <PanelHeader
        title="Route Auto-Assign Diagnostics"
        headingLevel={1}
        action={
          <TabStrip<'log' | 'unresolved'>
            tabs={[
              { key: 'log', label: 'Auto-Assign Log' },
              { key: 'unresolved', label: 'Unresolved Recurring Bookings' },
            ]}
            active={tab}
            onChange={setTab}
          />
        }
      />

      <Box flex={1} mih={0}>
        {tab === 'log' ? <AutoAssignLogTab /> : <UnresolvedRecurringBookingsTab />}
      </Box>
    </Stack>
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

  // Built at call time so the time window moves on every load and a page or page-size
  // change is not read from the previous render's state.
  const buildQuery = (over: { page?: number; pageSize?: number } = {}): AutoAssignLogQuery => {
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
      page: over.page ?? page,
      pageSize: over.pageSize ?? pageSize,
    };
  };

  const load = async (over: { page?: number; pageSize?: number } = {}) => {
    setLoading(true);
    try {
      const res = await autoAssignLogService.getLog(buildQuery(over));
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
    void load({ page: 1 });
  };

  const exportCsv = () => {
    if (!data || data.entries.length === 0) return;
    const header = [
      'LogId', 'CreatedAtUtc', 'Side', 'JobId', 'JobNumber', 'JobBookingId', 'SpeedId',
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
      e.logId, e.createdAtUtc, e.side, e.jobId, e.jobNumber, e.jobBookingId, e.speedId,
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
    <Stack gap={0} h="100%">
      <Group gap={8} wrap="nowrap" px="sm" py={6} fz="xs" className={styles.s1} style={{ background: 'var(--dd-surface-container)', borderColor: 'var(--dd-outline-variant)' }}>
        <span className="" style={{ color: 'var(--mantine-color-dimmed)' }}>
          {data ? `${data.total.toLocaleString()} entr${data.total === 1 ? 'y' : 'ies'} match` : 'loading…'}
        </span>
        <Box flex={1} />
        <Button variant="neutral" size="sm" onClick={exportCsv}
          disabled={!data || data.entries.length === 0}>
          Copy filtered as CSV
        </Button>
        <Button variant="neutral" size="sm" onClick={() => void load()} disabled={loading}>
          {loading ? 'Loading…' : 'Refresh'}
        </Button>
      </Group>

      <Stack gap="sm" flex={1} mih={0} p="sm">
        <Box className={styles.s3}>
        <Panel title="Filters">
          <Group gap="sm" align="flex-end" fz="xs" p="sm">
            <label className={styles.s4}>
              <Text component="span" display="block" mb={4} style={{ color: 'var(--mantine-color-dimmed)' }}>Outcome</Text>
              <NativeSelect value={outcome} onChange={(e) => setOutcome(e.target.value)}
                size="xs">
                <option value="">All outcomes</option>
                <option value="AssignedToRoute">Assigned</option>
                <option value="AssignedToRouteViaCustomPolygon">Assigned via custom polygon</option>
                <option value="NoMatch">No match</option>
                <option value="NoWindowMatch">No window match</option>
                <option value="NotLinkedSchedule">Not a linked schedule</option>
                <option value="OriginTestRequired">Origin test required</option>
                <option value="Ambiguous">Ambiguous</option>
                <option value="LegAssigned">Leg: route + driver</option>
                <option value="LegRouteOnly">Leg: route, no driver</option>
                <option value="LegUnassigned">Leg: no route</option>
              </NativeSelect>
            </label>
            <label className={styles.s5}>
              <Text component="span" display="block" mb={4} style={{ color: 'var(--mantine-color-dimmed)' }}>Side</Text>
              <NativeSelect value={side} onChange={(e) => setSide(e.target.value)} size="xs">
                <option value="">All sides</option>
                <option value="Pickup">Pickup</option>
                <option value="Delivery">Delivery</option>
                <option value="DEL">DEL leg</option>
                <option value="Parent">Parent leg</option>
                <option value="LHP">LHP leg</option>
                <option value="LH">LH leg</option>
                <option value="Leg">Other leg</option>
              </NativeSelect>
            </label>
            <label className={styles.s6}>
              <Text component="span" display="block" mb={4} style={{ color: 'var(--mantine-color-dimmed)' }}>Time range</Text>
              <NativeSelect value={range} onChange={(e) => setRange(e.target.value as typeof range)}
                size="xs">
                <option value="1h">Last 1 hour</option>
                <option value="24h">Last 24 hours</option>
                <option value="7d">Last 7 days</option>
                <option value="all">All history</option>
              </NativeSelect>
            </label>
            <label className={styles.s5}>
              <Text component="span" display="block" mb={4} style={{ color: 'var(--mantine-color-dimmed)' }}>Route id</Text>
              <TextInput type="text" value={routeIdText} onChange={(e) => setRouteIdText(e.target.value)}
                size="xs" placeholder="e.g. 1" />
            </label>
            <Button variant="secondary" onClick={applyFilters}>Apply</Button>
          </Group>
        </Panel>
        </Box>

        <Box flex={1} mih={0}>
        <Panel title="Entries">
          <Box p="sm" className={styles.s7}>
            <Table className={styles.s8}>
              <Table.Thead className={styles.s9} style={{ background: 'var(--dd-surface)' }}>
                <Table.Tr className={styles.s10} style={{ color: 'var(--mantine-color-dimmed)' }}>
                  <Table.Th className={styles.s11}>Time (UTC)</Table.Th>
                  <Table.Th className={styles.s12}>Side</Table.Th>
                  <Table.Th className={styles.s13}>Zip</Table.Th>
                  <Table.Th className={styles.s14}>Outcome</Table.Th>
                  <Table.Th className={styles.s15}>Match strategy</Table.Th>
                  <Table.Th className={styles.s16}>Resolved Route</Table.Th>
                  <Table.Th className={styles.s16}>Resolved Target</Table.Th>
                  <Table.Th className={styles.s13}>Job</Table.Th>
                  <Table.Th className={styles.s17}>Trigger</Table.Th>
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {data?.entries.map((e) => (
                  <TableRow key={e.logId} entry={e}
                    expanded={expandedId === e.logId}
                    onToggle={() => setExpandedId((prev) => prev === e.logId ? null : e.logId)} />
                ))}
                {data && data.entries.length === 0 && (
                  <Table.Tr><Table.Td colSpan={9} className={styles.s18} style={{ color: 'var(--mantine-color-dimmed)' }}>
                    {loading ? 'Loading…' : 'No entries match the filters.'}
                  </Table.Td></Table.Tr>
                )}
              </Table.Tbody>
            </Table>
          </Box>
          {data && data.total > pageSize && (
            <Group gap={8} wrap="nowrap" mt="sm" fz="xs" px="sm" pb="sm" style={{ color: 'var(--mantine-color-dimmed)' }}>
              <span>Page {data.page} of {totalPages}</span>
              <Box flex={1} />
              <Button variant="neutral" size="sm" onClick={() => { setPage(1); void load({ page: 1 }); }} disabled={data.page === 1}>First</Button>
              <Button variant="neutral" size="sm" onClick={() => { setPage(data.page - 1); void load({ page: data.page - 1 }); }} disabled={data.page === 1}>Prev</Button>
              <Button variant="neutral" size="sm" onClick={() => { setPage(data.page + 1); void load({ page: data.page + 1 }); }} disabled={data.page >= totalPages}>Next</Button>
              <Button variant="neutral" size="sm" onClick={() => { setPage(totalPages); void load({ page: totalPages }); }} disabled={data.page >= totalPages}>Last</Button>
              <NativeSelect value={pageSize} onChange={(e) => { setPageSize(Number(e.target.value)); setPage(1); void load({ page: 1, pageSize: Number(e.target.value) }); }}
                size="xs" w={96}>
                <option value="25">25 / page</option>
                <option value="50">50 / page</option>
                <option value="100">100 / page</option>
                <option value="200">200 / page</option>
              </NativeSelect>
            </Group>
          )}
        </Panel>
        </Box>
      </Stack>
    </Stack>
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
    <Stack gap={0} h="100%">
      <Group gap={8} wrap="nowrap" px="sm" py={6} fz="xs" className={styles.s1} style={{ background: 'var(--dd-surface-container)', borderColor: 'var(--dd-outline-variant)' }}>
        <span className="" style={{ color: 'var(--mantine-color-dimmed)' }}>
          {data
            ? `${data.total.toLocaleString()} unresolved recurring booking${data.total === 1 ? '' : 's'}`
            : 'loading…'}
        </span>
        <Box flex={1} />
        <Button variant="neutral" size="sm" onClick={exportCsv}
          disabled={!data || data.entries.length === 0}>
          Copy filtered as CSV
        </Button>
        <Button variant="neutral" size="sm" onClick={load} disabled={loading}>
          {loading ? 'Loading…' : 'Refresh'}
        </Button>
      </Group>

      <Stack gap="sm" flex={1} mih={0} p="sm">
        <Box className={styles.s3}>
        <Panel title="Filters">
          <Group gap="sm" align="flex-end" fz="xs" p="sm">
            <label className={styles.s5}>
              <Text component="span" display="block" mb={4} style={{ color: 'var(--mantine-color-dimmed)' }}>Client id</Text>
              <TextInput type="text" value={clientIdText} onChange={(e) => setClientIdText(e.target.value)}
                size="xs" placeholder="e.g. 123" />
            </label>
            <label className={styles.s5}>
              <Text component="span" display="block" mb={4} style={{ color: 'var(--mantine-color-dimmed)' }}>Schedule id</Text>
              <TextInput type="text" value={scheduleIdText} onChange={(e) => setScheduleIdText(e.target.value)}
                size="xs" placeholder="e.g. 42" />
            </label>
            <label className={styles.s5}>
              <Text component="span" display="block" mb={4} style={{ color: 'var(--mantine-color-dimmed)' }}>Speed id</Text>
              <TextInput type="text" value={speedIdText} onChange={(e) => setSpeedIdText(e.target.value)}
                size="xs" placeholder="e.g. 128" />
            </label>
            <label className={styles.s19}>
              <Checkbox checked={missingCoordsOnly} onChange={(e) => setMissingCoordsOnly(e.target.checked)} size="xs" />
              <Text component="span" className={styles.s20}>Missing pickup coords only</Text>
            </label>
            <Button variant="secondary" onClick={applyFilters}>Apply</Button>
          </Group>
        </Panel>
        </Box>

        <Box flex={1} mih={0}>
        <Panel title="Bookings">
          <Box p="sm" className={styles.s7}>
            <Table className={styles.s8}>
              <Table.Thead className={styles.s9} style={{ background: 'var(--dd-surface)' }}>
                <Table.Tr className={styles.s10} style={{ color: 'var(--mantine-color-dimmed)' }}>
                  <Table.Th className={styles.s13}>Booking Id</Table.Th>
                  <Table.Th className={styles.s15}>Job Number</Table.Th>
                  <Table.Th className={styles.s16}>Client</Table.Th>
                  <Table.Th className={styles.s16}>Speed</Table.Th>
                  <Table.Th className={styles.s16}>Schedule</Table.Th>
                  <Table.Th className={styles.s13}>Pickup Zip</Table.Th>
                  <Table.Th className={styles.s13}>Delivery Zip</Table.Th>
                  <Table.Th className={styles.s17}>Coords</Table.Th>
                  <Table.Th className={styles.s17}>Next Due</Table.Th>
                  <Table.Th className={styles.s17}>Created</Table.Th>
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {data?.entries.map((e) => (
                  <UnresolvedRow key={e.ucbkId} entry={e} />
                ))}
                {data && data.entries.length === 0 && (
                  <Table.Tr><Table.Td colSpan={10} className={styles.s18} style={{ color: 'var(--mantine-color-dimmed)' }}>
                    {loading ? 'Loading…' : 'No unresolved recurring bookings match the filters.'}
                  </Table.Td></Table.Tr>
                )}
              </Table.Tbody>
            </Table>
          </Box>
          {data && data.total > pageSize && (
            <Group gap={8} wrap="nowrap" mt="sm" fz="xs" px="sm" pb="sm" style={{ color: 'var(--mantine-color-dimmed)' }}>
              <span>Page {data.page} of {totalPages}</span>
              <Box flex={1} />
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
            </Group>
          )}
        </Panel>
        </Box>
      </Stack>
    </Stack>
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
    <Table.Tr className={styles.s21} style={{ borderColor: 'var(--dd-outline-variant)' }}>
      <Table.Td className={styles.s16} style={{ color: 'var(--mantine-color-dimmed)' }}>#{e.ucbkId}</Table.Td>
      <Table.Td className={styles.s16}>{e.ucbkJobNumber ?? '-'}</Table.Td>
      <Table.Td className={styles.s16}>
        {e.clientName
          ? <><Text component="span" fw={500}>{e.clientName}</Text>
              {e.ucbkClientId != null && <Text component="span" ml={4} style={{ color: 'var(--mantine-color-dimmed)' }}>#{e.ucbkClientId}</Text>}</>
          : e.ucbkClientId != null ? <span className="" style={{ color: 'var(--mantine-color-dimmed)' }}>#{e.ucbkClientId}</span>
          : <span className="" style={{ color: 'var(--mantine-color-dimmed)' }}>-</span>}
      </Table.Td>
      <Table.Td className={styles.s16}>
        {e.speedName ?? (e.ucbkSpeed != null ? `#${e.ucbkSpeed}` : '-')}
      </Table.Td>
      <Table.Td className={styles.s22} title={e.scheduleName ?? ''}>
        {e.scheduleName ?? (e.scheduleId != null ? `#${e.scheduleId}` : <span className="" style={{ color: 'var(--mantine-color-dimmed)' }}>none</span>)}
      </Table.Td>
      <Table.Td className={styles.s16}>{e.pickupZip ?? '-'}</Table.Td>
      <Table.Td className={styles.s16}>{e.deliveryZip ?? '-'}</Table.Td>
      <Table.Td className={styles.s16}>{coordsBadge}</Table.Td>
      <Table.Td className={styles.s16} style={{ color: 'var(--mantine-color-dimmed)' }}>{formatDateShort(e.ucbkNextDue)}</Table.Td>
      <Table.Td className={styles.s16} style={{ color: 'var(--mantine-color-dimmed)' }}>{formatDateShort(e.createdTime)}</Table.Td>
    </Table.Tr>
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
  NotLinkedSchedule: 'orange',
  OriginTestRequired: 'orange',
  Ambiguous: 'orange',
  LegAssigned: 'green',
  LegRouteOnly: 'orange',
  LegUnassigned: 'red',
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
      <Table.Tr className={styles.s23} style={{ borderColor: 'var(--dd-outline-variant)' }}
        onClick={onToggle}>
        <Table.Td className={styles.s24} style={{ color: 'var(--mantine-color-dimmed)' }}>
          {formatDate(e.createdAtUtc)}
        </Table.Td>
        <Table.Td className={styles.s16}>{e.side}</Table.Td>
        <Table.Td className={styles.s16}>{e.pickupZip ?? '-'}</Table.Td>
        <Table.Td className={styles.s16}>
          <Badge variant="light" size="xs" color={outcomeColour}>{e.outcome}</Badge>
        </Table.Td>
        <Table.Td className={styles.s24}>
          {e.matchStrategy
            ? <Badge variant="light" size="xs" color="gray">
                {MATCH_STRATEGY_LABELS[e.matchStrategy] ?? e.matchStrategy}
              </Badge>
            : <span className="" style={{ color: 'var(--mantine-color-dimmed)' }}>-</span>}
        </Table.Td>
        <Table.Td className={styles.s16}>
          {e.resolvedRouteId != null
            ? <><Text component="span" fw={500}>{e.resolvedRouteName ?? '(unnamed)'}</Text>
                <Text component="span" ml={4} style={{ color: 'var(--mantine-color-dimmed)' }}>#{e.resolvedRouteId}</Text></>
            : <span className="" style={{ color: 'var(--mantine-color-dimmed)' }}>-</span>}
        </Table.Td>
        <Table.Td className={styles.s25}>{target}</Table.Td>
        <Table.Td className={styles.s16} style={{ color: 'var(--mantine-color-dimmed)' }}>
          {e.jobNumber ?? e.jobId ?? e.jobBookingId ?? '-'}
        </Table.Td>
        <Table.Td className={styles.s26} style={{ color: 'var(--mantine-color-dimmed)' }} title={e.triggerSource}>
          {e.triggerSource}
        </Table.Td>
      </Table.Tr>
      {expanded && (
        <Table.Tr className={styles.s21} style={{ borderColor: 'var(--dd-outline-variant)', background: 'var(--dd-surface)' }}>
          <Table.Td colSpan={9} className={styles.s27}>
            <pre className={styles.s28} style={{ background: 'var(--dd-surface-container)', borderColor: 'var(--dd-outline-variant)' }}>
              {JSON.stringify(e, null, 2)}
            </pre>
          </Table.Td>
        </Table.Tr>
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

