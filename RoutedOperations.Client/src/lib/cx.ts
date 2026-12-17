// Join CSS class names with a single space, skipping falsy entries.
// Use this instead of template literals like `${a}${cond ? b : ''}`: those
// glue two CSS-module class names into one unknown token when the separating
// space is forgotten, and neither style applies (UC 1192).
export function cx(...names: Array<string | false | null | undefined>): string {
  return names.filter(Boolean).join(' ');
}
