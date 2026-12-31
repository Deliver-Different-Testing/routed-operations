// TypeScript port of Core/Application/Utilities/WildcardMatcher.cs (Matches,
// HasWildcard, IsMatchAll). The Schedules list runs the C# version on the
// server; Bundles, Zone groups and Recurring routes run this one in the browser
// so `*` means the same thing on all four lists.
//
// Without `*` the needle is a case-insensitive contains (the old search);
// anyFieldMatches splits a multi-word query into words first.
// With `*` the needle is split on `*` (empty pieces dropped) and every piece
// must appear, case-insensitive and literal, in order, unanchored.

export const WILDCARD = '*';

export function hasWildcard(needle: string | null | undefined): boolean {
  return needle != null && needle.includes(WILDCARD);
}

/** Blank or only `*` (after trim): no search at all. */
export function isMatchAll(needle: string | null | undefined): boolean {
  if (needle == null) return true;
  const t = needle.trim();
  return t === '' || [...t].every((c) => c === WILDCARD);
}

export function wildcardMatches(text: string | null | undefined, needle: string): boolean {
  if (text == null) return false;
  const hay = text.toLowerCase();
  const n = needle.toLowerCase();
  if (!hasWildcard(n)) return hay.includes(n);
  let at = 0;
  for (const piece of n.split(WILDCARD)) {
    if (piece === '') continue;
    const found = hay.indexOf(piece, at);
    if (found < 0) return false;
    at = found + piece.length;
  }
  return true;
}

/** The list search rule. Without `*` the query is split on whitespace and
 *  every word must be found in some field (words may hit different fields).
 *  With `*` the whole query is one pattern matched against each field.
 *  A match-all query passes every row. */
export function anyFieldMatches(fields: ReadonlyArray<string | null | undefined>, needle: string): boolean {
  if (isMatchAll(needle)) return true;
  const q = needle.trim();
  if (hasWildcard(q)) return fields.some((f) => wildcardMatches(f, q));
  return q.split(/\s+/).every((w) => fields.some((f) => wildcardMatches(f, w)));
}
