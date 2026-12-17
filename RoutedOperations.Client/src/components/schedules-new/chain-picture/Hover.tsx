import {useState} from 'react';
import {Popover, Text} from '@mantine/core';
import {IconArrowUpRight, IconBolt, IconBox, IconHeartHandshake, IconListCheck, IconMessage} from '@tabler/icons-react';
import type {ChainBadge, ChainLeg, ChainModel, ChainStop} from './chain/chainModel';
import {Facts, marksOf} from './helpers';
import {FieldMappings} from './FieldMappings';
import {TONE_WORD, plural, type Tone} from './kit';
import classes from './line.module.css';

const MARK_ICON: Record<string, typeof IconBolt> = {workflow: IconListCheck, automation: IconBolt, notification: IconMessage, tote: IconBox};
const iconOf = (b: ChainBadge) => (b.label === 'Partner carrier' ? IconHeartHandshake : MARK_ICON[b.kind] ?? IconBolt);

/** Where each small icon is set up: the Settings menu routes (admin-settings-menu App.tsx). */
const SETTINGS: Record<string, {crumb: string; path: string}> = {
    workflow: {crumb: 'Automations › App Workflows', path: '/automations/app-workflows'},
    automation: {crumb: 'Automations', path: '/automations'},
    notification: {crumb: 'Notifications', path: '/notifications'},
    partner: {crumb: 'Agents', path: '/agents'},
};

function SettingsLink({badge}: {badge: ChainBadge}) {
    const [told, setTold] = useState(false);
    const to = SETTINGS[badge.label === 'Partner carrier' ? 'partner' : badge.kind];
    if (!to) return null;
    return (
        <div className={classes.settings}>
            <a href={to.path} data-settings-path={to.path} onClick={e => { e.preventDefault(); e.stopPropagation(); setTold(true); }}>
                See more in Settings <IconArrowUpRight size={13} stroke={2} />
            </a>
            <span>{to.crumb}{told ? ` (${to.path}). Not connected in this lab.` : ''}</span>
        </div>
    );
}

export const marks = (badges: ChainBadge[], model: ChainModel, partner?: string) =>
    marksOf(badges, model.subject, partner).filter(b => b.kind !== 'tote' && b.kind !== 'exception');

/** A tiny grey icon: a yes/no fact about the step, never a status. */
export function Mark({badge}: {badge: ChainBadge}) {
    const [hover, setHover] = useState(false);
    const [pinned, setPinned] = useState(false);
    const Icon = iconOf(badge);
    return (
        <Popover opened={hover || pinned} onDismiss={() => { setPinned(false); setHover(false); }} position="bottom" withArrow shadow="md" width={280} withinPortal zIndex={400}>
            <Popover.Target>
                <button type="button" className={classes.mark} aria-label={badge.label}
                    onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)}
                    onClick={e => { e.stopPropagation(); setPinned(p => !p); }}>
                    <Icon size={13} stroke={2} />
                </button>
            </Popover.Target>
            <Popover.Dropdown onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)}>
                <Text size="sm" fw={700}>{badge.label}</Text>
                {badge.detail.length > 0 && <ul className={classes.popList}>{badge.detail.map((d, i) => <li key={i}>{d}</li>)}</ul>}
                <SettingsLink badge={badge} />
                <FieldMappings fields={badge.fields} />
            </Popover.Dropdown>
        </Popover>
    );
}

export function LegHover({leg, tone, isJob, model, listMarks}: {leg: ChainLeg; tone: Tone; isJob: boolean; model: ChainModel; listMarks?: boolean}) {
    const m = listMarks ? marks(leg.badges, model, leg.partner) : [];
    return (
        <>
            <div className={classes.popHead}>
                <Text size="xs" fw={700} c="dimmed" tt="uppercase">{leg.face?.title}{leg.jobNo ? ` · ${leg.jobNo}` : ''}</Text>
                <span className={classes.pill} data-tone={tone}>{isJob ? leg.statusLabel || TONE_WORD[tone] : TONE_WORD[tone]}</span>
            </div>
            <Text size="sm" fw={600} mb={4}>{leg.face?.line}</Text>
            {leg.tote && <Text size="sm" mb={4}>{isJob && leg.tote.items ? `${plural(leg.tote.items, 'item')} in ${plural(leg.tote.totes, 'tote')}` : `Items carried in ${plural(leg.tote.totes, 'tote')}`}{leg.tote.toteLabels?.length ? `: ${leg.tote.toteLabels.join(', ')}` : ''}</Text>}
            {!leg.tote && isJob && !!(leg.items || model.itemCount) && <Text size="sm" mb={4}>{plural(leg.items || model.itemCount, 'item')}, not in a tote</Text>}
            {m.length > 0 && <Text size="sm" mb={4}>{m.map(b => b.label).join(' · ')}</Text>}
            <Facts fields={leg.fields} />
        </>
    );
}

export function StopHover({stop}: {stop: ChainStop}) {
    return (
        <>
            <Text size="xs" fw={700} c="dimmed" tt="uppercase">{stop.face?.title}</Text>
            <Text size="sm" fw={600} mb={4}>{stop.face?.line}</Text>
            {stop.tote && <Text size="sm" mb={4}>{stop.tote.action === 'packed' ? 'Items packed into' : 'Items unpacked from'} {plural(stop.tote.totes, 'tote')} here</Text>}
            <Facts fields={stop.fields} />
        </>
    );
}
