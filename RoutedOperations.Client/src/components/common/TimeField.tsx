// 24-hour Hour:Minute picker that emits "HH:mm" (or "" when cleared).
//
// Replaces the native <TextInput type="time" size="sm" />, whose AM/PM segment is a silent trap:
// when a user fills hour+minute but leaves AM/PM blank, the control's value is
// "" (an incomplete time isn't valid), so an optional field saves null without
// any warning. Two explicit selects in 24-hour form remove AM/PM entirely and
// can never produce a half-entered time; picking either part auto-completes the
// other to "00", and a value only clears when both go back to blank.
import { Group, NativeSelect, Text, TextInput } from '@mantine/core';

const HOURS =Array.from({ length: 24 }, (_, i) => String(i).padStart(2, '0'));
const MINUTE_STEP = 5;

function minuteOptions(current: string): string[] {
  const base = Array.from({ length: 60 / MINUTE_STEP }, (_, i) => String(i * MINUTE_STEP).padStart(2, '0'));
  if (current && !base.includes(current)) return [...base, current].sort();
  return base;
}

export function TimeField({
  value,
  onChange,
  ariaLabel,
}: {
  value: string;
  onChange: (next: string) => void;
  ariaLabel?: string;
}) {
  const [hh, mm] = value.includes(':') ? value.split(':') : ['', ''];

  const apply = (h: string, m: string) => {
    if (!h && !m) { onChange(''); return; }
    onChange(`${h || '00'}:${m || '00'}`);
  };

  return (
    // Native selects (not Mantine's Select) so the value is always one of the listed options.
    <Group gap={6} wrap="nowrap" aria-label={ariaLabel}>
      <NativeSelect
        w={80}
        value={hh}
        onChange={(e) => apply(e.currentTarget.value, mm)}
        aria-label={ariaLabel ? `${ariaLabel} hour` : 'Hour'}
        data={[{ value: '', label: 'HH' }, ...HOURS]}
      />
      <Text c="dimmed">:</Text>
      <NativeSelect
        w={80}
        value={mm}
        onChange={(e) => apply(hh, e.currentTarget.value)}
        aria-label={ariaLabel ? `${ariaLabel} minute` : 'Minute'}
        data={[{ value: '', label: 'MM' }, ...minuteOptions(mm)]}
      />
      <Text fz="xs" c="dimmed">24h</Text>
    </Group>
  );
}
