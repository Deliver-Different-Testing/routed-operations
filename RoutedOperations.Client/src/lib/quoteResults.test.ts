import { describe, expect, it } from 'vitest';
import type { QuoteJobResult } from '../services/quoteService';
import { defaultRateAt, progressText, resultsToCsvRows, sortFailuresFirst } from './quoteResults';

const job = (id: number, over: Partial<QuoteJobResult> = {}): QuoteJobResult => ({
  quoteJobId: id, customer: 'Acme', toAddress: '1 Main St', toSuburb: 'Darwin', toPostCode: '0800',
  toContact: null, amount: 12.5, speedId: 3, error: null, pending: false, ...over,
});

describe('sortFailuresFirst', () => {
  it('puts failures first, then pending, then priced, keeping order within a group', () => {
    const jobs = [
      job(1), job(2, { error: 'No rates found', amount: null }), job(3, { pending: true, amount: null }),
      job(4), job(5, { error: 'Bad suburb', amount: null }),
    ];
    expect(sortFailuresFirst(jobs).map((j) => j.quoteJobId)).toEqual([2, 5, 3, 1, 4]);
  });
});

describe('resultsToCsvRows', () => {
  it('keeps the postcode text and writes an error column', () => {
    const rows = resultsToCsvRows([job(1), job(2, { error: 'No rates found', amount: null })], 'Car');
    expect(rows[0]).toContain('Error');
    expect(rows[1]).toEqual(['Acme', '1 Main St', 'Darwin', '0800', '', '', 'No price', 'No rates found']);
    expect(rows[2]).toEqual(['Acme', '1 Main St', 'Darwin', '0800', 'Car', '12.50', 'Priced', null]);
  });

  it('can export failures only', () => {
    const rows = resultsToCsvRows([job(1), job(2, { error: 'x', amount: null })], 'Car', true);
    expect(rows).toHaveLength(2);
    expect(rows[1][7]).toBe('x');
  });
});

describe('resultsToCsvRows', () => {
  it('keeps uploaded text from running as a spreadsheet formula', () => {
    const rows = resultsToCsvRows([job(1, { customer: '=HYPERLINK("http://x","y")', toAddress: '-1 Main St', toSuburb: '@x' })], 'Same day');
    expect(rows[1].slice(0, 3)).toEqual(["'=HYPERLINK(\"http://x\",\"y\")", "'-1 Main St", "'@x"]);
    expect(rows[1][3]).toBe('0800');
  });
});

describe('progressText', () => {
  it('reports progress while pending and a result line when done', () => {
    const base = { total: 10, priced: 0, failed: 0, pending: 4, totalAmount: 0, averageAmount: 0, running: 4 };
    expect(progressText(base)).toBe('Pricing 6 of 10 jobs');
    expect(progressText({ ...base, running: 0 })).toBe('4 of 10 jobs not priced yet');
    expect(progressText({ ...base, running: 0, pending: 0, priced: 8, failed: 2 })).toBe('Finished: 8 priced, 2 with no price');
  });
});

describe('defaultRateAt', () => {
  it('is the next day at 09:00', () => {
    expect(defaultRateAt(new Date(2026, 11, 8, 15, 30))).toBe('2026-12-09T09:00');
  });
  it('skips the weekend', () => {
    expect(defaultRateAt(new Date(2026, 11, 4, 10, 0))).toBe('2026-12-07T09:00'); // Fri 4 Dec -> Mon 7 Dec
  });
});
