import { request, buildQuery } from './api';

/** A priced speed column on a run. `speedId` null is the Default price column. */
export interface LinehaulSpeedCell {
  speedId: number | null;
  speedName: string;
  rateId: number | null;
  amount: number | null;
  amountPercentage: number | null;
}

export interface LinehaulRunRate {
  runId: number;
  runName: string;
  fromDepotId: number;
  fromDepotName: string;
  toDepotId: number;
  toDepotName: string;
  startTime: string | null;
  despatchTime: string | null;
  /** Any-speed, any-schedule price for the client being viewed. */
  anySpeed: LinehaulSpeedCell;
  speedCells: LinehaulSpeedCell[];
  /** How many schedules carry their own price on this run. */
  scheduleRateCount: number;
  scheduleMinAmount: number | null;
  scheduleMaxAmount: number | null;
  /** Names of the clients linked to the custom schedules on the run (the
   *  schedules the opened run lists with no client picked), sorted, all of them. */
  usedByClients: string[];
  /** Default (all-client) schedules on the run. */
  usedByAllClientCount: number;
  /** Custom schedules on the run with no client linked. */
  usedByNoClientCount: number;
  /** Speeds this run's schedules book at (the speed a rate row is matched on). */
  runSpeeds: LinehaulSpeedOption[];
}

/** Where an inherited figure comes from, most specific first (LinehaulLegPricing.PickRunRate). */
export type LinehaulInheritedFrom = 'schedule' | 'clientRun' | 'runSpeed' | 'runDefault' | 'leg' | 'varies' | 'none';

/** One schedule in an opened run (GET /linehaul-rates/runs/{runId}/schedule-list). */
export interface LinehaulRunSchedule {
  scheduleId: number;
  scheduleName: string;
  bulkRunScheduleIds: number[];
  isDefault: boolean;
  isRetired: boolean;
  isActive: boolean;
  speedId: number | null;
  speedName: string;
  /** The viewed client's (or, with no client, the all-client) price on this schedule. */
  ownRateId: number | null;
  ownAmount: number | null;
  ownAmountPercentage: number | null;
  /** What is charged when there is no own price. */
  inheritedAmount: number | null;
  inheritedAmountPercentage: number | null;
  inheritedFrom: LinehaulInheritedFrom;
  /** Clients a custom schedule is linked to, sorted by name; empty for a default one. */
  clients: LinehaulClientRef[];
}

/** A client by id and display name (name, else code, else #id). */
export interface LinehaulClientRef {
  clientId: number;
  name: string;
}

export interface LinehaulScheduleRate {
  rateId: number;
  scheduleId: number;
  scheduleName: string;
  speedId: number | null;
  speedName: string;
  clientId: number | null;
  clientCode: string | null;
  amount: number | null;
  amountPercentage: number | null;
  active: boolean;
}

export interface LinehaulDepotOption { depotId: number; name: string }
export interface LinehaulSpeedOption { speedId: number; name: string }

export interface LinehaulBootstrap {
  fromDepots: LinehaulDepotOption[];
  toDepots: LinehaulDepotOption[];
  speeds: LinehaulSpeedOption[];
}

export interface LinehaulRateUpsertBody {
  linehaulRunId: number;
  scheduleId?: number | null;
  speedId?: number | null;
  clientId?: number | null;
  /** Both null clears the price. Both set is refused by the server. */
  amount?: number | null;
  amountPercentage?: number | null;
}

export const linehaulRateService = {
  bootstrap: () =>
    request<{ response: LinehaulBootstrap }>('/linehaul-rates/bootstrap'),

  runs: (p: { fromDepotId?: number | null; toDepotId?: number | null; clientId?: number | null }) =>
    request<{ response: LinehaulRunRate[] }>(`/linehaul-rates${buildQuery({
      fromDepotId: p.fromDepotId ?? undefined,
      toDepotId: p.toDepotId ?? undefined,
      clientId: p.clientId ?? undefined,
    })}`),

  scheduleRates: (runId: number, clientId?: number | null) =>
    request<{ response: LinehaulScheduleRate[] }>(
      `/linehaul-rates/runs/${runId}/schedules${buildQuery({ clientId: clientId ?? undefined })}`),

  runSchedules: (runId: number, clientId?: number | null) =>
    request<{ response: LinehaulRunSchedule[] }>(
      `/linehaul-rates/runs/${runId}/schedule-list${buildQuery({ clientId: clientId ?? undefined })}`),

  upsert: (body: LinehaulRateUpsertBody) =>
    request<{ response: LinehaulSpeedCell }>('/linehaul-rates', {
      method: 'PUT',
      body: JSON.stringify(body),
    }),

  addSpeedColumn: (runId: number, speedId: number, clientId?: number | null) =>
    request<{ response: LinehaulSpeedCell }>(
      `/linehaul-rates/runs/${runId}/speeds/${speedId}${buildQuery({ clientId: clientId ?? undefined })}`,
      { method: 'POST' }),
};
