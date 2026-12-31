import { describe, expect, it } from 'vitest';
import { pickSummary, toggleAllShown } from './checkMultiSelectLogic';

describe('pickSummary', () => {
  it('shows two names then +N, and the full list for hover', () => {
    expect(pickSummary(['Regional Link', 'Chilled Linehaul', 'A', 'B', 'C'])).toEqual({
      text: 'Regional Link, Chilled Linehaul +3',
      full: 'Regional Link, Chilled Linehaul, A, B, C',
    });
    expect(pickSummary(['One']).text).toBe('One');
    expect(pickSummary([]).text).toBe('');
  });
});

describe('toggleAllShown', () => {
  const shown = [{ value: '1' }, { value: '2', disabled: true }, { value: '3' }];
  it('Select all adds only the shown rows that are not disabled, keeping picks hidden by the search', () => {
    expect(toggleAllShown(['9'], shown, true)).toEqual(['9', '1', '3']);
  });
  it('Clear drops only the shown rows and never a disabled pick', () => {
    expect(toggleAllShown(['9', '1', '2', '3'], shown, false)).toEqual(['9', '2']);
  });
});
