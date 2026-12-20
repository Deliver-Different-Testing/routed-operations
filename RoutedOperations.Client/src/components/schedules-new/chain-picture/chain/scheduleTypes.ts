export type {
  CollectionLeg, DeliveryLeg, DepotLeg, LinehaulLeg, Leg, LegType,
} from '../../ChainBuilder';

/** Lookups the editor already loads (depots, speeds, linehaul runs), reduced to what the picture needs. */
export interface ScheduleLookups {
    scheduleName: string;
    clientName: string;
    clientPlace: string;
    runsOn: string;
    depots: Record<number, {name: string; place: string; isAirport?: boolean}>;
    speeds: Record<number, string>;
    runs: Record<number, {name: string; mode: 'truck' | 'flight' | 'agent'; carrier?: string; departs?: string}>;
    deliveryAreas: Record<number, string>;
}
