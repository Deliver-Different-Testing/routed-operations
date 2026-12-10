import { useCallback, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router';
import { LoadingState } from '../../components/common/LoadingState';
import { RosterPickerModal } from '@/components/tenant/RosterPickerModal';
import { TargetTypeChip } from '@/components/tenant/TargetTypeChip';
import { AssignTargetPicker, AssignTargetValue } from '@/components/common/AssignTargetPicker';
import {
  recurringRouteService,
  type AssignableTargets,
  type AssignTargetType,
  type RecurringRoute,
  type RouteRosterEntry,
} from '@/services/recurringRouteService';
import { useSharedTargets } from './SharedTargetsContext';
import { ROUTE_ROSTER_DOW_LABELS as DOW_LABELS } from '@/lib/routeRosterDow';
import { localIsoDate, splitOverrides } from '@/lib/rosterOverrides';
import { rosterJobsToast } from '@/lib/rosterJobsToast';
import { useToast } from '@/context/ToastContext';
import { NativeSelect, TextInput, Box, Group, Text, SimpleGrid } from '@mantine/core';
import { Button } from '../../components/common/Button';
import styles from './RouteRosterTab.module.css';
import { NoData } from '../../components/common/no-data';

// Route Roster tab (Recurring Routes spec 4). Per-route weekly DOW pattern +
// date overrides + 14-day preview. Ported from Configurator's inline RosterTab.
// Backs the existing /api/recurring-routes/{routeId}/roster endpoint.

function typeName(t: number | null): AssignTargetType | null {
  return t === 1 ? 'Courier' : t === 2 ? 'Agent' : t === 3 ? 'NetworkPartner' : null;
}
function typeCode(t: AssignTargetType): number {
  return t === 'Courier' ? 1 : t === 'Agent' ? 2 : 3;
}

export function RouteRosterTab() {
  const [routes, setRoutes] = useState<RecurringRoute[]>([]);
  // Shared with the other tabs - one fetch per page load.
  const { targets } = useSharedTargets();
  const toast = useToast();
  const [bootLoading, setBootLoading] = useState(true);

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const r = await recurringRouteService.list();
        if (!alive) return;
        setRoutes(r.response ?? []);
      } finally {
        if (alive) setBootLoading(false);
      }
    })();
    return () => { alive = false; };
  }, []);

  const activeRoutes = useMemo(() => routes.filter((r) => r.active), [routes]);
  const [selectedRouteId, setSelectedRouteId] = useState<number | null>(activeRoutes[0]?.routeId ?? null);
  const [entries, setEntries] = useState<RouteRosterEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  // ?route=<id> preselects a route (shared links, "open roster" from elsewhere).
  const [params, setParams] = useSearchParams();
  const routeParam = Number(params.get('route'));
  useEffect(() => {
    if (routeParam && activeRoutes.some((r) => r.routeId === routeParam)) {
      setSelectedRouteId(routeParam);
    } else if (selectedRouteId == null && activeRoutes.length) {
      setSelectedRouteId(activeRoutes[0].routeId);
    }
    // selectedRouteId is deliberately not a dependency: only the URL and the loaded routes drive this.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeRoutes, routeParam]);

  const pickRoute = (id: number) => {
    setSelectedRouteId(id);
    setParams((prev) => {
      const next = new URLSearchParams(prev);
      next.set('route', String(id));
      return next;
    }, { replace: true });
  };

  const refresh = useCallback(async () => {
    if (selectedRouteId == null) { setEntries([]); return; }
    setLoading(true); setErr(null);
    try {
      const res = await recurringRouteService.getRoster(selectedRouteId);
      setEntries(res.response ?? []);
    } catch (e: unknown) {
      setErr((e as Error).message ?? 'Couldn’t load roster');
    } finally {
      setLoading(false);
    }
  }, [selectedRouteId]);

  useEffect(() => { refresh(); }, [refresh]);

  if (bootLoading) {
    return <LoadingState>Loading routes...</LoadingState>;
  }

  if (activeRoutes.length === 0) {
    return <NoData title="No active routes" message="Activate a route on the Routes tab first." />;
  }

  const route = activeRoutes.find((r) => r.routeId === selectedRouteId) ?? activeRoutes[0];

  // #1168: removed rows are inactive; never show them here (the server already filters by default).
  const active = entries.filter((e) => e.isActive);
  const weekly = active.filter((e) => e.rosterDate === null);
  const overrides = active.filter((e) => e.rosterDate !== null).sort((a, b) => (a.rosterDate ?? '').localeCompare(b.rosterDate ?? ''));
  const dowEntry: Record<number, RouteRosterEntry> = {};
  weekly.forEach((e) => { if (e.dayOfWeek != null) dowEntry[e.dayOfWeek] = e; });

  const setDow = async (dow: number, value: AssignTargetValue | null) => {
    const existing = weekly.find((e) => e.dayOfWeek === dow);
    let res: { jobsUpdated?: number | null; jobsPending?: number | null } | null = null;
    try {
      if (value === null) {
        if (existing) {
          res = await recurringRouteService.removeRoster(route.routeId, existing.routeRosterId);
        }
      } else {
        res = await recurringRouteService.addRoster(route.routeId, {
          targetType: typeCode(value.type),
          targetId: value.id,
          rosterDate: null,
          dayOfWeek: dow,
        });
      }
    } catch (e) {
      toast.show((e as Error).message, 'error');
    }
    if (res) {
      const t = rosterJobsToast('Roster saved', res.jobsUpdated, res.jobsPending);
      toast.show(t.message, t.kind);
    }
    refresh();
  };

  return (
    <Box className={styles.s2}>
      <Group gap={8} wrap="nowrap">
        <Text component="span" className={styles.s3}>Route:</Text>
        <NativeSelect className={styles.s4} value={selectedRouteId ?? ''} onChange={(e) => pickRoute(parseInt(e.target.value, 10))}>
          {activeRoutes.map((r) => <option key={r.routeId} value={r.routeId}>{r.name}</option>)}
        </NativeSelect>
      </Group>

      {err && <Box bdrs="sm" bd="1px solid var(--dd-outline-variant)" px="md" py="sm" fz="sm" className={styles.s5}>{err}</Box>}
      {loading && <LoadingState>Loading roster...</LoadingState>}

      <SimpleGrid cols={{ base: 1, md: 2 }} spacing="lg">
        <Box className={styles.s2}>
          <Card title="Default Weekly Pattern" subtitle="Courier / Agent / NP rostered on each day of week. Leave blank to fall back to the route's default.">
            <Box className={styles.s7}>
              {[1, 2, 3, 4, 5, 6, 0].map((dow) => (
                <WeeklyDayRow
                  key={dow}
                  dow={dow}
                  entry={dowEntry[dow] ?? null}
                  route={route}
                  targets={targets}
                  onSet={(v) => setDow(dow, v)}
                />
              ))}
            </Box>
          </Card>

          <DateOverrides
            route={route}
            overrides={overrides}
            targets={targets}
            onChanged={refresh}
          />
        </Box>

        <div>
          <Card title="14-Day Preview" subtitle="Who's rostered for this route over the next 14 days. Date overrides > weekly pattern > default.">
            <FourteenDayPreview route={route} entries={active} />
          </Card>
          <Box mt="md" bdrs="var(--mantine-radius-card)" bd="1px solid var(--dd-outline-variant)" p="md" className={styles.s8} data-testid="roster-downstream-note">
            <Box fw={600} mb={4}>How this is used downstream</Box>
            The same precedence logic (date override, then DOW pattern, then default) runs in <code className={styles.s9}>uspPrebookSet</code> each night.
            For a <strong>Courier</strong> the picked courier is written to <code className={styles.s9}>tucJob.ucjbCourierID</code>.
            {/* TODO(D3F): Steve to confirm a future partner job is stamped now and set to 105 on its own day (UTL_fnRosterAgentStampOnly); reword if D3F is switched off. */}
            For an <strong>Agent</strong> or <strong>Network Partner</strong> it is written to <code className={styles.s9}>tucJob.AgentID</code> (and <code className={styles.s9}>NpAgentId</code> for a Network Partner), with no courier, on this route's leg only; status 105 (Ground Agent Assigned) is set on the job's own day.
            RunViewer displays each day's run with whoever is rostered.
            <Box mt={8} className={styles.s10}>
              Jobs assigned by hand, and jobs already picked up or done, are kept as they are: the roster never moves them.
            </Box>
          </Box>
        </div>
      </SimpleGrid>
    </Box>
  );
}

function WeeklyDayRow({
  dow,
  entry,
  route,
  targets,
  onSet,
}: {
  dow: number;
  entry: RouteRosterEntry | null;
  route: RecurringRoute;
  targets: AssignableTargets | null;
  onSet: (v: AssignTargetValue | null) => void;
}) {
  const [editing, setEditing] = useState(false);
  const currentType = typeName(entry?.targetType ?? null);
  const current: AssignTargetValue | null =
    currentType && entry?.targetId ? { type: currentType, id: entry.targetId } : null;

  return (
    <Group gap="sm" wrap="nowrap">
      <Box w={40} fw={500} className={styles.s11}>{DOW_LABELS[dow]}</Box>
      <Group gap={0} justify="space-between" wrap="nowrap" flex={1} bd="1px solid var(--dd-outline-variant)" bdrs="sm" px="sm" py={8} >
        {entry?.targetName ? (
          <Text component="span" fz="sm" display="flex" className={styles.s12}>
            {entry.targetName}
            {typeName(entry.targetType) && <TargetTypeChip type={typeName(entry.targetType)!} />}
          </Text>
        ) : (
          <Group gap={6} wrap="nowrap">
            <span className={`${styles.badge} ${styles.badgeDefault}`}>Default</span>
            <Text component="span" fz="sm" className={styles.s6}>{route.defaultTargetName || 'No default target'}</Text>
          </Group>
        )}
        <Button type="submit" variant="ghost" size="sm" aria-label={`Edit ${DOW_LABELS[dow]} assignment`}
          onClick={() => setEditing(true)}>Edit</Button>
      </Group>
      {editing && (
        <RosterPickerModal
          title={`${DOW_LABELS[dow]} assignment`}
          targets={targets}
          value={current}
          onClose={() => setEditing(false)}
          onSave={(v) => { setEditing(false); onSet(v); }}
        />
      )}
    </Group>
  );
}

function DateOverrides({
  route,
  overrides,
  targets,
  onChanged,
}: {
  route: RecurringRoute;
  overrides: RouteRosterEntry[];
  targets: AssignableTargets | null;
  onChanged: () => void;
}) {
  const [date, setDate] = useState('');
  const [target, setTarget] = useState<AssignTargetValue | null>(null);
  const toast = useToast();

  const add = async () => {
    if (!date || !target) return;
    try {
      const res = await recurringRouteService.addRoster(route.routeId, {
        targetType: typeCode(target.type),
        targetId: target.id,
        rosterDate: date,
        dayOfWeek: null,
      });
      const t = rosterJobsToast('Override saved', res.jobsUpdated, res.jobsPending);
      toast.show(t.message, t.kind);
    } catch (e) {
      toast.show((e as Error).message, 'error');
      return;
    }
    setDate('');
    setTarget(null);
    onChanged();
  };
  const remove = async (id: number) => {
    try {
      const res = await recurringRouteService.removeRoster(route.routeId, id);
      const t = rosterJobsToast('Override removed', res.jobsUpdated, res.jobsPending);
      toast.show(t.message, t.kind);
    } catch (e) {
      toast.show((e as Error).message, 'error');
    }
    onChanged();
  };
  const { upcoming, past } = splitOverrides(overrides, localIsoDate());
  const renderOverride = (o: RouteRosterEntry) => {
    const d = o.rosterDate ? new Date(o.rosterDate) : null;
    const when = d ? d.toLocaleDateString('en-US', { weekday: 'short', day: 'numeric', month: 'short' }) : '-';
    return (
      <Group key={o.routeRosterId} gap={0} justify="space-between" wrap="nowrap" bd="1px solid var(--dd-outline-variant)" px="sm" py={8} bdrs="sm" className={styles.s15}>
        <Group gap={6} wrap="nowrap">
          <Text component="span" fw={500} className={styles.s16}>{when}</Text>
          <Text component="span" ml={8} className={styles.s16}>{'→'} {o.targetName || '-'}</Text>
          {typeName(o.targetType) && <TargetTypeChip type={typeName(o.targetType)!} />}
        </Group>
        <Button type="submit" variant="ghost" size="sm"
          aria-label={`Remove override for ${when}, ${o.targetName || 'no target'}`}
          onClick={() => remove(o.routeRosterId)}>Remove</Button>
      </Group>
    );
  };

  return (
    <Card title="Date Overrides" subtitle="Specific-date assignments. Wins over the weekly pattern when both exist for the same date.">
      <Box mb="md" className={styles.s13}>
        {overrides.length === 0
          ? <Box py={8} className={styles.s14}>No date overrides yet.</Box>
          : (
            <>
              {upcoming.length === 0
                ? <Box py={8} className={styles.s14}>No upcoming overrides.</Box>
                : upcoming.map(renderOverride)}
              {past.length > 0 && (
                <details>
                  <summary>Past ({past.length})</summary>
                  {past.map(renderOverride)}
                </details>
              )}
            </>
          )}
      </Box>
      <Box pt="sm" className={styles.s17}>
        <Group gap={8} align="stretch" wrap="nowrap">
          <Box w={176}>
            <label className={styles.s18}>Date</label>
            <TextInput type="date" value={date} onChange={(e) => setDate(e.currentTarget.value)} />
          </Box>
          <Box flex={1}>
            <label className={styles.s18}>Assignment</label>
            <AssignTargetPicker targets={targets} value={target} onChange={setTarget} />
          </Box>
        </Group>
        <Group gap={0} align="stretch" justify="flex-end" wrap="nowrap">
          <Button variant="primary" size="md" onClick={add} disabled={!date || !target}>
            Add Override
          </Button>
        </Group>
      </Box>
    </Card>
  );
}

function FourteenDayPreview({
  route,
  entries,
}: {
  route: RecurringRoute;
  entries: RouteRosterEntry[];
}) {
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const days = Array.from({ length: 14 }, (_, i) => {
    const d = new Date(today); d.setDate(today.getDate() + i);
    const iso = localIsoDate(d); // #1168: local calendar date, not the UTC date of local midnight
    const dow = d.getDay();
    const dateOverride = entries.find((e) => e.rosterDate?.slice(0, 10) === iso);
    const dowPattern = entries.find((e) => e.rosterDate === null && e.dayOfWeek === dow);
    let name = route.defaultTargetName || 'Unassigned';
    let type: AssignTargetType | null = typeName(route.defaultTargetType);
    let source: 'override' | 'pattern' | 'default' = 'default';
    if (dateOverride) { name = dateOverride.targetName || name; type = typeName(dateOverride.targetType); source = 'override'; }
    else if (dowPattern) { name = dowPattern.targetName || name; type = typeName(dowPattern.targetType); source = 'pattern'; }
    return { date: d, source, name, type };
  });

  return (
    <Box className={styles.s19}>
      {days.map((p, i) => {
        const tone = p.source === 'override' ? styles.previewOverride : i === 0 ? styles.previewToday : styles.previewIdle;
        const badgeTone = p.source === 'override'
          ? styles.badgeOverride
          : p.source === 'pattern' ? styles.badgePattern : styles.badgeDefault;
        return (
          <div key={i} data-testid="preview-row" className={`${styles.previewRow} ${tone}`}>
            <Group gap="sm" wrap="nowrap">
              <Box w={80} className={styles.s6}>
                {p.date.toLocaleDateString('en-US', { weekday: 'short', day: 'numeric', month: 'short' })}
              </Box>
              {i === 0 && <Text component="span" display="inline-flex" px={8} py={2} fw={500} className={styles.s20}>Today</Text>}
            </Group>
            <Group gap={8} wrap="nowrap">
              <Box className={styles.s21}>{p.name}</Box>
              {p.type && <TargetTypeChip type={p.type} />}
              <span className={`${styles.badge} ${badgeTone}`}>{p.source}</span>
            </Group>
          </div>
        );
      })}
    </Box>
  );
}

function Card({ title, subtitle, children }: { title: string; subtitle?: string; children: React.ReactNode }) {
  return (
    <Box bdrs="var(--mantine-radius-card)" bd="1px solid var(--dd-outline-variant)" p="lg" className={styles.s22}>
      <Box mb="sm">
        <h3 className={styles.s23}>{title}</h3>
        {subtitle && <Text component="p" mt={2} className={styles.s14}>{subtitle}</Text>}
      </Box>
      {children}
    </Box>
  );
}
