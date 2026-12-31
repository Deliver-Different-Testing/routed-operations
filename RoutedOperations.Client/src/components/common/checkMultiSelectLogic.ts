// Pure helpers for CheckMultiSelect, kept apart so they are unit tested.

/** "A, B +3" for the picks, plus the full list for the hover title. */
export function pickSummary(labels: string[], shown = 2): { text: string; full: string } {
  const head = labels.slice(0, shown).join(', ');
  const more = labels.length - Math.min(shown, labels.length);
  return { text: more > 0 ? `${head} +${more}` : head, full: labels.join(', ') };
}

/** Select all (on = true) or Clear (on = false) over the rows the search
 *  shows. Disabled rows are never added or removed; picks outside the
 *  shown rows are kept. Order: existing picks first, new ones after. */
export function toggleAllShown(
  value: string[],
  shown: ReadonlyArray<{ value: string; disabled?: boolean }>,
  on: boolean,
): string[] {
  const target = shown.filter((o) => !o.disabled).map((o) => o.value);
  if (on) return [...value, ...target.filter((v) => !value.includes(v))];
  const drop = new Set(target);
  return value.filter((v) => !drop.has(v));
}
