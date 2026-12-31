import type { LegScopeOverride, ScheduleOverride, ScheduleOverridePutBody, ScheduleScopeOverride } from '../services/schedulesV2Service';

/**
 * Rule 11 for the client override drawer: each field says whether the client
 * inherits the schedule's value or has its own. "Set" means the field will be
 * stored after Save (the PUT body carries it); "pending" flags that this
 * differs from what is stored now, so the operator knows Save changes it.
 * `edited` says which fields the operator touched; an untouched field reads
 * as stored. Display only: the PUT body is built elsewhere.
 */
export type OverrideField =
  | 'isActive' | 'displayName' | 'displayDescription' | 'weekDays'
  | 'cutoffDay' | 'cutoffTime' | 'occurrencesAhead'
  | 'collSpeedId' | 'collZoneGroupId' | 'collPickupTimeMode'
  | 'collPickupWindowStart' | 'collPickupWindowEnd'
  | 'delSpeedId' | 'delZoneGroupId';

export interface OverrideSource {
  set: boolean;
  pending: boolean;
  label: string;
}

type Getter = (s: ScheduleScopeOverride | null, c: LegScopeOverride | null, d: LegScopeOverride | null) => unknown;

const FIELDS: Record<OverrideField, Getter> = {
  isActive: (s) => s?.isActive,
  displayName: (s) => s?.displayName,
  displayDescription: (s) => s?.displayDescription,
  weekDays: (s) => s?.weekDays,
  cutoffDay: (s) => s?.cutoffDay,
  cutoffTime: (s) => s?.cutoffTime,
  occurrencesAhead: (s) => s?.occurrencesAhead,
  collSpeedId: (_, c) => c?.speedId,
  collZoneGroupId: (_, c) => c?.zoneGroupId,
  collPickupTimeMode: (_, c) => c?.pickupTimeMode,
  collPickupWindowStart: (_, c) => c?.pickupWindowStart,
  collPickupWindowEnd: (_, c) => c?.pickupWindowEnd,
  delSpeedId: (_, __, d) => d?.speedId,
  delZoneGroupId: (_, __, d) => d?.zoneGroupId,
};

// NaN (non-numeric Occurrences text) is not a value.
const has = (v: unknown) => v != null && !(typeof v === 'number' && Number.isNaN(v));

export function overrideSources(
  stored: ScheduleOverride | null,
  next: ScheduleOverridePutBody,
  edited: (f: OverrideField) => boolean = () => true,
): Record<OverrideField, OverrideSource> {
  const out = {} as Record<OverrideField, OverrideSource>;
  for (const key of Object.keys(FIELDS) as OverrideField[]) {
    const pick = FIELDS[key];
    const was = stored == null ? null : pick(stored.schedule, stored.collection, stored.delivery);
    const wasSet = has(was);
    const now = pick(next.schedule, next.collection, next.delivery);
    const touched = edited(key);
    const set = touched ? has(now) : wasSet;
    const pending = touched && (set !== wasSet || (set && JSON.stringify(now) !== JSON.stringify(was)));
    out[key] = {
      set,
      pending,
      label: `${set ? 'Set for this client' : 'Inherited'}${pending ? ' (not saved yet)' : ''}`,
    };
  }
  return out;
}

/** Which fields differ between two ov* snapshots (JSON of the drawer's
 *  ov-prefixed state, e.g. ovCutoffTime for cutoffTime). No baseline yet
 *  means everything counts as edited. */
export function editedFields(initialSnapshot: string, snapshot: string): (f: OverrideField) => boolean {
  if (initialSnapshot === '') return () => true;
  const a = JSON.parse(initialSnapshot) as Record<string, unknown>;
  const b = JSON.parse(snapshot) as Record<string, unknown>;
  return (f) => {
    const k = `ov${f[0].toUpperCase()}${f.slice(1)}`;
    return JSON.stringify(a[k]) !== JSON.stringify(b[k]);
  };
}
