import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { Box, Group, Text, TextInput } from '@mantine/core';
import classes from './ClientPicker.module.css';
import { scheduleService, type LookupItem } from '../../services/scheduleService';

interface Props {
  value: number | null;
  onChange: (clientId: number | null, label: string | null) => void;
  /** Label for the "no client" option, e.g. "Default" or "All clients". */
  defaultLabel: string;
  testId?: string;
  /** Accessible name of the combobox; "Client" unless the caller says otherwise. */
  label?: string;
}

/**
 * Pick a client by searching, not by scrolling.
 *
 * `/api/schedules/clients` caps at 200 rows (`Take(Math.Clamp(limit, 1, 200))`),
 * so a plain dropdown silently cannot reach a client whose code sorts past the
 * first 200. On Urgent that already hides Woop, which is one of the busiest.
 * A dropdown that cannot offer a client, with nothing on screen saying so, is
 * the failure this control exists to avoid: it searches on what the operator
 * types and says when the list is capped.
 *
 * `/api/clients` is the wrong source here. It scopes to the signed-in user's
 * own clients and returns nothing at all for a staff login, which is what
 * Client Overrides found first.
 *
 * PR1 (Marcus, 11 Nov): one combobox, not a search box beside a select. Type
 * to search, pick with the mouse or arrows + Enter, Escape closes. The box
 * shows the picked client's name; the first option goes back to the default.
 */
export function ClientPicker({ value, onChange, defaultLabel, testId, label = 'Client' }: Props) {
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  /** Index into `options`; 0 is the default ("no client") option. */
  const [active, setActive] = useState(0);
  const [results, setResults] = useState<LookupItem[]>([]);
  /** The trimmed query `results` answer. Differs from `q` while a search is pending. */
  const [resultsFor, setResultsFor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [capped, setCapped] = useState(false);
  /** Kept so the picked client's name survives the search moving on. */
  const selectedRef = useRef<LookupItem | null>(null);
  const listId = useId();

  useEffect(() => {
    let cancelled = false;
    const query = q.trim();
    const t = setTimeout(async () => {
      setLoading(true);
      try {
        const res = await scheduleService.searchClients(query, 200);
        if (cancelled) return;
        const rows = res.response ?? [];
        setResults(rows);
        setCapped(rows.length >= 200);
        setResultsFor(query);
        // Typed text: the first real hit is active, never the default.
        if (query) setActive(1);
      } catch {
        if (!cancelled) { setResults([]); setCapped(false); setResultsFor(query); }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }, query ? 250 : 0);
    return () => { cancelled = true; clearTimeout(t); };
  }, [q]);

  const selectedName = value == null
    ? null
    : (selectedRef.current?.id === value ? selectedRef.current.name : null)
      ?? results.find((r) => r.id === value)?.name
      ?? `Client #${value}`;

  /** null is the default option. */
  const options: Array<LookupItem | null> = [null, ...results];
  /** False while the rows on screen answer an older query than the text typed. */
  const settled = !loading && resultsFor === q.trim();

  const close = () => { setOpen(false); setQ(''); };
  const pick = (item: LookupItem | null) => {
    selectedRef.current = item;
    onChange(item?.id ?? null, item?.name ?? null);
    close();
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!open) { setOpen(true); return; }
      const step = e.key === 'ArrowDown' ? 1 : -1;
      setActive((i) => Math.min(options.length - 1, Math.max(0, i + step)));
    } else if (e.key === 'Enter') {
      if (!open) return;
      e.preventDefault();
      // Review B1: Enter on stale rows, or with no hit for the typed text,
      // must not fall back to the default option.
      const item = options[active];
      if (!settled || item === undefined) return;
      pick(item);
    } else if (e.key === 'Escape') {
      if (open) { e.preventDefault(); close(); }
    }
  };

  const optionId = (i: number) => `${listId}-opt-${i}`;
  const activeId = open && active < options.length ? optionId(active) : undefined;

  useEffect(() => {
    if (activeId) document.getElementById(activeId)?.scrollIntoView?.({ block: 'nearest' });
  }, [activeId]);

  return (
    <Group gap={6} wrap="nowrap" display="inline-flex" pos="relative">
      <TextInput
        size="xs"
        w={224}
        type="text"
        role="combobox"
        aria-label={label}
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-autocomplete="list"
        aria-activedescendant={activeId}
        data-testid={testId}
        // Closed: the pick. Open: what is being typed, with the pick as the hint.
        value={open ? q : (selectedName ?? defaultLabel)}
        placeholder={selectedName ?? defaultLabel}
        onFocus={() => { setOpen(true); setActive(0); }}
        onClick={() => { if (!open) { setOpen(true); setActive(0); } }}
        onBlur={close}
        onChange={(e) => { setQ(e.currentTarget.value); setOpen(true); setActive(e.currentTarget.value.trim() ? 1 : 0); }}
        onKeyDown={onKeyDown}
      />
      {open && (
        <Box
          component="ul"
          id={listId}
          role="listbox"
          aria-label="Clients"
          pos="absolute" left={0} top="100%" mt={4} w={288} mah={256} py={4} fz="xs"
          className={classes.list}
        >
          {options.map((c, i) => (
            <li
              key={c?.id ?? 'default'}
              id={optionId(i)}
              role="option"
              aria-selected={(c?.id ?? null) === value}
              data-testid={testId ? `${testId}-option-${c?.id ?? 'default'}` : undefined}
              // mousedown, not click: the input's blur would close the list first.
              onMouseDown={(e) => { e.preventDefault(); pick(c); }}
              onMouseEnter={() => setActive(i)}
              className={`${classes.option} ${i === active ? classes.active : ''} ${c == null ? classes.defaultOption : ''}`}
            >
              {c?.name ?? defaultLabel}
            </li>
          ))}
          {!loading && results.length === 0 && q.trim() && (
            <li role="presentation" className={`${classes.option} ${classes.muted}`}>No client matches "{q.trim()}".</li>
          )}
        </Box>
      )}
      {loading && <Text fz="xs" c="dimmed">...</Text>}
      {capped && !loading && (
        <Text fz="xs" c="orange" title="The server returns at most 200 clients per search.">
          first 200, narrow the search
        </Text>
      )}
    </Group>
  );
}
