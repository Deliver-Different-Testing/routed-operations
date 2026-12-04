import type { QuoteJobResult, QuoteResultsSummary } from '../services/quoteService';

/** Failed rows first so they are seen, then pending, then priced; stable within each group. */
export function sortFailuresFirst(jobs: QuoteJobResult[]): QuoteJobResult[] {
  const rank = (j: QuoteJobResult) => (j.error ? 0 : j.pending ? 1 : 2);
  return jobs
    .map((j, i) => ({ j, i }))
    .sort((a, b) => rank(a.j) - rank(b.j) || a.i - b.i)
    .map((x) => x.j);
}

const HEADER = ['Customer', 'To address', 'To suburb', 'To postcode', 'Service', 'Price', 'Status', 'Error'];

/**
 * Uploaded text comes back out in the export, so a cell like =HYPERLINK(...) would run as a
 * formula when the file is opened in Excel. Prefix those cells with a quote so they stay text.
 */
export function safeCell(v: string | null): string | null {
  return v != null && /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
}

/** Rows for downloadCsv: every row with an error column, or only the failures. */
export function resultsToCsvRows(
  jobs: QuoteJobResult[],
  speedName: string,
  failuresOnly = false,
): (string | number | null)[][] {
  const status = (j: QuoteJobResult) => (j.error ? 'No price' : j.pending ? 'Pending' : 'Priced');
  const body = sortFailuresFirst(jobs)
    .filter((j) => !failuresOnly || j.error)
    .map((j) => [
      safeCell(j.customer), safeCell(j.toAddress), safeCell(j.toSuburb), safeCell(j.toPostCode),
      j.amount != null ? safeCell(speedName) : '',
      j.amount != null ? j.amount.toFixed(2) : '',
      status(j),
      safeCell(j.error),
    ]);
  return [HEADER, ...body];
}

/** One summary sentence for the screen-reader status region (no per-row announcements). */
export function progressText(s: QuoteResultsSummary): string {
  const done = s.total - s.pending;
  if (s.running > 0) return `Pricing ${done} of ${s.total} jobs`;
  if (s.pending > 0) return `${s.pending} of ${s.total} jobs not priced yet`;
  return `Finished: ${s.priced} priced, ${s.failed} with no price`;
}

/** Next weekday at 09:00 as a datetime-local value (YYYY-MM-DDTHH:mm). */
export function defaultRateAt(now: Date): string {
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 9, 0, 0);
  while (d.getDay() === 0 || d.getDay() === 6) d.setDate(d.getDate() + 1);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}
