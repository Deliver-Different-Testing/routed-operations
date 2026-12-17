import {useState} from 'react';
import {IconChevronDown, IconChevronRight} from '@tabler/icons-react';
import type {FieldMap} from './chain/chainModel';
import classes from './facts.module.css';

const PRESENCE: Record<FieldMap['presence'], string> = {
    always: 'Always filled by the system',
    optional: 'Optional: a person can leave it blank',
    new: 'Not served to this page yet: one new read',
};

/**
 * Developer detail, closed by default so the card stays clean. One row per value the card uses:
 * the property the page already holds, the table and column behind it, and the rule.
 */
export function FieldMappings({fields}: {fields?: FieldMap[]}) {
    const [open, setOpen] = useState(false);
    if (!fields?.length) return null;
    return (
        <div className={classes.fm}>
            <button
                type="button"
                className={classes.fmLink}
                aria-expanded={open}
                onClick={e => { e.stopPropagation(); setOpen(o => !o); }}
            >
                {open ? <IconChevronDown size={12} stroke={2.4} /> : <IconChevronRight size={12} stroke={2.4} />}
                Field mappings ({fields.length})
            </button>
            {open && (
                <dl className={classes.fmList}>
                    {fields.map(f => (
                        <div key={f.label} className={classes.fmRow} data-presence={f.presence}>
                            <dt>
                                {f.label}
                                <span className={classes.fmWhere}>{f.onCard ? 'on the card' : 'hover only'}</span>
                            </dt>
                            <dd><span>reads</span><code>{f.api}</code></dd>
                            <dd><span>table</span><code>{f.db}</code></dd>
                            {f.rule && <dd><span>rule</span><em>{f.rule}</em></dd>}
                            <dd>
                                <span>blank?</span>
                                <em>{PRESENCE[f.presence]}{f.ifBlank ? `. If blank: ${f.ifBlank}` : ''}</em>
                            </dd>
                        </div>
                    ))}
                </dl>
            )}
        </div>
    );
}
