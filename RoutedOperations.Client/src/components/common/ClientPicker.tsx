import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { Combobox, InputBase, Loader, useCombobox } from '@mantine/core';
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

const DEFAULT_VALUE = '__default__';
const CAP = 200;

/**
 * Pick a client by searching, not by scrolling.
 *
 * `/api/schedules/clients` caps at 200 rows (`Take(Math.Clamp(limit, 1, 200))`),
 * so a plain dropdown silently cannot reach a client whose code sorts past the
 * first 200. On Urgent that already hides Woop, which is one of the busiest.
 * This control searches on what the operator types (server side) and says when
 * the list is capped.
 *
 * `/api/clients` is the wrong source here. It scopes to the signed-in user's
 * own clients and returns nothing at all for a staff login, which is what
 * Client Overrides found first.
 *
 * Built on Mantine's Combobox primitives rather than Select, because Select
 * cannot do the two things this needs: once the results for the typed text are
 * in, the first client (not the default option above it) is the active one, so
 * Enter picks it; and Enter while those results are still loading picks
 * nothing, so it can never land on a row from the previous search (review B1).
 * The first option goes back to the default; ArrowUp reaches it.
 */
export function ClientPicker({ value, onChange, defaultLabel, testId, label = 'Client' }: Props) {
  const [q, setQ] = useState('');
  const [results, setResults] = useState<LookupItem[]>([]);
  /** The trimmed query `results` belong to, so stale rows can be told apart. */
  const [resultsFor, setResultsFor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [capped, setCapped] = useState(false);
  const [activeId, setActiveId] = useState<string | null>(null);
  /** Kept so the picked client's name survives the search moving on. */
  const selectedRef = useRef<LookupItem | null>(null);

  const combobox = useCombobox({
    onDropdownOpen: () => { setQ(''); setActiveId(null); },
    onDropdownClose: () => { combobox.resetSelectedOption(); setActiveId(null); },
  });
  const opened = combobox.dropdownOpened;

  useEffect(() => {
    let cancelled = false;
    const query = q.trim();
    const t = setTimeout(async () => {
      setLoading(true);
      try {
        const res = await scheduleService.searchClients(query, CAP);
        if (cancelled) return;
        const rows = res.response ?? [];
        setResults(rows);
        setCapped(rows.length >= CAP);
        setResultsFor(query);
      } catch {
        if (!cancelled) { setResults([]); setCapped(false); setResultsFor(query); }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }, query ? 250 : 0);
    return () => { cancelled = true; clearTimeout(t); };
  }, [q]);

  const query = q.trim();
  const settled = !loading && resultsFor === query;

  // Results for the typed text are in: the first client is the active one.
  useEffect(() => {
    if (!opened || !settled || query === '' || results.length === 0) return;
    // Option 0 is the default; a kept pick that is not in the results sits
    // above them, so step over it too.
    const keptAbove = value != null && !results.some((r) => r.id === value) ? 1 : 0;
    combobox.selectOption(1 + keptAbove);
    const list = combobox.listId ? document.getElementById(combobox.listId) : null;
    setActiveId(list?.querySelector('[data-combobox-selected]')?.id ?? null);
    // combobox is a new object every render; its methods are stable.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [opened, settled, query, results, value]);

  const rows = [...results];
  if (value != null && !rows.some((r) => r.id === value)) {
    const kept = selectedRef.current?.id === value ? selectedRef.current : null;
    rows.unshift(kept ?? ({ id: value, name: `Client #${value}` } as LookupItem));
  }
  const selectedName = value == null
    ? null
    : (selectedRef.current?.id === value ? selectedRef.current.name : rows.find((r) => r.id === value)?.name) ?? `Client #${value}`;

  const pick = (v: string) => {
    if (v === DEFAULT_VALUE) {
      selectedRef.current = null;
      onChange(null, null);
    } else {
      const item = rows.find((r) => String(r.id) === v) ?? null;
      selectedRef.current = item;
      onChange(Number(v), item?.name ?? null);
    }
    combobox.closeDropdown();
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing) return;
    switch (e.key) {
      case 'ArrowDown':
      case 'ArrowUp':
        e.preventDefault();
        if (!opened) { combobox.openDropdown(); return; }
        setActiveId(e.key === 'ArrowDown' ? combobox.selectNextOption() : combobox.selectPreviousOption());
        return;
      case 'Enter':
        if (!opened) return;
        e.preventDefault();
        // Review B1: the rows on screen may still be the previous search's.
        if (!settled || combobox.getSelectedOptionIndex() === -1) return;
        combobox.clickSelectedOption();
        return;
      case 'Escape':
        if (!opened) return;
        // Closes only the list; the pick stays, and a panel around it stays open.
        e.preventDefault();
        combobox.closeDropdown();
        return;
      default:
    }
  };

  return (
    <Combobox store={combobox} onOptionSubmit={pick} withinPortal size="xs">
      <Combobox.Target withAriaAttributes={false} withKeyboardNavigation={false}>
        <InputBase
          size="xs"
          w={288}
          role="combobox"
          aria-label={label}
          aria-haspopup="listbox"
          aria-expanded={opened}
          aria-controls={opened ? combobox.listId ?? undefined : undefined}
          aria-activedescendant={opened ? activeId ?? undefined : undefined}
          aria-autocomplete="list"
          autoComplete="off"
          data-mantine-stop-propagation={opened || undefined}
          data-testid={testId}
          value={opened ? q : selectedName ?? defaultLabel}
          placeholder={selectedName ?? defaultLabel}
          onChange={(e) => {
            // Typing or pasting into the closed box opens it. The box still held
            // the picked name then, so only the new text is the search; and it is
            // set after opening, because opening clears the search.
            const inserted = (e.nativeEvent as InputEvent).data;
            const text = opened || inserted === undefined ? e.currentTarget.value : inserted ?? '';
            combobox.openDropdown();
            setQ(text);
            combobox.resetSelectedOption();
            setActiveId(null);
          }}
          onClick={() => combobox.openDropdown()}
          onBlur={() => combobox.closeDropdown()}
          onKeyDown={onKeyDown}
          rightSection={loading ? <Loader size={12} /> : <Combobox.Chevron />}
          rightSectionPointerEvents="none"
        />
      </Combobox.Target>
      <Combobox.Dropdown>
        <Combobox.Options mah={280} style={{ overflowY: 'auto' }}>
          <Combobox.Option value={DEFAULT_VALUE} active={value == null}>{defaultLabel}</Combobox.Option>
          {rows.map((r) => (
            <Combobox.Option key={r.id} value={String(r.id)} active={r.id === value}>{r.name}</Combobox.Option>
          ))}
          {capped && (
            <Combobox.Option value="__capped__" disabled>Showing the first 200 - type to narrow the search</Combobox.Option>
          )}
          {settled && results.length === 0 && (
            <Combobox.Empty>{query ? `No client matches "${query}".` : 'No clients.'}</Combobox.Empty>
          )}
        </Combobox.Options>
      </Combobox.Dropdown>
    </Combobox>
  );
}
