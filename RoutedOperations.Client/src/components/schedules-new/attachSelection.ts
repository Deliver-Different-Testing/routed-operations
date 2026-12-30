import { request, buildQuery } from '../../services/api';
import type { LookupItem } from '../../services/scheduleService';

/** One row of GET /api/schedules/client-groups (BE1). The group's name and
 *  code are its head client's; clientIds are its active, visible members. */
export interface ClientGroup {
  groupId: number;
  name: string | null;
  code: string | null;
  clientIds: number[];
}

export const searchClientGroups = (q: string, limit = 50) =>
  request<{ response: ClientGroup[] }>(
    `/schedules/client-groups${buildQuery({ q: q || undefined, limit })}`);

/** Every active client the caller can see, uncapped (GET /api/schedules/active-clients,
 *  FE6). "All except" is built from this, so it is never a partial "all". */
export const listActiveClients = () =>
  request<{ response: LookupItem[] }>('/schedules/active-clients');

/** Rows the client search returns per request. A full page may have more
 *  matches behind it, so the list says so. */
export const CLIENT_SEARCH_ROWS = 50;

export interface GroupMerge {
  next: number[];
  added: number;
  alreadyAttached: number;
  alreadyPicked: number;
}

/** Adds a group's clients to the picks. A client already on the schedule is
 *  never picked again, and one already picked is not counted twice. */
export function mergeGroup(selected: number[], groupIds: number[], attached: ReadonlySet<number>): GroupMerge {
  const picked = new Set(selected);
  const next = [...selected];
  let added = 0;
  let alreadyAttached = 0;
  let alreadyPicked = 0;
  for (const id of new Set(groupIds)) {
    if (attached.has(id)) alreadyAttached++;
    else if (picked.has(id)) alreadyPicked++;
    else { next.push(id); picked.add(id); added++; }
  }
  return { next, added, alreadyAttached, alreadyPicked };
}

/** "All except": every client in the list that is not already on the
 *  schedule and not an exception. This is the id list the attach request
 *  sends, so the number shown is the number sent. */
export function allExceptIds(all: number[], attached: ReadonlySet<number>, exceptions: number[]): number[] {
  const skip = new Set(exceptions);
  return [...new Set(all)].filter((id) => !attached.has(id) && !skip.has(id));
}
