import { useMemo } from 'react';
import { MultiSelect } from '@mantine/core';

// Multi-select depot filter for the Schedules list. Options are a local
// string[] (depot names), so Mantine's built-in search is enough. A schedule
// row passes if pickupDepotName OR regionName matches ANY selected depot;
// an empty selection means all depots (no filter).

interface Props {
  /** Currently selected depot names. Controlled by parent. */
  selected: string[];
  /** Full list of depot names available for the current tenant. */
  options: string[];
  onChange: (names: string[]) => void;
  /** Shown when nothing is selected. */
  placeholder?: string;
  /** Accessible name for the control. */
  panelTitle?: string;
  /** Names of inactive depots. Still selectable (old schedules live on
   *  them); shown with an "(inactive)" suffix. The value stays the name. */
  inactive?: ReadonlySet<string>;
  /** Width in px. */
  width?: number;
}

export function DepotMultiPicker({
  selected,
  options,
  onChange,
  placeholder = 'All depots',
  panelTitle = 'Filter by depot',
  inactive,
  width = 224,
}: Props) {
  const data = useMemo(
    () => options.map((name) => ({ value: name, label: inactive?.has(name) ? `${name} (inactive)` : name })),
    [options, inactive],
  );
  return (
    <MultiSelect
      size="xs"
      w={width}
      aria-label={panelTitle}
      data={data}
      value={selected}
      onChange={onChange}
      placeholder={selected.length === 0 ? placeholder : undefined}
      searchable
      clearable
      nothingFoundMessage={options.length === 0 ? 'No depots defined.' : 'No depots match.'}
      comboboxProps={{ withinPortal: true }}
      data-testid="depot-multi-picker"
    />
  );
}
