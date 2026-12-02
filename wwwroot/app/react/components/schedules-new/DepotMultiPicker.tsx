import { useMemo, useRef, useState } from 'react';
import { DropdownPortal } from '../common/DropdownPortal';
import { Checkbox, TextInput, UnstyledButton, Text, Box, Group } from '@mantine/core';
import { Button } from '../common/Button';
import classes from './DepotMultiPicker.module.css';

// Multi-select depot picker for the Schedules NEW list filter.
// Same pattern as ClientMultiPicker (trigger button + dropdown panel
// with a local search + checkbox list + Clear/Done footer), but the
// options are a local string[] (depot names) - no server search - so
// it's simpler and instant. Filter semantics: a schedule row passes
// if pickupDepotName OR regionName matches ANY selected depot; empty
// selection = all depots (no filter applied).

interface Props {
  /** Currently selected depot names. Controlled by parent. */
  selected: string[];
  /** Full list of depot names available for the current tenant. */
  options: string[];
  onChange: (names: string[]) => void;
  /** Trigger button text when nothing is selected. */
  placeholder?: string;
  /** Fixed width for the trigger button (Tailwind class). */
  triggerWidth?: string;
  /** Label rendered inside the panel header. */
  panelTitle?: string;
  /** Names of inactive depots. Still selectable (old schedules live on
   *  them); shown with an "(inactive)" suffix. The value stays the name. */
  inactive?: ReadonlySet<string>;
}

export function DepotMultiPicker({
  selected,
  options,
  onChange,
  placeholder = 'All depots',
  triggerWidth = 'w-56',
  panelTitle,
  inactive,
}: Props) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  // The panel is portaled to body, so click-outside and Escape are owned
  // by DropdownPortal: a contains() check against this wrapper would
  // close the panel the moment it was clicked.
  const wrapperRef = useRef<HTMLDivElement>(null);

  const selectedSet = useMemo(() => new Set(selected), [selected]);
  const toggle = (name: string) => {
    if (selectedSet.has(name)) onChange(selected.filter((v) => v !== name));
    else onChange([...selected, name]);
  };
  const clearAll = () => onChange([]);

  // Client-side substring match on the local depot list. Case-insensitive.
  const filtered = useMemo(() => {
    if (!search.trim()) return options;
    const needle = search.trim().toLowerCase();
    return options.filter((n) => n.toLowerCase().includes(needle));
  }, [options, search]);

  const triggerLabel = useMemo(() => {
    if (selected.length === 0) return placeholder;
    if (selected.length === 1) return selected[0];
    return `${selected.length} depots`;
  }, [selected, placeholder]);

  return (
    <div ref={wrapperRef} className={`${classes.box1} ${triggerWidth}`}>
      <UnstyledButton
        type="button"
        onClick={() => setOpen((v) => !v)}
        w="100%" display="flex" pl={8} pr={4} py={4} fz="xs" bd="1px solid var(--dd-outline-variant)" bdrs="sm" ta="left" className={classes.unstyledbutton1}
      >
        <span className={selected.length === 0 ? classes.text1 : classes.text2}>
          {triggerLabel}
        </span>
        <Text component="span" fz="xs" className={classes.text1}>▼</Text>
      </UnstyledButton>

      <DropdownPortal
        anchorRef={wrapperRef}
        open={open}
        onDismiss={() => setOpen(false)}
        width={256}
        data-testid="depot-multi-picker-panel"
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
              placeholder="Search depots..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </Box>

          {/* flex-1 min-h-0 rather than a fixed max-h: the portal caps the
              panel's height to the available space, so the list has to be
              the part that shrinks. */}
          <Box flex={1} mih={0} className={classes.box4}>
            {filtered.length === 0 && (
              <Box p="sm" fz="xs" ta="center" className={classes.text1}>
                {options.length === 0 ? 'No depots defined.' : 'No depots match.'}
              </Box>
            )}
            {filtered.map((name) => {
              const isChecked = selectedSet.has(name);
              return (
                <label
                  key={name}
                  className={classes.label1}
                >
                  <Checkbox
                    size="xs"
                    checked={isChecked}
                    onChange={() => toggle(name)}
                  />
                  <Text component="span" flex={1} className={classes.text2}>
                    {name}{inactive?.has(name) && <Text component="span" className={classes.text1}> (inactive)</Text>}
                  </Text>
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
