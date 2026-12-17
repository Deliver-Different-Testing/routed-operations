/**
 * Builds the ChainModel from the data the two real pages already hold.
 * These two functions are the bridge back to production: keep them free of sample data.
 */
import type {
    ChainExtras, ChainLeg, ChainModel, ChainStop, LegKind, StopKind,
} from './chainModel';
import type {Leg, ScheduleLookups} from './scheduleTypes';
import {
    scheduleAreaCard, scheduleClientAddressCard, scheduleDepotCard, scheduleLinehaulCard, scheduleLocalLegCard,
} from './fieldMaps';

const NO_EXTRAS: ChainExtras = {itemsLabel: '', itemCount: 0, legs: {}, stops: {}};


function sentence(kind: LegKind, from: string, to: string, carrier?: string): string {
    switch (kind) {
        case 'collection': return `Van collects from ${from} and takes it to ${to}`;
        case 'linehaul': return `Truck from ${from} to ${to}`;
        case 'flight': return `${carrier ? `Flight ${carrier}` : 'Flight'} from ${from} to ${to}`;
        case 'delivery': return `Van delivers from ${from} to ${to}`;
        case 'agent': return `${carrier ?? 'Partner carrier'} carries it from ${from} to ${to}`;
        default: return `One driver takes it from ${from} to ${to}`;
    }
}

/**
 * Schedule editor: `legs` is ChainBuilder's own state. Depot legs become stops; collection,
 * linehaul and delivery legs become movements. Leg ids are the index in the editor's array, so a
 * click on the picture can open the matching leg card.
 */
export function chainFromSchedule(legs: Leg[], look: ScheduleLookups, extras: ChainExtras = NO_EXTRAS): ChainModel {
    const stops: ChainStop[] = [];
    const out: ChainLeg[] = [];
    const stopByDepot = new Map<number, string>();

    const addStop = (kind: StopKind, name: string, place: string, depotId?: number, card?: Partial<ChainStop>, fresh = false): string => {
        // The picture is drawn in leg order, so a depot is the same stop only when the freight is standing there now.
        if (!fresh && depotId !== undefined && stops.length && stopByDepot.get(depotId) === here) return here;
        const id = `s${stops.length}`;
        stops.push({id, kind, name, place, badges: extras.stops[id]?.badges ?? [], tote: extras.stops[id]?.tote, ...card});
        if (depotId !== undefined) stopByDepot.set(depotId, id);
        return id;
    };
    /** A depot is drawn as an airport only when a flight run touches it. Nothing on the depot says so. */
    const flightDepots = new Set<number>();
    legs.forEach(l => {
        if (l.type !== 'linehaul' || l.linehaulRunId === null || look.runs[l.linehaulRunId]?.mode !== 'flight') return;
        if (l.fromDepotId !== null) flightDepots.add(l.fromDepotId);
        if (l.toDepotId !== null) flightDepots.add(l.toDepotId);
    });
    const depotStop = (depotId: number | null, fresh = false): string => {
        const d = depotId !== null ? look.depots[depotId] : undefined;
        const air = depotId !== null && flightDepots.has(depotId);
        return addStop(air ? 'airport' : 'depot', d?.name ?? 'Depot not chosen', d?.place ?? '', depotId ?? undefined, scheduleDepotCard(d?.name, air), fresh);
    };
    const decorateLast = (extra: Partial<ChainLeg>) => {
        const last = out[out.length - 1];
        if (last) Object.assign(last, extra);
    };
    const nameOf = (stopId: string) => stops.find(s => s.id === stopId)!.name;
    let here = '';

    const firstCollection = legs.find(l => l.type === 'collection');
    const firstDepot = legs.find(l => l.type === 'depot');
    const originCard: Partial<ChainStop> = firstCollection && firstCollection.type === 'collection'
        ? {...scheduleAreaCard(firstCollection, look), many: true}
        : scheduleClientAddressCard(firstDepot?.type === 'depot' && firstDepot.directOrigin);
    here = addStop('pickup', look.clientName, look.clientPlace, undefined, originCard);
    let pendingCollection: {index: number; leg: Leg} | null = null;

    const flushCollection = (to: string): boolean => {
        const c = pendingCollection;
        if (!c || c.leg.type !== 'collection') return false;
        const cx = extras.legs[String(c.index)];
        out.push({
            id: `leg-${c.index}`, kind: 'collection', status: 'upcoming',
            label: sentence('collection', nameOf(here), nameOf(to)),
            fromStopId: here, toStopId: to, carrier: cx?.carrier,
            serviceName: c.leg.speedId !== null ? look.speeds[c.leg.speedId] : undefined,
            badges: cx?.badges ?? [], tote: cx?.tote,
            ...scheduleLocalLegCard(c.leg, look), vehicle: 'van',
        });
        pendingCollection = null;
        return true;
    };

    legs.forEach((leg, index) => {
        const x = extras.legs[String(index)];
        const push = (kind: LegKind, from: string, to: string, carrier?: string, serviceName?: string, depart?: string) => {
            out.push({
                id: `leg-${index}`, kind, status: 'upcoming',
                label: sentence(kind, nameOf(from), nameOf(to), carrier),
                fromStopId: from, toStopId: to, carrier: x?.carrier ?? carrier, serviceName, depart,
                badges: x?.badges ?? [], tote: x?.tote,
            });
        };
        if (leg.type === 'collection') {
            if (pendingCollection) {
                const depot = depotStop(null);
                flushCollection(depot);
                here = depot;
            }
            pendingCollection = {index, leg};
        } else if (leg.type === 'depot') {
            if (leg.clientAddress || leg.directOrigin) return;
            const to = depotStop(leg.depotId);
            if (to !== here) flushCollection(to);
            here = to;
        } else if (leg.type === 'linehaul') {
            const run = leg.linehaulRunId !== null ? look.runs[leg.linehaulRunId] : undefined;
            const from = leg.fromClientAddress ? here : depotStop(leg.fromDepotId);
            if (from !== here && flushCollection(from)) here = from;
            const to = depotStop(leg.toDepotId, true);
            const kind: LegKind = run?.mode === 'flight' ? 'flight' : run?.mode === 'agent' ? 'agent' : 'linehaul';
            push(kind, from, to, run?.carrier, leg.name ?? run?.name, run?.departs);
            decorateLast({...scheduleLinehaulCard(leg, look), vehicle: 'truck'});
            here = to;
        } else {
            if (pendingCollection) {
                const depot = depotStop(null);
                flushCollection(depot);
                here = depot;
            }
            const to = addStop('delivery', look.deliveryAreas[leg.postcodeGroupId ?? -1] ?? 'Receivers', '', undefined, {...scheduleAreaCard(leg, look), many: true});
            push('delivery', here, to, undefined, leg.speedId !== null ? look.speeds[leg.speedId] : undefined);
            decorateLast({...scheduleLocalLegCard(leg, look), vehicle: 'van'});
            here = to;
        }
    });

    if (pendingCollection) flushCollection(depotStop(null));

    return {
        subject: 'schedule', title: look.scheduleName, runsOn: look.runsOn,
        itemsLabel: extras.itemsLabel, itemCount: extras.itemCount,
        stops, legs: out,
    };
}
