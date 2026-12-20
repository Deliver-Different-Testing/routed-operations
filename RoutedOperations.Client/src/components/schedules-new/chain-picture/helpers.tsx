import {useCallback, useEffect, useLayoutEffect, useRef, useState} from 'react';
import type {ChainBadge, ChainModel, FieldMap} from './chain/chainModel';
import {markFields} from './chain/fieldMaps';
import {FieldMappings} from './FieldMappings';
import {BADGE_ORDER, MARK_GROUP, MARK_KINDS, MARK_LABEL} from './words';
import classes from './facts.module.css';
const sortBadges = (b: ChainBadge[]) =>
    [...b].sort((x, y) => BADGE_ORDER.indexOf(x.kind) - BADGE_ORDER.indexOf(y.kind));

/** Only marks that are a plain yes or no in the system. One per kind, however many rules sit behind it. */
export function marksOf(badges: ChainBadge[], subject: ChainModel['subject'], partner?: string): ChainBadge[] {
    const out: ChainBadge[] = [];
    MARK_KINDS.forEach(kind => {
        const members = sortBadges(badges).filter(b => (MARK_GROUP[b.kind] ?? b.kind) === kind);
        if (!members.length) return;
        const states = members.map(m => m.state);
        const state = states.includes('failed') ? 'failed' : states.includes('due') ? 'due' : states.every(s => s === 'done') ? 'done' : 'set-up';
        out.push({kind, state, label: MARK_LABEL[kind] ?? kind, detail: members.map(m => m.label), fields: markFields(kind, subject)});
    });
    if (partner) {
        out.push({kind: 'document', state: 'set-up', label: 'Partner carrier', detail: [partner], fields: []});
    }
    return out;
}


/** The hover card body: every value the card knows, blank ones said plainly, then the developer link. */
export function Facts({fields}: {fields?: FieldMap[]}) {
    if (!fields?.length) return null;
    return (
        <>
            {fields.map(f => (
                <div key={f.label} className={classes.dRow}>
                    <span>{f.label}</span>
                    {f.value ? <span>{f.value}</span> : <span className={classes.hcBlank}>{f.ifBlank ?? 'Not entered'}</span>}
                </div>
            ))}
            <FieldMappings fields={fields} />
        </>
    );
}

/** Keeps the selected scene in view and reports whether there is more to either side. */
export function useStripScroll(focusLegId: string | null) {
    const ref = useRef<HTMLDivElement>(null);
    const firstRun = useRef(true);
    const [edges, setEdges] = useState({left: false, right: false});

    const measure = useCallback(() => {
        const el = ref.current;
        if (!el) return;
        const left = el.scrollLeft > 2;
        const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 2;
        setEdges(e => (e.left === left && e.right === right ? e : {left, right}));
    }, []);

    useLayoutEffect(() => {
        measure();
        const el = ref.current;
        if (!el) return undefined;
        const ro = new ResizeObserver(measure);
        ro.observe(el);
        if (el.firstElementChild) ro.observe(el.firstElementChild);
        return () => ro.disconnect();
    }, [measure]);

    useEffect(() => {
        const el = ref.current;
        const behavior: ScrollBehavior = firstRun.current ? 'instant' : 'smooth';
        firstRun.current = false;
        if (!el || !focusLegId) return;
        const target = el.querySelector<HTMLElement>(`[data-leg-id="${CSS.escape(focusLegId)}"]`);
        if (!target) return;
        // Keep the scene plus its neighbouring stops in view.
        const pad = 110;
        const l = target.offsetLeft;
        const r = l + target.offsetWidth;
        if (l - pad < el.scrollLeft) el.scrollTo({left: Math.max(0, l - pad), behavior});
        else if (r + pad > el.scrollLeft + el.clientWidth) el.scrollTo({left: r + pad - el.clientWidth, behavior});
    }, [focusLegId]);

    const nudge = (dir: -1 | 1) => ref.current?.scrollBy({left: dir * 260, behavior: 'smooth'});
    return {ref, edges, measure, nudge};
}

