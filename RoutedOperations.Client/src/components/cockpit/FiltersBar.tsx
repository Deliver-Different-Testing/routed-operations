import { TextInput, Group, Box } from '@mantine/core';
import type { JobFilters, Region, Speed } from '../../types';
import { Button } from '../common/Button';
import { MultiSelect } from '../common/MultiSelect';
import { BranchMultiSelect } from '../common/BranchMultiSelect';
import type { BranchOption } from '../../lib/branchFilter';
import classes from './FiltersBar.module.css';

interface ClientOption { id: number; label: string; }

interface Props {
  filters: JobFilters;
  regions: Region[];
  speeds: Speed[];
  clients: ClientOption[];
  ourRefs: string[];
  onChange: (patch: Partial<JobFilters>) => void;
  onRefresh: () => void;
  onSyncHd: () => void;
  /** M3: Branch control. Hidden unless the switch is on and 2+ branches. */
  branchVisible?: boolean;
  branchOptions?: BranchOption[];
  /** The branch ids in effect (saved ids still offered). */
  branchIds?: number[];
}

export function FiltersBar({
  filters, regions, speeds, clients, ourRefs, onChange, onRefresh, onSyncHd,
  branchVisible = false, branchOptions = [], branchIds = [],
}: Props) {
  return (
    <Group gap={8} px="sm" py={6} fz="xs" className={classes.c1}>
      <label className={classes.c2}>
        Date
        <TextInput
          type="date"
          size="xs"
          styles={{ input: { height: 24, minHeight: 24 } }}
          value={filters.date}
          onChange={(e) => onChange({ date: e.currentTarget.value })}
          display="inline-block"
        />
      </label>

      <BranchMultiSelect
        enabled={branchVisible}
        options={branchOptions}
        selected={branchIds}
        onChange={(ids) => onChange({ branchIds: ids })}
      />

      <MultiSelect
        label="Regions"
        options={regions.map((r) => ({ value: String(r.id), label: r.label }))}
        selected={filters.regionIds.map(String)}
        onChange={(vs) => onChange({ regionIds: vs.map(Number) })}
      />

      <MultiSelect
        label="Speeds"
        options={speeds.map((s) => ({ value: String(s.id), label: s.label }))}
        selected={filters.speeds.map(String)}
        onChange={(vs) => onChange({ speeds: vs.map(Number) })}
      />

      <MultiSelect
        label="Clients"
        options={clients.map((c) => ({ value: String(c.id), label: c.label ?? '(unnamed)' }))}
        selected={filters.clientIds.map(String)}
        onChange={(vs) => onChange({ clientIds: vs.map(Number) })}
      />

      <MultiSelect
        label="Our Ref"
        options={ourRefs.map((r) => ({ value: r, label: r }))}
        selected={filters.ourRefs}
        onChange={(vs) => onChange({ ourRefs: vs })}
      />

      <Box flex={1} />

      <Button variant="primary" size="sm" onClick={onRefresh}>Refresh</Button>
      <Button variant="secondary" size="sm" onClick={onSyncHd}>Sync EH/HD</Button>
    </Group>
  );
}

// Local MultiSelect implementation removed 2026-08-27 - it drifted from
// the shared common/MultiSelect (selectAll called options.map instead of
// filtered.map, so "Select all (visible)" selected every option regardless
// of the search filter). All four dropdowns above now use the single
// shared component that Route Viewer already uses.
