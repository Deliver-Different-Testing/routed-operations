import type {CSSProperties} from 'react';
import type {
    BadgeKind, BadgeState, ChainLeg, ChainModel, ChainStop, LegKind, StopKind, ToteLoad,
} from './chain/chainModel';
import {LEG_WORDS, STOP_WORDS} from './chain/chainModel';

/** Mantine palette name per kind. Colour helps, but every kind also has its own drawing. */
export const LEG_HUE: Record<LegKind, string> = {
    collection: 'teal',
    linehaul: 'indigo',
    flight: 'cyan',
    delivery: 'green',
    direct: 'blue',
    agent: 'grape',
};

export const STOP_HUE: Record<StopKind, string> = {
    pickup: 'orange',
    depot: 'yellow',
    airport: 'violet',
    delivery: 'pink',
};

/** Inline CSS variables that colour one scene in light and dark. */
export function hueVars(hue: string): CSSProperties {
    const c = (n: number) => `var(--mantine-color-${hue}-${n})`;
    return {
        '--k-strong': c(6),
        '--k-ink': `light-dark(${c(9)}, ${c(2)})`,
        '--k-soft': `light-dark(${c(2)}, color-mix(in srgb, ${c(7)} 60%, var(--mantine-color-body)))`,
        '--k-wash': `light-dark(${c(0)}, color-mix(in srgb, ${c(9)} 30%, var(--mantine-color-body)))`,
        '--k-line': `color-mix(in srgb, ${c(6)} 45%, transparent)`,
    } as CSSProperties;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The system counts items; it does not know they are boxes or cartons. */
export function itemNoun(_model: ChainModel): {one: string; many: string} {
    return {one: 'item', many: 'items'};
}

export function toteCaption(t: ToteLoad, model: ChainModel): string {
    const n = itemNoun(model);
    if (t.mismatches) return `${plural(t.mismatches, n.one, n.many)} missing`;
    if (t.action === 'packed') return `Packed into ${plural(t.totes, 'tote')}`;
    if (t.action === 'unpacked') return `Unpacked from ${plural(t.totes, 'tote')}`;
    return `Carries ${plural(t.totes, 'tote')}`;
}

export function toteSentence(t: ToteLoad, model: ChainModel): string {
    const n = itemNoun(model);
    const items = t.items ? `${plural(t.items, n.one, n.many)} ` : `${n.many.charAt(0).toUpperCase()}${n.many.slice(1)} `;
    const base = t.action === 'packed'
        ? `${items}packed into ${plural(t.totes, 'tote')} here`
        : t.action === 'unpacked'
            ? `${items}taken out of ${plural(t.totes, 'tote')} here`
            : `Carries ${plural(t.totes, 'tote')}${t.items ? ` holding ${plural(t.items, n.one, n.many)}` : ''}`;
    const sentence = base.charAt(0).toUpperCase() + base.slice(1);
    return t.mismatches ? `${sentence}. ${plural(t.mismatches, n.one, n.many)} do not match` : sentence;
}

const cityOf = (stopName: string) => stopName.replace(/\s+airport\b.*$/i, '').replace(/\s+depot\b.*$/i, '').trim();

export function legCaption(leg: ChainLeg, to: ChainStop | undefined): string {
    if (leg.kind === 'flight' && to) {
        const city = cityOf(to.name);
        return city && city !== to.name ? `Flies to ${city}` : `Flies to ${to.name}`;
    }
    if (leg.kind === 'direct') return 'One driver, door to door';
    return LEG_WORDS[leg.kind].verb;
}

export function stopCaption(stop: ChainStop, model: ChainModel): string {
    if (stop.tote) return toteCaption(stop.tote, model);
    return stop.place ? `${STOP_WORDS[stop.kind]}, ${stop.place}` : STOP_WORDS[stop.kind];
}

export const STATE_WORDS: Record<BadgeState, string> = {
    'set-up': 'Set up to happen',
    done: 'Done',
    due: 'Still to happen',
    failed: 'Went wrong',
};

export const STATUS_WORDS = {
    done: 'Done',
    active: 'Happening now',
    upcoming: 'Not started',
    problem: 'Has a problem',
} as const;

/**
 * The marks the Storyboard shows. Each is a plain yes or no the system already has a menu for.
 * Scan, photo and signature are steps inside a workflow, so they sit behind the workflow mark.
 */
export const MARK_KINDS: BadgeKind[] = ['exception', 'workflow', 'automation', 'notification', 'tote'];

/** Totes exist only once items are scanned, so a schedule (a template) shows none. */
export const SCHEDULE_HIDES: BadgeKind[] = ['tote', 'exception'];

/** Which mark a finer-grained sample badge sits behind. */
export const MARK_GROUP: Partial<Record<BadgeKind, BadgeKind>> = {
    scan: 'workflow', photo: 'workflow', signature: 'workflow', document: 'automation',
};

export const MARK_LABEL: Partial<Record<BadgeKind, string>> = {
    workflow: 'Custom workflow', automation: 'Automation', notification: 'Notification', tote: 'Totes', exception: 'Problem',
};

/** Small ordering so stickers always appear in the same order. */
export const BADGE_ORDER: BadgeKind[] = [
    'exception', 'workflow', 'scan', 'photo', 'signature', 'tote', 'document', 'automation', 'notification',
];

const DAY_NAMES = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];

/** Which weekdays (Mon = 0) a plain "runs on" sentence names. Unknown text = none marked. */
export function runDays(runsOn: string | undefined): boolean[] {
    const out = DAY_NAMES.map(() => false);
    if (!runsOn) return out;
    const text = runsOn.toLowerCase();
    if (/every ?day|daily/.test(text)) return out.map(() => true);
    if (/weekdays/.test(text)) return out.map((_, i) => i < 5);
    const range = text.match(/(\w+day)\s+(?:to|-|until|through)\s+(\w+day)/);
    if (range) {
        const a = DAY_NAMES.indexOf(range[1] ?? '');
        const z = DAY_NAMES.indexOf(range[2] ?? '');
        if (a >= 0 && z >= 0) for (let i = a; i !== (z + 1) % 7; i = (i + 1) % 7) out[i] = true;
    }
    DAY_NAMES.forEach((d, i) => { if (text.includes(d)) out[i] = true; });
    return out;
}
