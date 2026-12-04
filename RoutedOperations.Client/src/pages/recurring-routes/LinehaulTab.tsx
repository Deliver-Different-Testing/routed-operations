import { useCallback, useEffect, useMemo, useState } from 'react';
import { LoadingState, TableSkeletonRows } from '../../components/common/LoadingState';
import { NoData } from '../../components/common/no-data';
import { RouteTypeChip } from '@/components/tenant/RouteTypeChip';
import { RowActionsMenu } from '@/components/tenant/RowActionsMenu';
import { TargetTypeChip } from '@/components/tenant/TargetTypeChip';
import { AssignTargetPicker, AssignTargetValue } from '@/components/common/AssignTargetPicker';
import { ModalCloseButton } from '@/components/common/ModalCloseButton';
import { TimeField } from '@/components/common/TimeField';
import { MappedStopsDrilldown } from './MappedStopsDrilldown';
import { AssignableTargets } from '@/services/recurringRouteService';
import { useAuth } from '@/context/AuthContext';
import { rateScheduleService, ReportingSpeed } from '@/services/rateScheduleService';
import { useSharedTargets } from './SharedTargetsContext';
import { depotOptions, hasInactiveDepot, INACTIVE_DEPOT_MESSAGE } from '@/lib/depotOptions';
import {
  linehaulService,
  extractLinehaulError,
  TenantLinehaulRun,
  TenantLinehaulRunUpsert,
  TenantLinehaulBookingLookup,
  LinehaulLookups,
  LinehaulScheduleBinding,
  LinehaulMode,
  LinehaulModeValue,
} from '@/services/linehaulService';
import { Anchor, Checkbox, NativeSelect, TextInput, UnstyledButton, Box, Group, Text, Stack, SimpleGrid, SegmentedControl, Table } from '@mantine/core';
import { Button } from '../../components/common/Button';
import { Modal } from '../../components/common/Modal';
import styles from './LinehaulTab.module.css';

// Linehaul tab (Recurring Routes spec 3). Full inline CRUD over depot-to-depot
// middle-mile runs. Mirrors the Routes tab's table/lozenge/modal chrome. No
// DespatchWeb / ClientManager hops.
export function LinehaulTab() {
  const [runs, setRuns] = useState<TenantLinehaulRun[]>([]);
  const [lookups, setLookups] = useState<LinehaulLookups | null>(null);
  // Shared across tabs - avoids 3 duplicate assignable-target fetches on
  // first Route Roster / Linehaul / Linehaul Roster mount.
  const { targets } = useSharedTargets();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<TenantLinehaulRun | 'new' | null>(null);
  const [drillRun, setDrillRun] = useState<TenantLinehaulRun | null>(null);
  const [schedRun, setSchedRun] = useState<TenantLinehaulRun | null>(null);
  // Match Routes tab: hide `Inactive` runs (no active schedule binding) by
  // default; operator can flip on to see everything.
  const [showInactive, setShowInactive] = useState(false);
  const [query, setQuery] = useState('');
  const shown = useMemo(
    () => (showInactive ? runs : runs.filter((r) => r.active)),
    [runs, showInactive],
  );
  const visible = useMemo(() => {
    const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (words.length === 0) return shown;
    return shown.filter((r) => {
      const text = [r.runName, r.fromDepotName, r.toDepotName, r.defaultTargetName].filter(Boolean).join(' ').toLowerCase();
      return words.every((w) => text.includes(w));
    });
  }, [shown, query],
  );

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [r, l] = await Promise.all([
        linehaulService.list(),
        linehaulService.lookups(),
      ]);
      setRuns(r);
      setLookups(l);
    } catch (e: unknown) {
      setError(extractLinehaulError(e, 'Couldn’t load linehaul runs'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { refresh(); }, [refresh]);

  // Optimistic in-place update: patch the row (or prepend for new / copy)
  // rather than re-fetching the whole list. Cuts perceived latency after a
  // mutation from ~1s (list + enrichment round trips) to instant.
  const applyUpdated = (updated: TenantLinehaulRun) => {
    setRuns((prev) => {
      const idx = prev.findIndex((r) => r.id === updated.id);
      if (idx === -1) return [updated, ...prev];   // new run
      const next = prev.slice();
      next[idx] = updated;
      return next;
    });
  };

  const handleCopy = async (run: TenantLinehaulRun) => {
    try {
      const copy = await linehaulService.copy(run.id);
      applyUpdated(copy);
      setEditing(copy);
    } catch (e: unknown) {
      setError(extractLinehaulError(e, 'Copy failed'));
    }
  };

  // Row-level delete. Confirms first so a mis-click on the kebab doesn't
  // wipe a run; the server-side guard blocks the delete if the run is
  // bound to an active schedule and surfaces the message as a red banner.
  const handleDelete = async (run: TenantLinehaulRun) => {
    if (!confirm(`Delete linehaul run "${run.runName}"? This cannot be undone.`)) return;
    try {
      await linehaulService.remove(run.id);
      setRuns((prev) => prev.filter((r) => r.id !== run.id));
    } catch (e: unknown) {
      setError(extractLinehaulError(e, 'Delete failed'));
    }
  };

  return (
    <div>
      {error && (
        <Box mb="md" bdrs="sm" bd="1px solid var(--dd-outline-variant)" px="md" py="sm" fz="sm" className={styles.s2}>{error}</Box>
      )}

      <Group gap={0} justify="space-between" wrap="nowrap" mb={8}>
        <Text component="p" fz="xs" className={styles.s3}>
          <span role="status" aria-live="polite">
            {query.trim()
              ? `Showing ${visible.length} of ${shown.length} linehaul run${shown.length === 1 ? '' : 's'}`
              : `${visible.length} linehaul run${visible.length === 1 ? '' : 's'}`}
          </span>
        </Text>
        <Group gap={8} wrap="nowrap">
          <TextInput size="xs" type="search" value={query} aria-label="Search linehaul runs"
            placeholder="Search linehaul runs" w={220}
            onChange={(e) => setQuery(e.target.value)} />
          <label className={styles.s4}>
            <Checkbox size="xs" checked={showInactive} onChange={(e) => setShowInactive(e.target.checked)} />
            Show inactive
          </label>
          <Button variant="primary" size="sm"
            onClick={() => setEditing('new')}
          >
            + Add Linehaul Run
          </Button>
        </Group>
      </Group>

      <Box bdrs="var(--mantine-radius-card)" bd="1px solid var(--dd-outline-variant)" className={styles.s5}>
        {loading ? (
          <Table><Table.Tbody><TableSkeletonRows colSpan={10} rows={5} /></Table.Tbody></Table>
        ) : visible.length === 0 ? (
          query.trim() ? (
            <NoData compact title="No linehaul runs match" message={`Nothing matches "${query.trim()}".`}
              showAction actionText="Clear search" onAction={() => setQuery('')} />
          ) : (
            <NoData compact title="No linehaul runs yet"
              message="Add a run to move freight between depots."
              showAction actionText="Add linehaul run" onAction={() => setEditing('new')} />
          )
        ) : (
          <Table className={styles.s6}>
            <Table.Thead className={styles.s7}>
              <Table.Tr className={styles.s8}>
                <Table.Th className={styles.s9}>Name</Table.Th>
                <Table.Th className={styles.s9}>Type</Table.Th>
                <Table.Th className={styles.s9}>Origin {'→'} Destination</Table.Th>
                <Table.Th className={styles.s9}>Start</Table.Th>
                <Table.Th className={styles.s9}>Despatch</Table.Th>
                <Table.Th className={styles.s9}>Default</Table.Th>
                <Table.Th className={styles.s9}>Used by Schedules</Table.Th>
                <Table.Th className={styles.s9}>Mapped Stops</Table.Th>
                <Table.Th className={styles.s9}>Status</Table.Th>
                <Table.Th className={styles.s10}>Actions</Table.Th>
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {visible.map((r) => (
                <Table.Tr
                  key={r.id}
                  onClick={() => setEditing(r)}
                  onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setEditing(r); } }}
                  role="button"
                  tabIndex={0}
                  className={styles.s11}
                >
                  <Table.Td className={styles.s12}>{r.runName}</Table.Td>
                  <Table.Td className={styles.s9}>
                    <Group gap={4} wrap="nowrap">
                      <RouteTypeChip kind="middle" />
                      {r.mode === LinehaulMode.Flight && (
                        <Text component="span" display="inline-flex" fw={500} px={6} py={2} className={styles.s13} title="Flight-mode run">
                          <span aria-hidden>{'✈'}</span>Flight
                        </Text>
                      )}
                    </Group>
                  </Table.Td>
                  <Table.Td className={styles.s14}>
                    {r.fromDepotName || '-'} <Text component="span" className={styles.s3}>{'→'}</Text> {r.toDepotName || '-'}
                  </Table.Td>
                  <Table.Td className={styles.s15}>{r.startTime || '-'}</Table.Td>
                  <Table.Td className={styles.s15}>{r.despatchTime || '-'}</Table.Td>
                  <Table.Td className={styles.s9}>
                    {r.defaultTargetName ? (
                      <div>
                        <Group gap={4} wrap="nowrap" className={styles.s16}>
                          {r.defaultTargetName}
                          {r.defaultTargetType && <TargetTypeChip type={r.defaultTargetType} />}
                        </Group>
                        {r.defaultTargetHint && <Box className={styles.s17}>{r.defaultTargetHint}</Box>}
                      </div>
                    ) : <Text component="span" className={styles.s3}>- Unbound -</Text>}
                  </Table.Td>
                  <Table.Td className={styles.s9}>
                    <Button type="submit" variant="ghost" size="sm"
                      onClick={(e) => { e.stopPropagation(); setSchedRun(r); }}
                      disabled={r.usedBySchedulesCount === 0}
                      title={r.usedBySchedulesCount === 0 ? 'Not bound to any schedule' : 'View schedules using this run'}
                    >
                      <Text component="span" fw={600} className={styles.s16}>{r.usedBySchedulesCount}</Text>
                      <Text component="span" ml={4} className={styles.s18}>schedule{r.usedBySchedulesCount === 1 ? '' : 's'}</Text>
                    </Button>
                  </Table.Td>
                  <Table.Td className={styles.s9}>
                    <Button type="submit" variant="ghost" size="sm" onClick={(e) => { e.stopPropagation(); setDrillRun(r); }} title="View mapped stops">
                      <Text component="span" fw={600} className={styles.s16}>{r.mappedStopsCount}</Text>
                      <Text component="span" ml={4} className={styles.s18}>stop{r.mappedStopsCount === 1 ? '' : 's'}</Text>
                    </Button>
                  </Table.Td>
                  <Table.Td className={styles.s9}>
                    {r.active
                      ? <Text component="span" display="inline-flex" px={6} py={2} fw={500} className={styles.s19}>Active</Text>
                      : <Text component="span" display="inline-flex" px={6} py={2} fw={500} className={styles.s20}>Inactive</Text>}
                  </Table.Td>
                  <Table.Td className={styles.s10}>
                    <RowActionsMenu
                      actions={[
                        { label: 'Edit', onClick: () => setEditing(r) },
                        { label: 'Copy', onClick: () => handleCopy(r) },
                        { label: 'Delete', onClick: () => handleDelete(r), danger: true },
                      ]}
                    />
                  </Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        )}
      </Box>

      {editing && lookups && (
        <LinehaulEditModal
          run={editing === 'new' ? null : editing}
          lookups={lookups}
          targets={targets}
          onClose={() => setEditing(null)}
          onSaved={(saved) => {
            setEditing(null);
            if ('deletedId' in saved) {
              setRuns((prev) => prev.filter((r) => r.id !== saved.deletedId));
            } else {
              applyUpdated(saved);
            }
          }}
        />
      )}

      {drillRun && (
        <MappedStopsDrilldown
          run={{ id: drillRun.id, runName: drillRun.runName, fromDepotName: drillRun.fromDepotName, toDepotName: drillRun.toDepotName }}
          onClose={() => setDrillRun(null)}
        />
      )}

      {schedRun && (
        <LinehaulSchedulesDrilldown run={schedRun} onClose={() => setSchedRun(null)} />
      )}
    </div>
  );
}

// "Used by Schedules" drill-down (Fix 7). Reusable list rendered both in the
// cell-click side panel and inside the run's edit modal.
function LinehaulSchedulesList({ runId }: { runId: number }) {
  const user = useAuth();
  const [rows, setRows] = useState<LinehaulScheduleBinding[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const scheduleEditorUrl = user.despatchWebBaseUrl ? `${user.despatchWebBaseUrl}/#!/recurringJobs` : null;

  useEffect(() => {
    let alive = true;
    linehaulService.schedulesForRun(runId)
      .then((r) => { if (alive) setRows(r); })
      .catch((e: unknown) => { if (alive) setError(extractLinehaulError(e, 'Couldn’t load schedules')); });
    return () => { alive = false; };
  }, [runId]);

  if (error) return <Box bdrs="sm" bd="1px solid var(--dd-outline-variant)" px="sm" py={8} fz="sm" className={styles.s2}>{error}</Box>;
  if (rows === null) return <LoadingState>Loading...</LoadingState>;
  if (rows.length === 0) return <Box py={24} ta="center" fz="sm" className={styles.s3}>Not bound to any schedule.</Box>;

  return (
    <ul className={styles.s21}>
      {rows.map((s, i) => (
        <li key={`${s.scheduleId ?? 'x'}-${i}`} className={styles.s22}>
          <Box miw={0}>
            <Box fz="sm" className={styles.s23}>{s.name}</Box>
            {s.weekDay && <Box className={styles.s24}>{s.weekDay}</Box>}
          </Box>
          <Group gap={8} wrap="nowrap" className={styles.s25}>
            <span className={`${styles.pill} ${s.active ? styles.pillOn : styles.pillOff}`}>
              {s.active ? 'Active' : 'Inactive'}
            </span>
            {scheduleEditorUrl && (
              <Anchor href={scheduleEditorUrl} target="_blank" rel="noopener noreferrer"
                className={styles.s26} title="Open in DespatchWeb">
                Open {'↗'}
              </Anchor>
            )}
          </Group>
        </li>
      ))}
    </ul>
  );
}

function LinehaulSchedulesDrilldown({ run, onClose }: { run: TenantLinehaulRun; onClose: () => void }) {
  return (
    <Group gap={0} align="stretch" justify="flex-end" wrap="nowrap" pos="fixed" inset={0} className={styles.s27}>
      <Box pos="absolute" inset={0} className={styles.s28} onClick={onClose} />
      <Stack gap={0} pos="relative" w="100%" maw="28rem" h="100%" className={styles.s29}>
        <Group gap={0} align="flex-start" justify="space-between" wrap="nowrap" px={24} py="md" className={styles.s30}>
          <div>
            <h2 className={styles.s31}>Schedules using this run</h2>
            <Text component="p" mt={2} className={styles.s32}>{run.runName}</Text>
          </div>
          <ModalCloseButton onClose={onClose} />
        </Group>
        <Box flex={1} px={24} py="sm" className={styles.s33}>
          <LinehaulSchedulesList runId={run.id} />
        </Box>
      </Stack>
    </Group>
  );
}

// Edit / create modal.
function LinehaulEditModal({
  run,
  lookups,
  targets,
  onClose,
  onSaved,
}: {
  run: TenantLinehaulRun | null;
  lookups: LinehaulLookups;
  targets: AssignableTargets | null;
  onClose: () => void;
  onSaved: (saved: TenantLinehaulRun | { deletedId: number }) => void;
}) {
  const [runName, setRunName] = useState(run?.runName ?? '');
  const [fromDepotId, setFromDepotId] = useState<number>(run?.fromDepotId ?? 0);
  const [toDepotId, setToDepotId] = useState<number>(run?.toDepotId ?? 0);
  const [startTime, setStartTime] = useState(run?.startTime ?? '');
  const [despatchTime, setDespatchTime] = useState(run?.despatchTime ?? '');
  const [target, setTarget] = useState<AssignTargetValue | null>(
    run?.defaultTargetType && run?.defaultTargetId
      ? { type: run.defaultTargetType, id: run.defaultTargetId }
      : null,
  );
  const [mode, setMode] = useState<LinehaulModeValue>(run?.mode ?? LinehaulMode.Road);
  const [speedId, setSpeedId] = useState<number>(run?.speedId ?? 0);
  const [speeds, setSpeeds] = useState<ReportingSpeed[]>([]);
  const [masterBookingId, setMasterBookingId] = useState<number | null>(run?.masterBookingId ?? null);
  const [masterLabel, setMasterLabel] = useState<string | null>(run?.masterBookingLabel ?? null);
  const [bookingQuery, setBookingQuery] = useState('');
  const [bookingResults, setBookingResults] = useState<TenantLinehaulBookingLookup[]>([]);
  const [searchingBookings, setSearchingBookings] = useState(false);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    rateScheduleService.getSpeeds().then((s) => { if (alive) setSpeeds(s.data); }).catch(() => { /* non-fatal */ });
    return () => { alive = false; };
  }, []);

  useEffect(() => {
    const term = bookingQuery.trim();
    if (term.length < 2) { setBookingResults([]); setSearchingBookings(false); return; }
    let alive = true;
    setSearchingBookings(true);
    const t = setTimeout(() => {
      linehaulService.searchLinkableBookings(run?.id ?? 0, term)
        .then((r) => { if (alive) setBookingResults(r); })
        .catch(() => { if (alive) setBookingResults([]); })
        .finally(() => { if (alive) setSearchingBookings(false); });
    }, 250);
    return () => { alive = false; clearTimeout(t); };
  }, [bookingQuery, run?.id]);

  const isFlight = mode === LinehaulMode.Flight;
  const flightSpeeds = useMemo(
    () => speeds.filter((s) => (s.groupingName ?? '').toLowerCase().includes('flight')),
    [speeds],
  );

  useEffect(() => {
    if (!isFlight || flightSpeeds.length === 0) return;
    if (!flightSpeeds.some((s) => s.id === speedId)) {
      setSpeedId(flightSpeeds.length === 1 ? flightSpeeds[0].id : 0);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isFlight, speeds]);

  const groupedSpeeds = useMemo(() => {
    const src = isFlight ? flightSpeeds : speeds;
    const m = new Map<string, ReportingSpeed[]>();
    for (const s of src) {
      const key = s.groupingName ?? 'Other';
      (m.get(key) ?? m.set(key, []).get(key)!).push(s);
    }
    return [...m.entries()];
  }, [speeds, flightSpeeds, isFlight]);

  const selectedSpeedIsFlight = speedId > 0 && flightSpeeds.some((s) => s.id === speedId);
  const noFlightSpeeds = isFlight && speeds.length > 0 && flightSpeeds.length === 0;
  const flightSpeedMissing = isFlight && !selectedSpeedIsFlight;

  const sameDepot = fromDepotId > 0 && fromDepotId === toDepotId;
  const despatchBeforeStart = !!startTime && !!despatchTime && despatchTime < startTime;
  const inactiveDepot = hasInactiveDepot(lookups.depots, [fromDepotId, toDepotId]);
  const valid = runName.trim().length > 0 && fromDepotId > 0 && toDepotId > 0
    && !sameDepot && !despatchBeforeStart && !flightSpeedMissing && !inactiveDepot;

  const blockingReason =
    runName.trim().length === 0 ? 'Enter a run name.'
    : fromDepotId <= 0 || toDepotId <= 0 ? 'Choose both depots.'
    : sameDepot ? 'From and To depots must be different.'
    : inactiveDepot ? INACTIVE_DEPOT_MESSAGE
    : despatchBeforeStart ? 'Despatch time must be at or after the start time.'
    : noFlightSpeeds ? 'No Flight service level exists for this tenant - switch to Road or add one.'
    : flightSpeedMissing ? 'Choose a Flight service level.'
    : null;

  const save = async () => {
    if (!valid) return;
    setSaving(true);
    setErr(null);
    try {
      const payload: TenantLinehaulRunUpsert = {
        runName: runName.trim(),
        fromDepotId,
        toDepotId,
        startTime: startTime || null,
        despatchTime: despatchTime || null,
        defaultTargetType: target?.type ?? null,
        defaultTargetId: target?.id ?? null,
        speedId: speedId > 0 ? speedId : null,
        mode,
        masterBookingId,
      };
      const saved = run
        ? await linehaulService.update(run.id, payload)
        : await linehaulService.create(payload);
      onSaved(saved);
    } catch (e: unknown) {
      setErr(extractLinehaulError(e, 'Save failed'));
    } finally {
      setSaving(false);
    }
  };

  const remove = async () => {
    if (!run) return;
    if (run.usedBySchedulesCount > 0) {
      setErr(`Remove this run from ${run.usedBySchedulesCount} schedule(s) before deleting.`);
      return;
    }
    if (!confirm(`Delete linehaul run "${run.runName}"? This cannot be undone.`)) return;
    setSaving(true);
    setErr(null);
    try {
      await linehaulService.remove(run.id);
      onSaved({ deletedId: run.id });
    } catch (e: unknown) {
      setErr(extractLinehaulError(e, 'Delete failed'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open
      onClose={onClose}
      title={run ? 'Edit Linehaul Run' : 'New Linehaul Run'}
      size="2xl"
      footer={
        <Group gap={8} justify="space-between" wrap="nowrap" w="100%">
          <div>
            {run && (
              <UnstyledButton onClick={remove} disabled={saving || run.usedBySchedulesCount > 0}
                title={run.usedBySchedulesCount > 0 ? 'Remove this run from its schedule(s) before deleting' : undefined}
                px="lg" py={8} fw={500} className={styles.s34}>
                Delete
              </UnstyledButton>
            )}
          </div>
          <Group gap={8} wrap="nowrap">
            {!valid && blockingReason && (
              <Text component="span" ta="right" className={styles.s35}>{blockingReason}</Text>
            )}
            <Button variant="neutral" size="md" onClick={onClose}>Cancel</Button>
            <Button variant="primary" size="md" onClick={save} disabled={!valid || saving}>
              {saving ? 'Saving...' : run ? 'Save Changes' : 'Create Run'}
            </Button>
          </Group>
        </Group>
      }
    >
        <Box className={styles.s36}>
          {err && <Box bdrs="sm" bd="1px solid var(--dd-outline-variant)" px="sm" py={8} fz="sm" className={styles.s2}>{err}</Box>}

          <div>
            <label className={styles.s37}>Run name *</label>
            <TextInput w="100%" value={runName} onChange={(e) => setRunName(e.target.value)} placeholder="e.g. Auckland to Hamilton AM" maxLength={50} />
          </div>

          <SimpleGrid cols={2} spacing="md">
            <div>
              <label className={styles.s37}>From depot *</label>
              <NativeSelect w="100%" value={fromDepotId} onChange={(e) => setFromDepotId(Number(e.target.value))}>
                <option value={0}>- Select -</option>
                {depotOptions(lookups.depots, fromDepotId).map((d) => <option key={d.id} value={d.id}>{d.label}</option>)}
              </NativeSelect>
            </div>
            <div>
              <label className={styles.s37}>To depot *</label>
              <NativeSelect w="100%" value={toDepotId} onChange={(e) => setToDepotId(Number(e.target.value))}>
                <option value={0}>- Select -</option>
                {depotOptions(lookups.depots, toDepotId).map((d) => <option key={d.id} value={d.id}>{d.label}</option>)}
              </NativeSelect>
            </div>
          </SimpleGrid>
          {sameDepot && <Text component="p" className={styles.s38}>From and To depots must be different.</Text>}

          <SimpleGrid cols={2} spacing="md">
            <div>
              <label className={styles.s37}>Start time</label>
              <TimeField value={startTime} onChange={setStartTime} ariaLabel="Start time" />
            </div>
            <div>
              <label className={styles.s37}>Despatch time</label>
              <TimeField value={despatchTime} onChange={setDespatchTime} ariaLabel="Despatch time" />
            </div>
          </SimpleGrid>
          {despatchBeforeStart && <Text component="p" className={styles.s38}>Despatch time must be at or after the start time.</Text>}

          <div>
            <label className={styles.s37}>Mode</label>
            <SegmentedControl
              size="xs"
              aria-label="Linehaul mode"
              value={String(mode)}
              onChange={(v) => setMode(Number(v) as typeof mode)}
              data={[
                { value: String(LinehaulMode.Road), label: '🚚 Road' },
                { value: String(LinehaulMode.Flight), label: '✈ Flight' },
              ]}
            />
            <Text component="p" mt={4} className={styles.s24}>
              {isFlight
                ? "Flight - this run's master linehaul job books through the existing domestic/nationwide flight flow. Choose a Flight service level below; no other flight details are entered here."
                : 'Road - books as a normal linehaul run.'}
            </Text>
          </div>

          <div>
            <label className={styles.s37}>Default assigned to</label>
            <AssignTargetPicker targets={targets} value={target} onChange={setTarget} />
            <Text component="p" mt={4} className={styles.s24}>The run's default Courier, Agent, or Network Partner. Day-by-day overrides live on the Linehaul Roster.</Text>
          </div>

          <div>
            <label className={styles.s37}>
              {isFlight ? 'Flight service level' : 'Speed (service level)'}
              {isFlight && <Text component="span" className={styles.s40}> *</Text>}
            </label>
            <NativeSelect value={speedId} onChange={(e) => setSpeedId(Number(e.target.value))}
              disabled={noFlightSpeeds} error={flightSpeedMissing ? true : undefined}>
              <option value={0} disabled={isFlight}>
                {isFlight ? '- Select a Flight speed -' : '- Use schedule default -'}
              </option>
              {groupedSpeeds.map(([groupName, items]) => (
                <optgroup key={groupName} label={groupName}>
                  {items.map((s) => <option key={s.id} value={s.id}>{s.shortName} - {s.name}</option>)}
                </optgroup>
              ))}
            </NativeSelect>
            {noFlightSpeeds ? (
              <Text component="p" mt={4} className={styles.s41}>No Flight service levels are configured for this tenant, so this run can't be saved as Flight. Switch to Road or add a Flight-grouped speed.</Text>
            ) : isFlight ? (
              <Text component="p" mt={4} className={styles.s24}>A Flight run must ride a Flight service level - this is what routes its master job through the domestic/nationwide flight flow. Only Flight-grouped speeds are shown.</Text>
            ) : (
              <Text component="p" mt={4} className={styles.s24}>Default service class for legs riding this run - individual schedules can override it per leg. Leave on default to inherit from the schedule.</Text>
            )}
          </div>

          <div>
            <label className={styles.s37}>Master job</label>
            {masterBookingId ? (
              <Group gap={8} justify="space-between" wrap="nowrap" bd="1px solid var(--dd-outline-variant)" bdrs="sm" px="sm" py={8} fz="sm" >
                <Text component="span" truncate fw={500} className={styles.s16}>{masterLabel ?? `Booking #${masterBookingId}`}</Text>
                <Button className={styles.s25} variant="ghost" size="sm" type="button" onClick={() => { setMasterBookingId(null); setMasterLabel(null); }}>Clear</Button>
              </Group>
            ) : (
              <>
                <TextInput w="100%" value={bookingQuery} onChange={(e) => setBookingQuery(e.target.value)}
                  placeholder="Search by job number, name, client, or address..." />
                {bookingQuery.trim().length >= 2 && (
                  <Box mt={4} bd="1px solid var(--dd-outline-variant)" bdrs="sm" mah={192} className={styles.s42}>
                    {searchingBookings && <LoadingState>Searching...</LoadingState>}
                    {!searchingBookings && bookingResults.length === 0 && <Box px="sm" py={8} className={styles.s32}>No matching bookings.</Box>}
                    {!searchingBookings && bookingResults.map((b) => {
                      const linkedElsewhere = b.linkedRunId != null && !b.linkedToThisRun;
                      return (
                        <UnstyledButton key={b.bookingId} type="button"
                          onClick={() => {
                            if (linkedElsewhere && !confirm(`Booking ${b.jobNumber} is already the master of another run. Move it to this run?`)) return;
                            setMasterBookingId(b.bookingId);
                            setMasterLabel(b.jobName ? `${b.jobNumber} - ${b.jobName}` : b.clientName ? `${b.jobNumber} - ${b.clientName}` : b.jobNumber);
                            setBookingQuery('');
                            setBookingResults([]);
                          }}
                          w="100%" ta="left" px="sm" py={8} fz="sm" display="flex" className={styles.s43}>
                          <Text component="span" truncate>
                            <Text component="span" fw={500} className={styles.s16}>{b.jobNumber}</Text>
                            {(b.jobName || b.clientName) && <Text component="span" className={styles.s3}> - {b.jobName ?? b.clientName}</Text>}
                          </Text>
                          {linkedElsewhere && <Text component="span" px={8} py={2} className={styles.s44}>linked elsewhere</Text>}
                        </UnstyledButton>
                      );
                    })}
                  </Box>
                )}
              </>
            )}
            <Text component="p" mt={4} className={styles.s24}>The booking that represents this run's master job. Search by job number (most reliable), name, client, or address.</Text>
          </div>

          {run && (
            <div>
              <label className={styles.s37}>Used by schedules</label>
              <Box bd="1px solid var(--dd-outline-variant)" bdrs="sm" px="sm" >
                <LinehaulSchedulesList runId={run.id} />
              </Box>
              <Text component="p" mt={4} className={styles.s24}>Bindings are managed in the Schedule editor (DespatchWeb).</Text>
            </div>
          )}
        </Box>
    </Modal>
  );
}
