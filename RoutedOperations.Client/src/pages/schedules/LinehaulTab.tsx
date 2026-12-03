import { Fragment, useCallback, useEffect, useMemo, useState } from 'react';
import { LoadingState } from '../../components/common/LoadingState';
import { useToast } from '../../context/ToastContext';
import {
  linehaulRateService,
  type LinehaulBootstrap,
  type LinehaulRunRate,
  type LinehaulScheduleRate,
  type LinehaulSpeedCell,
} from '../../services/linehaulRateService';
import { ClientPicker } from '../../components/common/ClientPicker';
import { NativeSelect, TextInput, UnstyledButton, Group, Text, Box, Table } from '@mantine/core';
import styles from './LinehaulTab.module.css';

const money = (v: number | null | undefined) =>
  v == null ? '' : v.toFixed(2);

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
  const [clientName, setClientName] = useState<string | null>(null);
  const [fromDepotId, setFromDepotId] = useState<number | null>(null);
  const [toDepotId, setToDepotId] = useState<number | null>(null);
  const [clientId, setClientId] = useState<number | null>(null);
  const [runs, setRuns] = useState<LinehaulRunRate[]>([]);
  const [loading, setLoading] = useState(false);
  const [q, setQ] = useState('');

  const [expanded, setExpanded] = useState<number | null>(null);
  const [scheduleRates, setScheduleRates] = useState<LinehaulScheduleRate[]>([]);
  // A cleared schedule price is kept as an inactive row (it bills nothing),
  // so it is neither listed nor counted (review round 2, F4).
  const activeScheduleRates = scheduleRates.filter((s) => s.active);
  const [scheduleLoading, setScheduleLoading] = useState(false);

  const [addingSpeedFor, setAddingSpeedFor] = useState<number | null>(null);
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

  // Collapse on filter change: the open run may not be in the new list.
  useEffect(() => { setExpanded(null); setScheduleRates([]); }, [fromDepotId, toDepotId, clientId]);

  const filtered = useMemo(() => {
    const needle = q.trim().toLowerCase();
    if (!needle) return runs;
    return runs.filter((r) =>
      r.runName.toLowerCase().includes(needle)
      || r.fromDepotName.toLowerCase().includes(needle)
      || r.toDepotName.toLowerCase().includes(needle));
  }, [runs, q]);

  /** Speed columns are the union across the visible runs, so a price added to
   *  one run gives every run that column rather than a ragged table. */
  const speedColumns = useMemo(() => {
    const seen = new Map<number, string>();
    for (const r of filtered) {
      for (const c of r.speedCells) {
        if (c.speedId != null && !seen.has(c.speedId)) seen.set(c.speedId, c.speedName);
      }
    }
    return [...seen.entries()].map(([speedId, name]) => ({ speedId, name }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [filtered]);

  const clientLabel = clientName ?? 'Default';

  const toggleRun = async (runId: number) => {
    if (expanded === runId) { setExpanded(null); setScheduleRates([]); return; }
    setExpanded(runId);
    setScheduleLoading(true);
    try {
      const res = await linehaulRateService.scheduleRates(runId, clientId);
      setScheduleRates(res.response ?? []);
    } catch (e) { toast.show((e as Error).message, 'error'); setScheduleRates([]); }
    finally { setScheduleLoading(false); }
  };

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
      if (expanded != null && body.scheduleId != null) {
        const res = await linehaulRateService.scheduleRates(expanded, clientId);
        setScheduleRates(res.response ?? []);
      }
    } catch (e) { toast.show(`Saved, but the list did not refresh: ${(e as Error).message}`, 'error'); }
    finally { setBusyKey(null); }
    return true;
  };

  const addSpeed = async (runId: number, speedId: number) => {
    setBusyKey(`add-${runId}`);
    try {
      await linehaulRateService.addSpeedColumn(runId, speedId, clientId);
      setAddingSpeedFor(null);
      await load();
      toast.show('Speed column added, seeded from the any-speed price', 'success');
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
            onChange={(e) => setFromDepotId(e.target.value ? Number(e.target.value) : null)}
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
            onChange={(e) => setToDepotId(e.target.value ? Number(e.target.value) : null)}
          >
            <option value="">any</option>
            {(boot?.toDepots ?? []).map((d) => (
              <option key={d.depotId} value={d.depotId}>{d.name}</option>
            ))}
          </NativeSelect>
          <label className={styles.s1}>Client</label>
          <ClientPicker
            value={clientId}
            defaultLabel="Default"
            testId="lh-client"
            onChange={(id, label) => { setClientId(id); setClientName(label); }}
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
        {' '}- prices shown for <Text component="span" fw={500}>{clientLabel}</Text>. A run also carries
        per-schedule prices; open a run to see and edit them.
      </Text>

      <Box bdrs="var(--mantine-radius-card)" bd="1px solid var(--dd-outline-variant)" className={styles.s3}>
        <Table className={styles.s4}>
          <Table.Thead className={styles.s5}>
            <Table.Tr className={styles.s6}>
              <Table.Th className={styles.s7}>Run</Table.Th>
              <Table.Th className={styles.s7}>From</Table.Th>
              <Table.Th className={styles.s7}>To</Table.Th>
              <Table.Th className={styles.s8}>Any speed</Table.Th>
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
                          <RunCell run={r} cell={cell} clientId={clientId}
                            busyKey={busyKey} onCommit={commit} />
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
                    <Table.Td className={styles.s18}
                      title={r.usedBySchedules.join(', ')}>
                      {r.usedBySchedules.length === 0 ? 'none' : r.usedBySchedules.join(', ')}
                      {r.scheduleRateCount > r.usedBySchedules.length && ' ...'}
                    </Table.Td>
                    <Table.Td className={styles.s16}>
                      {addingSpeedFor === r.runId ? (
                        <NativeSelect
                          autoFocus
                          defaultValue=""
                          data-testid={`lh-add-speed-${r.runId}`}
                          disabled={busyKey === `add-${r.runId}`}
                          onChange={(e) => e.target.value && void addSpeed(r.runId, Number(e.target.value))}
                          onBlur={() => setAddingSpeedFor(null)}
                        >
                          <option value="">Speed...</option>
                          {(boot?.speeds ?? []).map((s) => (
                            <option key={s.speedId} value={s.speedId}>{s.name}</option>
                          ))}
                        </NativeSelect>
                      ) : (
                        <UnstyledButton
                          type="button"
                          onClick={() => setAddingSpeedFor(r.runId)}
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
                          <LoadingState>Loading schedule prices...</LoadingState>
                        ) : activeScheduleRates.length === 0 ? (
                          <Text component="p" fs="italic" className={styles.s2}>
                            {RUN_PRICE_SENTENCE[runPriceKind(r)]}
                          </Text>
                        ) : (
                          <Table className={styles.s22} data-testid={`lh-schedules-${r.runId}`}>
                            <Table.Thead>
                              <Table.Tr className={styles.s6}>
                                <Table.Th className={styles.s23}>Schedule</Table.Th>
                                <Table.Th className={styles.s23}>Speed</Table.Th>
                                <Table.Th className={styles.s23}>Client</Table.Th>
                                <Table.Th className={styles.s24}>Price</Table.Th>
                              </Table.Tr>
                            </Table.Thead>
                            <Table.Tbody>
                              {activeScheduleRates.map((s) => (
                                <ScheduleRow
                                  key={s.rateId}
                                  row={s}
                                  runId={r.runId}
                                  clientId={clientId}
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
        A price resolves most specific first: the schedule's own price, then the run's price for that
        speed, then its any-speed price, and a client row beats the default at every level. Clearing a
        box removes that price and lets the next one up apply.
      </Text>
    </div>
  );
}

/**
 * One editable run-level price. Hoisted out of LinehaulTab deliberately: a
 * component declared inside the render is a new type on every parent render,
 * so React unmounts and remounts it and the box loses focus mid-keystroke.
 */
// Billing falls back to the leg's own Amount when no rate row matches, so
// the empty-state line must not point at a run price that is not there, and
// a price for some speeds only leaves every other speed on the leg (F4).
type RunPriceKind = 'any' | 'someSpeeds' | 'none';
function runPriceKind(run: LinehaulRunRate): RunPriceKind {
  const priced = (c: LinehaulSpeedCell) => c.amount != null || c.amountPercentage != null;
  if (priced(run.anySpeed)) return 'any';
  return run.speedCells.some(priced) ? 'someSpeeds' : 'none';
}
const RUN_PRICE_SENTENCE: Record<RunPriceKind, string> = {
  any: 'No schedule carries its own price on this run, so every schedule using it pays the run price above.',
  someSpeeds: 'No schedule carries its own price on this run, and the run is priced only for some speeds: a job at one of those speeds pays that run price, any other speed is billed the price on its own leg in the schedule editor.',
  none: 'No schedule carries its own price on this run and the run has no price yet, so each schedule is billed the price on its own leg in the schedule editor.',
};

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

function ScheduleRow({ row, runId, clientId, busyKey, onCommit }: {
  row: LinehaulScheduleRate;
  runId: number;
  clientId: number | null;
  busyKey: string | null;
  onCommit: (
    key: string,
    body: Parameters<typeof linehaulRateService.upsert>[0],
    text: string,
  ) => Promise<boolean>;
}) {
  const key = `sched-${row.rateId}`;
  const [draft, setDraft] = useState(money(row.amount));
  useEffect(() => { setDraft(money(row.amount)); }, [row.amount]);
  return (
    <Table.Tr className={styles.s25}>
      <Table.Td className={styles.s26}>{row.scheduleName}</Table.Td>
      <Table.Td className={styles.s27}>{row.speedName}</Table.Td>
      <Table.Td className={styles.s27}>
        {row.clientId == null
          ? <Text component="span" className={styles.s1}>Default</Text>
          : (row.clientCode ?? `#${row.clientId}`)}
      </Table.Td>
      <Table.Td className={styles.s28}>
        <TextInput w={80} styles={{ input: { textAlign: 'right', fontVariantNumeric: 'tabular-nums' } }}
          type="text"
          value={draft}
          disabled={busyKey === key}
          data-testid={`lh-schedule-cell-${row.rateId}`}
          aria-label={`Price for ${row.scheduleName}`}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={() => {
            if (draft === money(row.amount)) return;
            void onCommit(key, {
              linehaulRunId: runId,
              scheduleId: row.scheduleId,
              speedId: row.speedId,
              clientId: row.clientId ?? clientId,
            }, draft).then((saved) => { if (!saved) setDraft(money(row.amount)); });
          }}
          placeholder="-"
        />
      </Table.Td>
    </Table.Tr>
  );
}
