import { Fragment, useCallback, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router';
import { LoadingState } from '../../components/common/LoadingState';
import { useToast } from '../../context/ToastContext';
import {
  linehaulRateService,
  type LinehaulBootstrap,
  type LinehaulRunRate,
  type LinehaulRunSchedule,
  type LinehaulSpeedCell,
} from '../../services/linehaulRateService';
import { formatZonePercent } from '../../lib/linehaulLegRules';
import {
  addableSpeeds, clientLabelFor, customClientsText, inheritedFromText, sameNameIds, speedCellEditable,
  speedColumns as columnsFor, usedByText,
  type PendingSpeed, type PickedClient,
} from './linehaulTabRules';
import { ClientPicker } from '../../components/common/ClientPicker';
import { NativeSelect, TextInput, UnstyledButton, Group, Text, Box, Table } from '@mantine/core';
import styles from './LinehaulTab.module.css';

const money = (v: number | null | undefined) =>
  v == null ? '' : v.toFixed(2);

const idParam = (v: string | null): number | null => {
  const n = Number(v);
  return v && Number.isInteger(n) && n > 0 ? n : null;
};

/** What the operator typed, parsed. Empty clears the price. `error` set means
 *  nothing was sent and the message is the one to show. */
function parseAmount(text: string): { value: number | null; error: string | null } {
  const t = text.trim();
  if (!t) return { value: null, error: null };
  const n = Number(t.replace(/[$,\s]/g, ''));
  if (!Number.isFinite(n)) return { value: null, error: `"${text}" is not a number.` };
  if (n < 0) return { value: null, error: 'A linehaul price cannot be negative.' };
  return { value: n, error: null };
}

/**
 * Linehaul tab (spec 12.2). Rows are linehaul runs filtered by from and to
 * depot, with the run-level price per speed editable inline.
 *
 * One deliberate difference from the 15 Oct mock, which drew a flat grid of
 * runs by speeds with one price per cell. The shipped `BulkLinehaulRate`
 * carries `ScheduleId` as well, and every seeded row on Urgent uses it,
 * because the measurement found the schedule explains 1,985 of 2,005
 * contested triples. Run 1 alone holds 223 schedule prices from $0 to $41.20,
 * so a single run-by-speed cell would have to pick one of them and hide the
 * rest. The run-level prices stay in the grid the mock drew; the per-schedule
 * prices are listed under the run when it is expanded, and the row carries
 * their count and range so nobody has to expand it to know they exist.
 */
export function LinehaulTab() {
  const toast = useToast();
  const [boot, setBoot] = useState<LinehaulBootstrap | null>(null);
  const [pickedClient, setPickedClient] = useState<PickedClient | null>(null);
  const [fromDepotId, setFromDepotId] = useState<number | null>(null);
  const [toDepotId, setToDepotId] = useState<number | null>(null);
  // Spec A6. The open run and the client live in the URL (?run=&client=), so a
  // link from a locked leg price lands here with that run open, and a later
  // change to the URL is followed rather than ignored after the first render.
  const [searchParams, setSearchParams] = useSearchParams();
  const clientId = idParam(searchParams.get('client'));
  const expanded = idParam(searchParams.get('run'));
  const setParam = useCallback((name: 'run' | 'client', value: number | null) => {
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      if (value == null) next.delete(name); else next.set(name, String(value));
      return next;
    }, { replace: true });
  }, [setSearchParams]);
  const [runs, setRuns] = useState<LinehaulRunRate[]>([]);
  const [loading, setLoading] = useState(false);
  const [q, setQ] = useState('');

  const [schedules, setSchedules] = useState<LinehaulRunSchedule[]>([]);
  const [scheduleLoading, setScheduleLoading] = useState(false);

  const [addingSpeedFor, setAddingSpeedFor] = useState<number | null>(null);
  // Columns added with "+ Speed" that had nothing to seed from, so no row was
  // written. Kept locally so the column is there to type into (spec A3).
  const [pending, setPending] = useState<PendingSpeed[]>([]);
  const [busyKey, setBusyKey] = useState<string | null>(null);

  useEffect(() => {
    (async () => {
      try {
        const b = await linehaulRateService.bootstrap();
        setBoot(b.response);
      } catch (e) { toast.show((e as Error).message, 'error'); }
    })();
  }, [toast]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await linehaulRateService.runs({ fromDepotId, toDepotId, clientId });
      setRuns(res.response ?? []);
    } catch (e) { toast.show((e as Error).message, 'error'); }
    finally { setLoading(false); }
  }, [fromDepotId, toDepotId, clientId, toast]);

  useEffect(() => { void load(); }, [load]);

  const loadSchedules = useCallback(async (runId: number) => {
    const res = await linehaulRateService.runSchedules(runId, clientId);
    setSchedules(res.response ?? []);
  }, [clientId]);

  // The open run's schedules follow the run and the client in the URL.
  useEffect(() => {
    if (expanded == null) { setSchedules([]); return; }
    let cancelled = false;
    setScheduleLoading(true);
    linehaulRateService.runSchedules(expanded, clientId)
      .then((res) => { if (!cancelled) setSchedules(res.response ?? []); })
      .catch((e) => { if (!cancelled) { toast.show((e as Error).message, 'error'); setSchedules([]); } })
      .finally(() => { if (!cancelled) setScheduleLoading(false); });
    return () => { cancelled = true; };
  }, [expanded, clientId, toast]);

  // Pending columns belong to the client they were added for.
  useEffect(() => { setPending([]); }, [clientId]);

  // A depot filter change closes the open run: it may not be in the new list.
  const changeDepot = (set: (v: number | null) => void, v: number | null) => {
    set(v);
    setParam('run', null);
  };

  const filtered = useMemo(() => {
    const needle = q.trim().toLowerCase();
    if (!needle) return runs;
    return runs.filter((r) =>
      r.runName.toLowerCase().includes(needle)
      || r.fromDepotName.toLowerCase().includes(needle)
      || r.toDepotName.toLowerCase().includes(needle));
  }, [runs, q]);

  /** Speed columns are the union across the visible runs (see linehaulTabRules.speedColumns). */
  const speedColumns = useMemo(() => columnsFor(filtered, pending), [filtered, pending]);
  const sameName = useMemo(() => sameNameIds(schedules), [schedules]);

  const clientLabel = clientLabelFor(clientId, pickedClient);

  const toggleRun = (runId: number) => setParam('run', expanded === runId ? null : runId);

  const commit = async (
    key: string,
    body: Parameters<typeof linehaulRateService.upsert>[0],
    text: string,
  ): Promise<boolean> => {
    // Returns false when nothing was saved, so the cell can put the saved
    // figure back instead of showing a price that is not the one billed.
    const parsed = parseAmount(text);
    if (parsed.error) { toast.show(parsed.error, 'error'); return false; }
    setBusyKey(key);
    try {
      await linehaulRateService.upsert({ ...body, amount: parsed.value, amountPercentage: null });
    } catch (e) { toast.show((e as Error).message, 'error'); setBusyKey(null); return false; }
    // Saved. A failed refresh after this must not put the old figure back
    // in the box, since the new one is the price now (review round 2, F3).
    try {
      await load();
      // Any price on the run can change what an open schedule inherits.
      if (expanded != null) await loadSchedules(expanded);
    } catch (e) { toast.show(`Saved, but the list did not refresh: ${(e as Error).message}`, 'error'); }
    finally { setBusyKey(null); }
    return true;
  };

  // Spec A3. Reads what the server returns: a row id means a price was
  // written (seeded from the run-level figure charged today); none means there
  // was nothing to seed from and nothing was written, so it says that instead.
  const addSpeed = async (run: LinehaulRunRate, speedId: number) => {
    const name = run.runSpeeds.find((s) => s.speedId === speedId)?.name ?? `#${speedId}`;
    setBusyKey(`add-${run.runId}`);
    try {
      const res = await linehaulRateService.addSpeedColumn(run.runId, speedId, clientId);
      const cell = res.response;
      setAddingSpeedFor(null);
      setPending((p) => [...p, { runId: run.runId, speedId, name }]);
      if (cell?.rateId != null) {
        await load();
        const figure = cell.amount != null ? money(cell.amount)
          : cell.amountPercentage != null ? formatZonePercent(cell.amountPercentage) : 'no figure';
        toast.show(`${name} column added on ${run.runName} at ${figure}, the price jobs at this speed already paid.`, 'success');
      } else {
        toast.show(`${name} column added on ${run.runName} with no price. Nothing was saved: jobs at this speed pay what they paid before until you type a price.`, 'info');
      }
    } catch (e) { toast.show((e as Error).message, 'error'); }
    finally { setBusyKey(null); }
  };

  return (
    <div>
      <Group gap={8} justify="space-between" mb={8}>
        <Group gap={8} fz="xs">
          <label className={styles.s1}>From</label>
          <NativeSelect
            value={fromDepotId ?? ''}
            data-testid="lh-from-depot"
            onChange={(e) => changeDepot(setFromDepotId, e.target.value ? Number(e.target.value) : null)}
          >
            <option value="">any</option>
            {(boot?.fromDepots ?? []).map((d) => (
              <option key={d.depotId} value={d.depotId}>{d.name}</option>
            ))}
          </NativeSelect>
          <label className={styles.s1}>To</label>
          <NativeSelect
            value={toDepotId ?? ''}
            data-testid="lh-to-depot"
            onChange={(e) => changeDepot(setToDepotId, e.target.value ? Number(e.target.value) : null)}
          >
            <option value="">any</option>
            {(boot?.toDepots ?? []).map((d) => (
              <option key={d.depotId} value={d.depotId}>{d.name}</option>
            ))}
          </NativeSelect>
          <label className={styles.s1}>Client</label>
          <ClientPicker
            value={clientId}
            defaultLabel="All clients"
            testId="lh-client"
            onChange={(id, label) => { setPickedClient(id == null ? null : { id, name: label }); setParam('client', id); }}
          />
        </Group>
        <TextInput w={192}
          type="text"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Search runs..."
        />
      </Group>

      <Text component="p" mb={8} className={styles.s2}>
        {loading ? 'Loading...' : `${filtered.length} run${filtered.length === 1 ? '' : 's'}`}
        {' '}- prices shown for <Text component="span" fw={500} fz="inherit">{clientLabel}</Text>. Open a run to see
        {clientId == null ? ' its schedules' : ' the schedules this client could book on it'} and their prices.
      </Text>

      <Box bdrs="var(--mantine-radius-card)" bd="1px solid var(--dd-outline-variant)" className={styles.s3}>
        <Table className={styles.s4}>
          <Table.Thead className={styles.s5}>
            <Table.Tr className={styles.s6}>
              <Table.Th className={styles.s7}>Run</Table.Th>
              <Table.Th className={styles.s7}>From</Table.Th>
              <Table.Th className={styles.s7}>To</Table.Th>
              <Table.Th className={styles.s8}>Default price</Table.Th>
              {speedColumns.map((c) => (
                <Table.Th key={c.speedId} className={styles.s8}>{c.name}</Table.Th>
              ))}
              <Table.Th className={styles.s7}>Schedule prices</Table.Th>
              <Table.Th className={styles.s7}>Used by</Table.Th>
              <Table.Th className={styles.s9} />
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {!loading && filtered.length === 0 && (
              <Table.Tr><Table.Td colSpan={8 + speedColumns.length} className={styles.s10}>
                No linehaul runs match these filters.
              </Table.Td></Table.Tr>
            )}
            {filtered.map((r) => {
              const open = expanded === r.runId;
              const used = usedByText(r);
              return (
                <Fragment key={r.runId}>
                  <Table.Tr className={styles.s11}>
                    <Table.Td className={styles.s12}>
                      <UnstyledButton
                        type="button"
                        data-testid={`lh-run-toggle-${r.runId}`}
                        onClick={() => void toggleRun(r.runId)}
                        ta="left" fw={500} className={styles.s13}
                      >
                        <Text component="span" mr={4} className={styles.s1}>{open ? '-' : '+'}</Text>
                        {r.runName}
                      </UnstyledButton>
                      {(r.startTime || r.despatchTime) && (
                        <Text component="span" ml={8} className={styles.s14}>
                          {r.startTime ?? '--:--'} / {r.despatchTime ?? '--:--'}
                        </Text>
                      )}
                    </Table.Td>
                    <Table.Td className={styles.s15}>{r.fromDepotName}</Table.Td>
                    <Table.Td className={styles.s15}>{r.toDepotName}</Table.Td>
                    <Table.Td className={styles.s16}>
                      <RunCell run={r} cell={r.anySpeed} clientId={clientId}
                        busyKey={busyKey} onCommit={commit} />
                    </Table.Td>
                    {speedColumns.map((c) => {
                      const cell = r.speedCells.find((x) => x.speedId === c.speedId)
                        ?? { speedId: c.speedId, speedName: c.name, rateId: null, amount: null, amountPercentage: null };
                      return (
                        <Table.Td key={c.speedId} className={styles.s16}>
                          {speedCellEditable(r, c.speedId) ? (
                            <RunCell run={r} cell={cell} clientId={clientId}
                              busyKey={busyKey} onCommit={commit} />
                          ) : (
                            <Text component="span" className={styles.s1}
                              title={`No schedule on ${r.runName} books at ${c.name}.`}
                              data-testid={`lh-cell-${r.runId}-${c.speedId}-unused`}>-</Text>
                          )}
                        </Table.Td>
                      );
                    })}
                    <Table.Td className={styles.s17}>
                      {r.scheduleRateCount === 0 ? (
                        <Text component="span" className={styles.s1}>none</Text>
                      ) : (
                        <>
                          {r.scheduleRateCount}
                          {r.scheduleMinAmount != null && r.scheduleMaxAmount != null && (
                            <Text component="span" ml={4} className={styles.s1}>
                              ({money(r.scheduleMinAmount)} to {money(r.scheduleMaxAmount)})
                            </Text>
                          )}
                        </>
                      )}
                    </Table.Td>
                    <Table.Td className={styles.s18} title={used.title} data-testid={`lh-used-by-${r.runId}`}>
                      <div className={styles.usedBy}>
                        {used.names && <span className={styles.usedByNames} data-part="names">{used.names}</span>}
                        {used.counts && <span className={styles.usedByCounts} data-part="counts">{used.counts}</span>}
                      </div>
                    </Table.Td>
                    <Table.Td className={styles.s16}>
                      {addableSpeeds(r, speedColumns).length === 0 ? null : addingSpeedFor === r.runId ? (
                        <NativeSelect
                          autoFocus
                          defaultValue=""
                          data-testid={`lh-add-speed-${r.runId}`}
                          disabled={busyKey === `add-${r.runId}`}
                          onChange={(e) => e.target.value && void addSpeed(r, Number(e.target.value))}
                          onBlur={() => setAddingSpeedFor(null)}
                        >
                          <option value="">Speed...</option>
                          {addableSpeeds(r, speedColumns).map((s) => (
                            <option key={s.speedId} value={s.speedId}>{s.name}</option>
                          ))}
                        </NativeSelect>
                      ) : (
                        <UnstyledButton
                          type="button"
                          onClick={() => setAddingSpeedFor(r.runId)}
                          data-testid={`lh-add-speed-open-${r.runId}`}
                          className={styles.s19}
                        >
                          + Speed
                        </UnstyledButton>
                      )}
                    </Table.Td>
                  </Table.Tr>
                  {open && (
                    <Table.Tr className={styles.s20}>
                      <Table.Td colSpan={8 + speedColumns.length} className={styles.s21}>
                        {scheduleLoading ? (
                          <LoadingState>Loading schedules...</LoadingState>
                        ) : schedules.length === 0 ? (
                          <Text component="p" fs="italic" className={styles.s2}>
                            {clientId == null
                              ? 'No schedule uses this run.'
                              : 'This client could not book any schedule that uses this run.'}
                          </Text>
                        ) : (
                          <Table className={styles.s22} data-testid={`lh-schedules-${r.runId}`}>
                            <Table.Thead>
                              <Table.Tr className={styles.s6}>
                                <Table.Th className={styles.s23}>Schedule</Table.Th>
                                <Table.Th className={styles.s23}>Speed</Table.Th>
                                <Table.Th className={styles.s24}>Price for {clientLabel}</Table.Th>
                                <Table.Th className={styles.s23}>Charged without it</Table.Th>
                              </Table.Tr>
                            </Table.Thead>
                            <Table.Tbody>
                              {schedules.map((s) => (
                                <ScheduleRow
                                  key={s.scheduleId}
                                  row={s}
                                  runId={r.runId}
                                  clientId={clientId}
                                  sameNameAs={sameName.get(s.scheduleId) ?? []}
                                  busyKey={busyKey}
                                  onCommit={commit}
                                />
                              ))}
                            </Table.Tbody>
                          </Table>
                        )}
                      </Table.Td>
                    </Table.Tr>
                  )}
                </Fragment>
              );
            })}
          </Table.Tbody>
        </Table>
      </Box>

      <Text component="p" mt={8} fs="italic" className={styles.s2}>
        A job is charged the first price that exists of: the schedule's own price (a client's beats the
        all-client one), the client's price on the run, the run's price for the job's speed, the run's
        Default price, and only when none of these exists, the Amount on the schedule's own leg.
      </Text>
    </div>
  );
}

/**
 * One editable run-level price. Hoisted out of LinehaulTab deliberately: a
 * component declared inside the render is a new type on every parent render,
 * so React unmounts and remounts it and the box loses focus mid-keystroke.
 */
function RunCell({ run, cell, clientId, busyKey, onCommit }: {
  run: LinehaulRunRate;
  cell: LinehaulSpeedCell;
  clientId: number | null;
  busyKey: string | null;
  onCommit: (
    key: string,
    body: Parameters<typeof linehaulRateService.upsert>[0],
    text: string,
  ) => Promise<boolean>;
}) {
  const key = `${run.runId}-${cell.speedId ?? 'any'}`;
  const [draft, setDraft] = useState(money(cell.amount));
  useEffect(() => { setDraft(money(cell.amount)); }, [cell.amount]);
  return (
    <TextInput w={80} styles={{ input: { textAlign: 'right', fontVariantNumeric: 'tabular-nums' } }}
      type="text"
      value={draft}
      disabled={busyKey === key}
      data-testid={`lh-cell-${key}`}
      aria-label={`${cell.speedName} price for ${run.runName}`}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => {
        if (draft === money(cell.amount)) return;
        void onCommit(key, {
          linehaulRunId: run.runId, scheduleId: null,
          speedId: cell.speedId, clientId,
        }, draft).then((saved) => { if (!saved) setDraft(money(cell.amount)); });
      }}
      placeholder="-"
    />
  );
}

/**
 * One schedule in an opened run (spec A4, A5). The box is the viewed client's
 * own price on this schedule (all-client with no client picked); empty means
 * none, and the figure charged instead is shown beside it as inherited.
 */
function ScheduleRow({ row, runId, clientId, sameNameAs, busyKey, onCommit }: {
  row: LinehaulRunSchedule;
  runId: number;
  clientId: number | null;
  sameNameAs: number[];
  busyKey: string | null;
  onCommit: (
    key: string,
    body: Parameters<typeof linehaulRateService.upsert>[0],
    text: string,
  ) => Promise<boolean>;
}) {
  const key = `sched-${row.scheduleId}`;
  const [draft, setDraft] = useState(money(row.ownAmount));
  useEffect(() => { setDraft(money(row.ownAmount)); }, [row.ownAmount]);
  const inheritedFigure = row.inheritedAmount != null ? money(row.inheritedAmount)
    : row.inheritedAmountPercentage != null ? formatZonePercent(row.inheritedAmountPercentage) : null;
  // Nisa 11 Dec: whose a custom is. A default (all-client) row names nobody.
  const owner = row.isDefault ? null : customClientsText((row.clients ?? []).map((c) => c.name));
  return (
    <Table.Tr className={styles.s25} data-testid={`lh-sched-row-${row.scheduleId}`}>
      <Table.Td className={styles.s26}>
        {row.scheduleName}
        {owner && (
          <Text component="span" ml={6} className={styles.tag} title={owner.title}
            data-testid={`lh-sched-custom-${row.scheduleId}`}>{owner.text}</Text>
        )}
        {row.isRetired && <Text component="span" ml={6} className={styles.tag}>retired</Text>}
        {!row.isRetired && !row.isActive && <Text component="span" ml={6} className={styles.tag}>off</Text>}
        <Text component="div" className={styles.ids} data-testid={`lh-sched-ids-${row.scheduleId}`}>
          Schedule ID {row.scheduleId}
          {row.bulkRunScheduleIds.length > 0 && ` (day rows ${row.bulkRunScheduleIds.join(', ')})`}
          {sameNameAs.length > 0 && (
            <Text component="span" ml={6} className={styles.dup} data-testid={`lh-sched-dup-${row.scheduleId}`}>
              same name as ID {sameNameAs.join(', ')}
            </Text>
          )}
        </Text>
      </Table.Td>
      <Table.Td className={styles.s27}>{row.speedName}</Table.Td>
      <Table.Td className={styles.s28}>
        <TextInput w={80} styles={{ input: { textAlign: 'right', fontVariantNumeric: 'tabular-nums' } }}
          type="text"
          value={draft}
          disabled={busyKey === key}
          data-testid={`lh-sched-cell-${row.scheduleId}`}
          aria-label={`Price for ${row.scheduleName} (ID ${row.scheduleId})`}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={() => {
            if (draft === money(row.ownAmount)) return;
            void onCommit(key, {
              linehaulRunId: runId,
              scheduleId: row.scheduleId,
              speedId: null,
              clientId,
            }, draft).then((saved) => { if (!saved) setDraft(money(row.ownAmount)); });
          }}
          placeholder="-"
        />
        {row.ownAmount == null && row.ownAmountPercentage != null && (
          <Text component="div" className={styles.ids}>{formatZonePercent(row.ownAmountPercentage)}</Text>
        )}
      </Table.Td>
      <Table.Td className={styles.s27} data-testid={`lh-sched-inherited-${row.scheduleId}`}>
        {row.inheritedFrom === 'varies'
          ? 'varies by day'
          : inheritedFigure == null
            ? 'no price'
            : <>{inheritedFigure} <Text component="span" className={styles.ids}>inherited from {inheritedFromText(row.inheritedFrom, clientId != null)}</Text></>}
      </Table.Td>
    </Table.Tr>
  );
}
