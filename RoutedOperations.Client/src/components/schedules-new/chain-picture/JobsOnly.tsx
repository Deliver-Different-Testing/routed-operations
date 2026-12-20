import {useMemo, useState, type ReactNode} from 'react';
import {HoverCard} from '@mantine/core';
import {IconChevronLeft, IconChevronRight} from '@tabler/icons-react';
import type {ChainModel, ChainPictureProps} from './chain/chainModel';
import {useStripScroll} from './helpers';
import {LegGlyph, Load, StopGlyph, TONE_WORD, calm, plural, toneOfLeg, totesOf, type Tone} from './kit';
import {LegHover, Mark, StopHover, marks} from './Hover';
import classes from './line.module.css';

/**
 * Only jobs are drawn. A job is a bare icon you click to open its tab. The places between jobs
 * (pickup, depots or hand-over points, delivery) are a dot on the line that unfolds on hover,
 * when a neighbouring job is picked, or with "Expand all".
 */
export function JobsOnly({model: given, selectedLegId, onSelectLeg}: ChainPictureProps) {
    const isJob = given.subject === 'job';
    const model = useMemo<ChainModel>(() => calm(given), [given]);
    const [all, setAll] = useState(false);
    const selected = model.legs.find(l => l.id === selectedLegId) ?? null;
    const moving = isJob ? model.legs.find(l => l.tone === 'dispatched') : undefined;
    const {ref, edges, measure, nudge} = useStripScroll(selected?.id ?? moving?.id ?? null);
    const first = model.stops[0];
    const last = model.stops[model.stops.length - 1];
    const totes = totesOf(model);

    const out: ReactNode[] = [];
    model.stops.forEach((stop, i) => {
        const before = model.legs.find(l => l.toStopId === stop.id);
        const after = i < model.stops.length - 1 ? model.legs.find(l => l.fromStopId === stop.id) : undefined;
        const tIn = before ? toneOfLeg(before, isJob) : undefined;
        const tOut = after ? toneOfLeg(after, isJob) : undefined;
        // The stretch of line takes the colour of the job it leads into; once that job before it is done, it is done.
        const lineTone: Tone = tOut ?? tIn ?? 'plan';
        const placeTone: Tone = tIn === 'done' ? 'done' : i === 0 && tOut && tOut !== 'pending' && tOut !== 'plan' && tOut !== 'void' ? 'done' : lineTone;
        const near = !!selected && (selected.fromStopId === stop.id || selected.toStopId === stop.id);
        out.push(
            <div key={stop.id} className={classes.gap} data-end={i === 0 ? 'first' : !after ? 'last' : undefined}
                data-open={all || near || undefined} data-dim={(!!selected && !near) || undefined}>
                <span className={`${classes.line} ${classes.seg}`} data-tone={lineTone}
                    data-move={tIn === 'dispatched' || tOut === 'dispatched' || undefined} />
                <HoverCard openDelay={200} closeDelay={250} position="bottom" withArrow shadow="md" width={300} withinPortal zIndex={400}>
                    <HoverCard.Target>
                        <div className={classes.place} tabIndex={0} role="group" aria-label={`${stop.face?.title}: ${stop.face?.line}`}>
                            <span className={classes.dot} data-tone={placeTone}><StopGlyph stop={stop} size={13} /></span>
                            <span className={classes.placeText}>{stop.face?.line}</span>
                        </div>
                    </HoverCard.Target>
                    <HoverCard.Dropdown><StopHover stop={stop} /></HoverCard.Dropdown>
                </HoverCard>
            </div>,
        );
        if (!after) return;
        const lt = tOut!;
        const on = selected?.id === after.id;
        out.push(
            <div key={after.id} className={classes.job} data-leg-id={after.id} data-tone={lt}
                data-selected={on || undefined} data-dim={(!!selected && !on) || undefined}>
                <div className={classes.jobMarks}>{marks(after.badges, model, after.partner).map(b => <Mark key={b.kind + b.label} badge={b} />)}</div>
                <HoverCard openDelay={200} closeDelay={250} position="bottom" withArrow shadow="md" width={300} withinPortal zIndex={400}>
                    <HoverCard.Target>
                        <button type="button" className={classes.hit} aria-pressed={on}
                            aria-label={`${after.face?.title}${after.jobNo ? `, job ${after.jobNo}` : ''}. ${TONE_WORD[lt]}. ${on ? 'Open. Press again for the whole job.' : 'Press to open this job.'}`}
                            onClick={() => onSelectLeg(on ? null : after.id)}>
                            <span className={classes.glyph}><LegGlyph leg={after} filled={lt !== 'done'} size={30} /></span>
                            <span className={classes.t1}>
                                {after.face?.title}
                            </span>
                            <span className={classes.load}><Load leg={after} isJob={isJob} fallbackItems={model.itemCount} /></span>
                        </button>
                    </HoverCard.Target>
                    <HoverCard.Dropdown><LegHover leg={after} tone={lt} isJob={isJob} model={model} listMarks /></HoverCard.Dropdown>
                </HoverCard>
            </div>,
        );
    });

    return (
        <section className={classes.root} onKeyDown={e => { if (e.key === 'Escape' && selected) onSelectLeg(null); }}
            aria-label={isJob ? 'This delivery, job by job' : `The plan for ${model.title}`}>
            <div className={classes.head}>
                <b>{isJob ? plural(model.itemCount, 'item') : model.title}</b>
                {isJob && <span>{totes ? `in ${plural(totes, 'tote')}` : 'no tote'}</span>}
                {!isJob && model.runsOn && <span>runs {model.runsOn}</span>}
                {first?.face && last?.face && first !== last && <span className={classes.route}>{first.face.line} to {last.face.line}</span>}
                <button type="button" className={classes.toggle} aria-pressed={all} onClick={() => setAll(a => !a)}>{all ? 'Collapse' : 'Expand all'}</button>
            </div>
            <div className={classes.viewport} data-more-left={edges.left || undefined} data-more-right={edges.right || undefined}>
                <div className={classes.scroller} ref={ref} onScroll={measure}><div className={classes.track}>{out}</div></div>
                <button type="button" className={classes.edgeBtn} data-side="left" tabIndex={-1} aria-hidden="true" onClick={() => nudge(-1)}><IconChevronLeft size={14} stroke={2.4} /></button>
                <button type="button" className={classes.edgeBtn} data-side="right" tabIndex={-1} aria-hidden="true" onClick={() => nudge(1)}><IconChevronRight size={14} stroke={2.4} /></button>
            </div>
        </section>
    );
}
