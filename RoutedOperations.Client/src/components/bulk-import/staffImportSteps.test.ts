import { describe, expect, it } from 'vitest';
import { hasSuburbStep } from './staffImportSteps';

describe('hasSuburbStep', () => {
  it.each(['NZ', 'nz', ' NZ '])('keeps the Fix Suburbs step for NZ (%s)', (code) => {
    expect(hasSuburbStep(code)).toBe(true);
  });

  it.each(['AU', 'US', 'au'])('skips Fix Suburbs outside NZ (%s)', (code) => {
    expect(hasSuburbStep(code)).toBe(false);
  });

  it.each([null, undefined, ''])('keeps the step when the country is unknown (%s)', (code) => {
    expect(hasSuburbStep(code)).toBe(true);
  });
});
