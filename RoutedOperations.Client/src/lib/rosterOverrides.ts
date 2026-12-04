/** Splits date overrides into upcoming (today onward, soonest first) and past (most recent first). */
export function splitOverrides<T extends { rosterDate: string | null }>(
  overrides: T[],
  todayIso: string,
): { upcoming: T[]; past: T[] } {
  const day = (o: T) => (o.rosterDate ?? '').slice(0, 10);
  const dated = overrides.filter((o) => o.rosterDate);
  return {
    upcoming: dated.filter((o) => day(o) >= todayIso).sort((a, b) => day(a).localeCompare(day(b))),
    past: dated.filter((o) => day(o) < todayIso).sort((a, b) => day(b).localeCompare(day(a))),
  };
}

/** Local calendar date as YYYY-MM-DD. */
export function localIsoDate(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
