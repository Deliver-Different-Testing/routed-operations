import { MultiSelect } from './MultiSelect';
import type { BranchOption } from '../../lib/branchFilter';

// Branch multi-select (card kevin-route-runs-region-filter-2026-12-19, M3),
// shared by Route Viewer, Route Builder and Linehaul (decision D3: only this
// control and useBranchFilterOptions are shared, not the whole filter bar).
// Renders nothing when the tenant switch is off or there are fewer than 2
// branches to pick from. No selection = all branches, like the other filters.

interface Props {
  /** Tenant switch RouteViewer.BranchFilter. */
  enabled: boolean;
  options: BranchOption[];
  selected: number[];
  onChange: (ids: number[]) => void;
}

export function BranchMultiSelect({ enabled, options, selected, onChange }: Props) {
  if (!enabled || options.length < 2) return null;
  return (
    <MultiSelect
      label="Branches"
      options={options.map((b) => ({ value: String(b.id), label: b.label }))}
      selected={selected.map(String)}
      onChange={(vs) => onChange(vs.map(Number))}
    />
  );
}
