import { describe, expect, it } from 'vitest';
import { seedDaysFromDto } from './ScheduleDetailModal';
import type { ScheduleGroup } from '../../services/scheduleService';

// UC #1206 (b) F3. A weekday with two live rows must seed from the first row
// the server returns (it orders by DayOfWeek then id, so the lowest id), not
// the last: the row the screen shows is the id the save sends.
const row = (id: number, dayOfWeek: number, startTime: string) => ({
  id, dayOfWeek, startTime, endTime: '17:00', cutoffDay: null, cutoffTime: null,
}) as unknown as ScheduleGroup['dayWindows'][number];

describe('seedDaysFromDto', () => {
  it('keeps the first row per weekday', () => {
    const days = seedDaysFromDto([row(7361, 4, '08:00'), row(7614, 4, '08:00'), row(10, 1, '09:00')]);
    expect(days[3].id).toBe(7361);
    expect(days[0].id).toBe(10);
    expect(days[1].enabled).toBe(false);
  });

  // A row with no window times comes back as null. The time inputs need a
  // string, so null must seed as blank, not reach the input as null.
  it('seeds null start and end times as blank', () => {
    const r = { ...row(5, 2, '08:00'), startTime: null, endTime: null } as unknown as ScheduleGroup['dayWindows'][number];
    const days = seedDaysFromDto([r]);
    expect(days[1].startTime).toBe('');
    expect(days[1].endTime).toBe('');
  });
});
