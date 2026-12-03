import { SegmentedControl } from '@mantine/core';

interface SegmentedToggleProps<K extends string> {
  options: { value: K; label: string }[];
  value: K;
  onChange: (value: K) => void;
  size?: 'xs' | 'sm' | 'md';
  fullWidth?: boolean;
}

/**
 * Single-select segmented choice (despatchweb SegmentedToggle). The tray is the
 * page tonal tier and the selected segment is a raised surface, in light and dark.
 */
export function SegmentedToggle<K extends string>({ options, value, onChange, size = 'sm', fullWidth }: SegmentedToggleProps<K>) {
  return (
    <SegmentedControl
      data={options}
      value={value}
      onChange={(v) => onChange(v as K)}
      size={size}
      fullWidth={fullWidth}
      radius="sm"
      withItemsBorders={false}
      styles={{
        root: { backgroundColor: 'var(--dd-surface)', border: '1px solid var(--dd-outline-variant)' },
        indicator: { backgroundColor: 'var(--dd-surface-container-high)', boxShadow: 'var(--mantine-shadow-sm)' },
        label: { fontWeight: 500 },
      }}
    />
  );
}
