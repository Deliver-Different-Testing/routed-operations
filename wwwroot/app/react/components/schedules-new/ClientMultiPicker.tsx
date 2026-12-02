import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { DropdownPortal } from '../common/DropdownPortal';
import { scheduleService } from '../../services/scheduleService';
import { Checkbox, TextInput, UnstyledButton, Text, Box, Group } from '@mantine/core';
import { Button } from '../common/Button';
import classes from './ClientMultiPicker.module.css';

// Async-loaded multi-select client picker for the Schedules NEW page.
// Powers the "View as" filter (multi-client union) + the Attach
// Clients modal (single schedule's client set).
//
// Behaviour Kevin asked for:
//   - Opens showing the first 50 clients alphabetically.
//   - Live server-side search when the operator types (250ms
//     debounce). Backend endpoint /api/schedules/clients caps at 50
//     rows per response.
//   - Checkbox per row; ticked = in the selection set.
//   - Selection persists across searches (a picked client stays in
//     the "selected" set even when it drops out of the current
//     search hits).
//   - Trigger button reports "N selected" or the plural label.
//   - Optional per-row disabled-with-hint (e.g. "already attached",
//     "has own override #1051") for the Attach Clients modal use.

export interface ClientOption {
  id: number;
  name: string;
}

export interface ClientHint {
  /** When set, disables the row and renders the text after the name. */
  disabled?: boolean;
  hint?: string;
  /** When true, the row starts pre-checked. Used by Attach modal to
   *  show already-attached clients. */
  preChecked?: boolean;
}

interface Props {
  /** Currently selected client ids. Controlled by parent. */
  selected: number[];
  onChange: (ids: number[]) => void;
  /** Trigger button text when nothing is selected. */
  placeholder?: string;
  /** Extra per-client hints (already attached, has override, etc). */
  hintsById?: Map<number, ClientHint>;
  /** Fixed width for the trigger button (Tailwind class). */
  triggerWidth?: string;
  /** Label rendered inside the panel header. */
  panelTitle?: string;
  /** When true, renders the trigger button at DepotMultiPicker's compact
   *  shape (text-xs / py-1) so a toolbar row that mixes both pickers
   *  reads as one visual band. Off by default so existing callers keep
   *  the standard py-1.5 / text-sm size. (Steve toolbar-alignment note
   *  2026-09-24.) */
  compact?: boolean;
  /** S3: also list inactive accounts (labelled "(inactive)" by the server).
   *  On for the schedule modals, off for the list's "View as" filter. */
  includeInactive?: boolean;
  /** F3 (Marcus, 16 Nov release): the whole picker is off, not just the
   *  caller's submit button. The trigger cannot open the panel. */
  disabled?: boolean;
  /** Id of the element that explains the picker's state (F3: the empty
   *  bundle notice), wired to the trigger as aria-describedby. */
  describedBy?: string;
}

export function ClientMultiPicker({
  selected,
  onChange,
  placeholder = 'All clients',
  hintsById,
  triggerWidth = 'w-56',
  panelTitle,
  compact = false,
  includeInactive = false,
  disabled = false,
  describedBy,
}: Props) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [debounced, setDebounced] = useState('');
  // Client details cached by id so the trigger label + hint list can
  // resolve names even after the current search evicts a row.
  const [known, setKnown] = useState<Map<number, ClientOption>>(new Map());
  const wrapperRef = useRef<HTMLDivElement>(null);

  // Debounce the search input so we don't fire a fetch per keystroke.
  useEffect(() => {
    const t = window.setTimeout(() => setDebounced(search.trim()), 250);
    return () => window.clearTimeout(t);
  }, [search]);

  // Load first-50 on open + on every debounced-search change.
  const q = useQuery({
    queryKey: ['schedules-v2-client-picker', debounced, includeInactive],
    queryFn: () => scheduleService.searchClients(debounced, 50, includeInactive).then((r) => r.response),
    enabled: open,
    staleTime: 30_000,
  });

  // Merge new results into the "known" cache so labels stay resolved.
  useEffect(() => {
    if (!q.data) return;
    setKnown((prev) => {
      const next = new Map(prev);
      for (const o of q.data!) next.set(o.id, o);
      return next;
    });
  }, [q.data]);

  const selectedSet = useMemo(() => new Set(selected), [selected]);
  const toggle = (id: number) => {
    if (selectedSet.has(id)) onChange(selected.filter((v) => v !== id));
    else onChange([...selected, id]);
  };
  const clearAll = () => onChange([]);

  // Trigger label: N selected, or the first name + overflow.
  const triggerLabel = useMemo(() => {
    if (selected.length === 0) return placeholder;
    if (selected.length === 1) {
      const first = known.get(selected[0]);
      return first?.name ?? `#${selected[0]}`;
    }
    return `${selected.length} clients`;
  }, [selected, known, placeholder]);

  const options = q.data ?? [];

  return (
    <div ref={wrapperRef} className={`${classes.box1} ${triggerWidth}`}>
      <UnstyledButton
        type="button"
        onClick={() => setOpen((v) => !v)}
        disabled={disabled}
        aria-describedby={describedBy}
        className={
          (disabled ? classes.unstyledbutton1 + ' ' : '') + (compact
            ? classes.unstyledbutton2
            : classes.unstyledbutton3)
        }
      >
        <span className={selected.length === 0 ? classes.text1 : classes.text2}>
          {triggerLabel}
        </span>
        <Text component="span" fz="xs" className={classes.text1}>▼</Text>
      </UnstyledButton>

      <DropdownPortal
        anchorRef={wrapperRef}
        open={open && !disabled}
        onDismiss={() => setOpen(false)}
        width={320}
        data-testid="client-multi-picker-panel"
      >
        <>
          {panelTitle && (
            <Box px="sm" pt="sm" pb={8} fz="xs" tt="uppercase" className={classes.box2}>
              {panelTitle}
            </Box>
          )}
          <Box p={8} className={classes.box3}>
            <TextInput w="100%"
              type="search"
              autoFocus
              placeholder="Search clients..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </Box>

          {/* flex-1 min-h-0 rather than a fixed max-h: the portal caps
              the panel to the space actually available. */}
          <Box flex={1} mih={0} className={classes.box4}>
            {q.isLoading && (
              <Box p="sm" fz="xs" ta="center" className={classes.text1}>Loading...</Box>
            )}
            {!q.isLoading && options.length === 0 && (
              <Box p="sm" fz="xs" ta="center" className={classes.text1}>No clients match.</Box>
            )}
            {options.map((c) => {
              const hint = hintsById?.get(c.id);
              const isDisabled = hint?.disabled ?? false;
              const isChecked = selectedSet.has(c.id) || (hint?.preChecked ?? false);
              return (
                <label
                  key={c.id}
                  className={`${classes.label1} ${
                    isDisabled ? classes.unstyledbutton1 : classes.label2
                  }`}
                >
                  <Checkbox
                    size="xs"
                    checked={isChecked}
                    disabled={isDisabled}
                    onChange={() => !isDisabled && toggle(c.id)}
                  />
                  <Text component="span" flex={1} className={classes.text2}>{c.name}</Text>
                  {hint?.hint && (
                    <Text component="span" className={classes.text3}>{hint.hint}</Text>
                  )}
                </label>
              );
            })}
          </Box>

          <Group gap={0} justify="space-between" wrap="nowrap" px="sm" py={8} fz="xs" className={classes.group1}>
            <Text component="span" className={classes.text1}>
              {selected.length === 0 ? 'Nothing selected' : `${selected.length} selected`}
            </Text>
            <Group gap={8} align="stretch" wrap="nowrap">
              {selected.length > 0 && (
                <Button variant="ghost" size="sm"
                  type="button"
                  onClick={clearAll}
                >
                  Clear
                </Button>
              )}
              <Button variant="ghost" size="sm"
                type="button"
                onClick={() => setOpen(false)}
              >
                Done
              </Button>
            </Group>
          </Group>
        </>
      </DropdownPortal>
    </div>
  );
}
