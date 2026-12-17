/**
 * Shared by the two status-coloured pictures: the icons, the colour rule and the warning-free model.
 * Colour comes from the job's status tone, the same rule the Job Details header pill uses.
 */
import {IconBuildingWarehouse, IconHome, IconMapPin, IconMapPins, IconPackages, IconPlane, IconPlaneFilled} from '@tabler/icons-react';
import type {ChainLeg, ChainModel, ChainStop} from './chain/chainModel';

/** plan = a schedule: a template has no status. */
export type Tone = 'done' | 'dispatched' | 'pending' | 'void' | 'plan';

export const TONE_WORD: Record<Tone, string> = {
    done: 'Completed', dispatched: 'On its way', pending: 'Not due yet', void: 'Void', plan: 'Planned',
};

export function toneOfLeg(leg: ChainLeg, isJob: boolean): Tone {
    return isJob ? leg.tone ?? 'pending' : 'plan';
}

/** No warnings in this picture: no missing-item counts, no problem marks, no totes on a template. */
export function calm(model: ChainModel): ChainModel {
    const isJob = model.subject === 'job';
    const tote = <T extends {tote?: ChainLeg['tote']}>(x: T) => (isJob && x.tote ? {...x.tote, mismatches: undefined} : undefined);
    const badges = (b: ChainLeg['badges']) => b.filter(x => x.kind !== 'exception' && x.state !== 'failed' && (isJob || x.kind !== 'tote'));
    return {
        ...model,
        stops: model.stops.map(s => ({...s, tote: tote(s), badges: badges(s.badges)})),
        legs: model.legs.map(l => ({...l, tote: tote(l), badges: badges(l.badges)})),
    };
}

/** A road seen from above: two edge lines and a dashed centre line. */
const BODY = 'var(--mantine-color-body)';

/** Line haul by road: a truck and trailer, side on. */
function TruckTrailer({size, filled}: {size: number; filled: boolean}) {
    const paint = filled ? {fill: 'currentColor', stroke: 'currentColor'} : {fill: 'none', stroke: 'currentColor'};
    return (
        <svg width={size * 1.6} height={size} viewBox="0 0 40 25" aria-hidden="true" strokeWidth={1.8} strokeLinejoin="round" strokeLinecap="round">
            <rect x={1.5} y={4} width={22} height={13} rx={1.5} {...paint} />
            <path d="M26.5 8h6l5 5v4h-11z" {...paint} />
            <path d="M23.5 15.5h3" stroke="currentColor" fill="none" />
            {[7, 16, 32].map(x => <circle key={x} cx={x} cy={19} r={2.7} fill={filled ? 'currentColor' : BODY} stroke={filled ? BODY : 'currentColor'} strokeWidth={1.6} />)}
        </svg>
    );
}

/** Collection = a box with an arrow up (out of the sender). Delivery = a box with an arrow down (in to the receiver). */
function ArrowBox({size, filled, up}: {size: number; filled: boolean; up: boolean}) {
    const ink = filled ? BODY : 'currentColor';
    return (
        <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" strokeLinejoin="round" strokeLinecap="round">
            <rect x={3} y={3} width={18} height={18} rx={3.5} fill={filled ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth={1.8} />
            <path d={up ? 'M12 17V7.5M7.8 11.5 12 7.3l4.2 4.2' : 'M12 7v9.5M7.8 12.5 12 16.7l4.2-4.2'} fill="none" stroke={ink} strokeWidth={2.2} />
        </svg>
    );
}

/** One icon per kind of job. filled = still to do, outline = completed. */
export function LegGlyph({leg, filled, size = 28}: {leg: ChainLeg; filled: boolean; size?: number}) {
    if (leg.kind === 'collection') return <ArrowBox size={size * 0.9} filled={filled} up />;
    if (leg.kind === 'flight') return filled ? <IconPlaneFilled size={size} /> : <IconPlane size={size} stroke={1.8} />;
    if (leg.kind === 'delivery' || leg.kind === 'direct') return <ArrowBox size={size * 0.9} filled={filled} up={false} />;
    return <TruckTrailer size={size * 0.8} filled={filled} />;
}

export function StopGlyph({stop, size = 14}: {stop: ChainStop; size?: number}) {
    const I = stop.many ? IconMapPins : stop.kind === 'pickup' ? IconMapPin : stop.kind === 'delivery' ? IconHome : IconBuildingWarehouse;
    return <I size={size} stroke={2} />;
}

/**
 * What a job carries, next to its label. Loose items = three stacked boxes with the count beside them.
 * In a tote = one box with the item count inside; a "+" after it when there is more than one tote.
 * A schedule has no counts (nothing is scanned yet), so it shows the bare tote box or nothing.
 */
export function Load({leg, isJob, fallbackItems}: {leg: ChainLeg; isJob: boolean; fallbackItems: number}) {
    const items = leg.tote?.items || leg.items || fallbackItems;
    if (leg.tote) {
        const n = isJob && items ? String(items) : '';
        const w = Math.max(24, 14 + n.length * 8);
        const many = leg.tote.totes > 1;
        return (
            <span className="jc-load" data-load="tote" aria-label={isJob ? `${plural(items, 'item')} in ${plural(leg.tote.totes, 'tote')}` : 'Carried in totes'}>
                <svg width={w} height={21} viewBox={`0 0 ${w} 21`} aria-hidden="true">
                    <path d={`M2 5.5h${w - 4}v12a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2z`} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />
                    <path d={`M1 3h${w - 2}v2.5H1z`} fill="currentColor" stroke="currentColor" strokeWidth="1" strokeLinejoin="round" />
                    {n && <text x={w / 2} y={16.3} textAnchor="middle" fontSize="11" fontWeight="700" fill="currentColor">{n}</text>}
                </svg>
                {many && <b>+</b>}
            </span>
        );
    }
    if (!isJob || !items) return null;
    return (
        <span className="jc-load" data-load="items" aria-label={plural(items, 'item')}>
            <IconPackages size={19} stroke={1.7} aria-hidden="true" /><b>{items}</b>
        </span>
    );
}

export const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;

export const totesOf = (m: ChainModel) => Math.max(0, ...m.legs.map(l => l.tote?.totes ?? 0), ...m.stops.map(s => s.tote?.totes ?? 0));
