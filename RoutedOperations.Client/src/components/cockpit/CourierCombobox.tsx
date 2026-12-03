import { useMemo } from 'react';
import { Select } from '@mantine/core';
import type { Courier } from '../../types';

interface Props {
  value: number | null;
  couriers: Courier[];
  onChange: (courierId: number | null) => void;
  disabled?: boolean;
  /** Label shown when `value` is set but that courier is not in `couriers`
   *  (e.g. inactive), so an assigned run never reads as unassigned. */
  fallbackLabel?: string | null;
}

const UNASSIGN = '__unassign__';

/**
 * Compact typeahead courier picker for the RunList Courier column, on Mantine
 * Select. Filters client-side against the already-loaded `couriers` prop on
 * `code`, `displayName` and `firstName` (case-insensitive), capped at 50 rows.
 * The first row ("- unassign") clears the courier.
 */
export function CourierCombobox({ value, couriers, onChange, disabled, fallbackLabel }: Props) {
  const data = useMemo(() => {
    const rows = couriers.map((c) => ({
      value: String(c.courierId),
      label: c.displayName,
      code: c.code ?? '',
      firstName: c.firstName ?? '',
    }));
    if (value != null && !rows.some((r) => r.value === String(value))) {
      rows.push({ value: String(value), label: fallbackLabel ?? '', code: '', firstName: '' });
    }
    return [{ value: UNASSIGN, label: '- unassign', code: '', firstName: '' }, ...rows];
  }, [couriers, value, fallbackLabel]);

  return (
    <Select
      size="xs"
      miw={160}
      aria-label="Courier"
      placeholder="Assign courier..."
      data={data}
      value={value != null ? String(value) : null}
      disabled={disabled}
      searchable
      allowDeselect={false}
      limit={50}
      filter={({ options, search }) => {
        const q = search.trim().toLowerCase();
        if (!q) return options;
        return options.filter((o) => {
          const d = data.find((x) => x.value === (o as { value: string }).value);
          if (!d || d.value === UNASSIGN) return false;
          return d.label.toLowerCase().includes(q) || d.code.toLowerCase().includes(q) || d.firstName.toLowerCase().includes(q);
        });
      }}
      onChange={(v) => {
        if (v == null) return;
        onChange(v === UNASSIGN ? null : Number(v));
      }}
      nothingFoundMessage="No matching couriers."
      comboboxProps={{ withinPortal: true }}
    />
  );
}
