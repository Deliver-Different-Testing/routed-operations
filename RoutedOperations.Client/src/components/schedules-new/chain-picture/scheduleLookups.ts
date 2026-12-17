import type {ScheduleLookups} from './chain/scheduleTypes';

interface EditorLookups {
  depots: Array<{ id: number; name: string }>;
  speeds: Array<{ id: number; name: string }>;
  postcodeGroups: Array<{ id: number; name: string }>;
  linehaulRuns: Array<{ id: number; runName: string; mode?: number }>;
}

/** tblbulkLinehaulRun.Mode: 1 road, 2 flight. */
const FLIGHT_MODE = 2;

const byId = <T extends { id: number }, V>(rows: T[], pick: (row: T) => V): Record<number, V> =>
  Object.fromEntries(rows.map((r) => [r.id, pick(r)]));

export function toScheduleLookups(
  lookups: EditorLookups,
  names: { scheduleName?: string; clientName?: string },
): ScheduleLookups {
  return {
    scheduleName: names.scheduleName?.trim() || 'This schedule',
    clientName: names.clientName?.trim() || 'Client',
    clientPlace: '',
    runsOn: '',
    depots: byId(lookups.depots, (d) => ({ name: d.name, place: '' })),
    speeds: byId(lookups.speeds, (s) => s.name),
    runs: byId(lookups.linehaulRuns, (r) => ({
      name: r.runName,
      mode: r.mode === FLIGHT_MODE ? ('flight' as const) : ('truck' as const),
    })),
    deliveryAreas: byId(lookups.postcodeGroups, (g) => g.name),
  };
}
