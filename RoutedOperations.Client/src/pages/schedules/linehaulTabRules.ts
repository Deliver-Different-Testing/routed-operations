import type {
  LinehaulInheritedFrom,
  LinehaulRunRate,
  LinehaulRunSchedule,
  LinehaulSpeedOption,
} from '../../services/linehaulRateService';

/** A speed column added with "+ Speed" that has no saved price yet. */
export interface PendingSpeed { runId: number; speedId: number; name: string }

const usesSpeed = (run: LinehaulRunRate, speedId: number) =>
  (run.runSpeeds ?? []).some((s) => s.speedId === speedId);

/**
 * Spec A1. The named speed columns: a speed gets one only when a run in view
 * books at it AND carries a price of its own for it (or was just given one
 * with "+ Speed"). A rate row is matched on the job's speed, so a price for a
 * speed no schedule on the run books at is never charged and is not drawn.
 */
export function speedColumns(
  runs: ReadonlyArray<LinehaulRunRate>,
  pending: ReadonlyArray<PendingSpeed>,
): LinehaulSpeedOption[] {
  const seen = new Map<number, string>();
  for (const r of runs) {
    for (const c of r.speedCells) {
      if (c.speedId != null && c.rateId != null && usesSpeed(r, c.speedId) && !seen.has(c.speedId)) {
        seen.set(c.speedId, c.speedName);
      }
    }
  }
  const inView = new Set(runs.map((r) => r.runId));
  for (const p of pending) {
    if (inView.has(p.runId) && !seen.has(p.speedId)) seen.set(p.speedId, p.name);
  }
  return [...seen.entries()].map(([speedId, name]) => ({ speedId, name }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** A run's cell under a speed column is typeable only when the run books at that speed. */
export function speedCellEditable(run: LinehaulRunRate, speedId: number): boolean {
  return usesSpeed(run, speedId);
}

/**
 * Spec A3. "+ Speed" offers the speeds this run's schedules book at that do
 * not already have a column, never the whole speed list.
 */
export function addableSpeeds(
  run: LinehaulRunRate,
  columns: ReadonlyArray<LinehaulSpeedOption>,
): LinehaulSpeedOption[] {
  const shown = new Set(columns.map((c) => c.speedId));
  return (run.runSpeeds ?? []).filter((s) => !shown.has(s.speedId));
}

/** Spec A5. Schedule ids whose name (trimmed, any case) is shared with another listed schedule. */
export function sameNameIds(rows: ReadonlyArray<Pick<LinehaulRunSchedule, 'scheduleId' | 'scheduleName'>>): Map<number, number[]> {
  const byName = new Map<string, number[]>();
  for (const r of rows) {
    const k = r.scheduleName.trim().toLowerCase();
    byName.set(k, [...(byName.get(k) ?? []), r.scheduleId]);
  }
  const out = new Map<number, number[]>();
  for (const ids of byName.values()) {
    if (ids.length < 2) continue;
    for (const id of ids) out.set(id, ids.filter((x) => x !== id));
  }
  return out;
}

/** Spec A4. Where an inherited figure comes from, in words. */
export function inheritedFromText(from: LinehaulInheritedFrom, clientPicked: boolean): string {
  switch (from) {
    case 'schedule': return clientPicked ? "this schedule's all-client price" : "this schedule's price";
    case 'clientRun': return "this client's price on the run";
    case 'runSpeed': return "the run's price for this speed";
    case 'runDefault': return "the run's Default price";
    case 'leg': return "the leg's own Amount";
    case 'varies': return 'varies by day';
    default: return 'no price';
  }
}

/** A client picked in the ClientPicker, kept with the id it was picked for. */
export interface PickedClient { id: number; name: string | null }

/**
 * Review F3. Who the prices are shown for. The client lives in the URL and
 * the picked name in state, and the URL can move on without the picker (back,
 * forward, a pasted link), so the name is shown only for the client it was
 * picked for.
 */
export function clientLabelFor(clientId: number | null, picked: PickedClient | null): string {
  if (clientId == null) return 'all clients';
  return picked?.id === clientId && picked.name ? picked.name : `Client #${clientId}`;
}
