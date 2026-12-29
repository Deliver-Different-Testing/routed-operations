import { useState } from 'react';
import { Alert, Box, Group, Radio, Stack, Text } from '@mantine/core';
import { Button } from '../common/Button';
import type { DuplicateDayRow, DuplicateDayRowConflict, DuplicateDayRowSet } from '../../services/scheduleService';

// UC #1206 retest (D3 / D5). Shown when a save was refused because some
// weekdays have several live rows that book differently. The operator picks ONE
// whole set; the form is then reloaded from that set, because Save writes
// the form's one set of legs, zones and settings onto every day. Nothing is
// preselected. A set that does not cover every day is listed with the reason
// and cannot be picked. When the rows of a set differ only in per-day fields
// (start, end, cutoff, collection end, pickup mode) the choice is per weekday.

const DAY_NAMES = ['', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

function lastJob(date: string | null): string {
  return date ? `last job ${date.slice(0, 10)}` : 'no jobs';
}

/** One entry per different row of a set on one day. Rows of the same set with
 *  the same per-day fields are copies: the first stands for all of them, and
 *  the save merges the rest. */
function choicesOn(set: DuplicateDayRowSet, day: number): DuplicateDayRow[][] {
  const byFields = new Map<string, DuplicateDayRow[]>();
  for (const r of set.rows.filter((x) => x.dayOfWeek === day)) {
    const key = JSON.stringify(r.dayDifferences);
    byFields.set(key, [...(byFields.get(key) ?? []), r]);
  }
  return [...byFields.values()];
}

function latestJob(rows: DuplicateDayRow[]): string | null {
  const dates = rows.map((r) => r.lastJobDate).filter((d): d is string => d != null).sort();
  return dates[dates.length - 1] ?? null;
}

export interface DuplicateRowPickerProps {
  conflict: DuplicateDayRowConflict;
  /** The form has edits that loading a set would replace. */
  formDirty: boolean;
  onLoad: (set: DuplicateDayRowSet, rowIds: number[]) => void;
}

export function DuplicateRowPicker({ conflict, formDirty, onLoad }: DuplicateRowPickerProps) {
  const [setNumber, setSetNumber] = useState<number | null>(conflict.pickPerDay ? conflict.sets[0]?.setNumber ?? null : null);
  const [dayPick, setDayPick] = useState<Record<number, number>>({});
  const [confirming, setConfirming] = useState(false);

  const chosen = conflict.sets.find((s) => s.setNumber === setNumber) ?? null;
  const setDays = chosen ? [...new Set(chosen.rows.map((r) => r.dayOfWeek))].sort((a, b) => a - b) : [];
  const perDay = chosen ? setDays.filter((d) => choicesOn(chosen, d).length > 1) : [];
  const rowIds = chosen
    ? setDays.map((d) => {
        const choices = choicesOn(chosen, d);
        return choices.length === 1 ? choices[0][0].id : dayPick[d];
      })
    : [];
  const complete = chosen != null && chosen.coversAllDays && rowIds.every((id) => id != null);
  // The other rows were removed after the operator picked: one set is left.
  const resolved = conflict.conflictDays.length === 0;
  // One row per day is left but the days differ, so no set can be loaded.
  const nothingToLoad = resolved && !conflict.sets.some((s) => s.coversAllDays);
  const days = conflict.conflictDays.map((d) => DAY_NAMES[d]).join(', ');

  const load = () => {
    if (!chosen || !complete) return;
    if (formDirty && !confirming) { setConfirming(true); return; }
    onLoad(chosen, rowIds as number[]);
  };

  return (
    <Alert color="yellow" title={resolved ? 'The rows on this schedule changed' : 'Choose which rows this schedule keeps'} mb="md" data-testid="dup-row-picker">
      <Stack gap={8}>
        <Text fz="sm">
          {nothingToLoad ? 'They no longer conflict. Close this schedule and open it again to edit the current rows.'
            : resolved ? 'They no longer conflict. Press Load to reload the form from the current rows, then Save.' : (
            <>
              {days} {conflict.conflictDays.length === 1 ? 'has' : 'have'} more than one row, and they book differently.
              {conflict.pickPerDay
                ? ' They differ only in their times, so pick the row to keep for each day.'
                : ' Pick the set to keep. The form reloads from it; press Save to keep it and drop the other rows.'}
            </>
          )}
        </Text>
        {!conflict.pickPerDay && !nothingToLoad && (
          <Radio.Group value={setNumber != null ? String(setNumber) : null}
            onChange={(v) => { setSetNumber(Number(v)); setDayPick({}); setConfirming(false); }}>
            <Stack gap={6}>
              {conflict.sets.map((s) => (
                <Box key={s.setNumber} data-testid={`dup-set-${s.setNumber}`}>
                  <Radio value={String(s.setNumber)} disabled={!s.coversAllDays}
                    label={`Set ${s.setNumber}: rows ${s.rows.map((r) => `${r.id} (${DAY_NAMES[r.dayOfWeek].slice(0, 3)}, ${lastJob(r.lastJobDate)})`).join(', ')}`}
                    data-testid={`dup-set-radio-${s.setNumber}`} />
                  {s.differences.length > 0 && (
                    <Text fz="xs" ml={28}>
                      {s.differences.map((d) => `${d.field}: ${d.value}`).join('; ')}
                    </Text>
                  )}
                  {s.notPickableReason && (
                    <Text fz="xs" ml={28} c="red" data-testid={`dup-set-reason-${s.setNumber}`}>{s.notPickableReason}</Text>
                  )}
                </Box>
              ))}
            </Stack>
          </Radio.Group>
        )}
        {chosen && perDay.map((d) => (
          <Radio.Group key={d} label={DAY_NAMES[d]}
            value={dayPick[d] != null ? String(dayPick[d]) : null}
            onChange={(v) => { setDayPick((p) => ({ ...p, [d]: Number(v) })); setConfirming(false); }}>
            <Group gap={12}>
              {choicesOn(chosen, d).map((rows) => (
                <Radio key={rows[0].id} value={String(rows[0].id)} data-testid={`dup-day-${d}-row-${rows[0].id}`}
                  label={`Row ${rows.map((r) => r.id).join(' / ')}: ${rows[0].dayDifferences.map((f) => `${f.field} ${f.value}`).join(', ') || 'same times'} (${lastJob(latestJob(rows))})`} />
              ))}
            </Group>
          </Radio.Group>
        ))}
        {confirming && (
          <Text fz="xs" c="red" data-testid="dup-row-picker-confirm">
            Your unsaved changes on this form will be replaced by the chosen rows.
          </Text>
        )}
        {!nothingToLoad && (
          <Group justify="flex-end">
            <Button variant="primary" size="sm" type="button" onClick={load} disabled={!complete}
              data-testid="dup-row-picker-load">
              {confirming ? 'Load again, replacing my changes' : 'Load'}
            </Button>
          </Group>
        )}
      </Stack>
    </Alert>
  );
}
