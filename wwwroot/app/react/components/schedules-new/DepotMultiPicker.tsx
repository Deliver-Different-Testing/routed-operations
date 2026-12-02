import { useMemo, useRef, useState } from 'react';
import { DropdownPortal } from '../common/DropdownPortal';
import { TextInput } from '@mantine/core';
import { Button } from '../common/Button';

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
    <div ref={wrapperRef} className={`relative ${triggerWidth}`}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="w-full flex items-center justify-between pl-2 pr-1 py-1 text-xs border border-[color:var(--dd-outline-variant)] rounded bg-[color:var(--dd-surface-container)] text-left focus:outline-none focus:ring-2 focus:ring-[color:var(--mantine-primary-color-filled)]"
      >
        <span className={selected.length === 0 ? 'text-[color:var(--mantine-color-dimmed)]' : 'text-[color:var(--mantine-color-text)]'}>
          {triggerLabel}
        </span>
        <span className="text-[color:var(--mantine-color-dimmed)] text-xs">▼</span>
      </button>

      <DropdownPortal
        anchorRef={wrapperRef}
        open={open}
        onDismiss={() => setOpen(false)}
        width={256}
        data-testid="depot-multi-picker-panel"
      >
        <>
          {panelTitle && (
            <div className="shrink-0 px-3 pt-3 pb-2 text-xs uppercase tracking-wide text-[color:var(--mantine-color-dimmed)]">
              {panelTitle}
            </div>
          )}
          <div className="shrink-0 p-2 border-b border-[color:var(--dd-outline-variant)]">
            <TextInput className="w-full"
              type="search"
              autoFocus
              placeholder="Search depots..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>

          {/* flex-1 min-h-0 rather than a fixed max-h: the portal caps the
              panel's height to the available space, so the list has to be
              the part that shrinks. */}
          <div className="flex-1 min-h-0 overflow-y-auto">
            {filtered.length === 0 && (
              <div className="p-3 text-xs text-[color:var(--mantine-color-dimmed)] text-center">
                {options.length === 0 ? 'No depots defined.' : 'No depots match.'}
              </div>
            )}
            {filtered.map((name) => {
              const isChecked = selectedSet.has(name);
              return (
                <label
                  key={name}
                  className="flex items-center gap-2 px-3 py-2 text-sm border-b border-[color:var(--dd-outline-variant)] last:border-b-0 hover:bg-[color:var(--dd-surface)] cursor-pointer"
                >
                  <input
                    type="checkbox"
                    checked={isChecked}
                    onChange={() => toggle(name)}
                    className="accent-[color:var(--mantine-primary-color-filled)]"
                  />
                  <span className="flex-1 text-[color:var(--mantine-color-text)]">
                    {name}{inactive?.has(name) && <span className="text-[color:var(--mantine-color-dimmed)]"> (inactive)</span>}
                  </span>
                </label>
              );
            })}
          </div>

          <div className="shrink-0 flex items-center justify-between px-3 py-2 border-t border-[color:var(--dd-outline-variant)] bg-[color:var(--dd-surface)] text-xs">
            <span className="text-[color:var(--mantine-color-dimmed)]">
              {selected.length === 0 ? 'Nothing selected' : `${selected.length} selected`}
            </span>
            <div className="flex gap-2">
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
            </div>
          </div>
        </>
      </DropdownPortal>
    </div>
  );
}
