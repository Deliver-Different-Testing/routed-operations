#!/usr/bin/env node
// Tailwind ratchet gate. The per-file count of Tailwind utility tokens in
// wwwroot/app/react/**/*.tsx may only fall (scripts/tailwind-baseline.json).
//   node scripts/check-no-tailwind.mjs            check; exit 1 on any rise
//   node scripts/check-no-tailwind.mjs --update   rewrite the baseline (lower only)
// countTailwindTokens / isTailwindToken are the single source of truth for
// "what is a Tailwind token" and are reused by scripts/tw-to-mantine.
import { readdirSync, readFileSync, writeFileSync, existsSync, statSync } from 'node:fs';
import { join, relative, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SRC = join(ROOT, 'wwwroot', 'app', 'react');
const BASELINE = join(ROOT, 'scripts', 'tailwind-baseline.json');

const VARIANT =
  /^(?:(?:hover|focus|focus-visible|focus-within|active|disabled|first|last|odd|even|group-hover|group-focus|peer-hover|peer-focus|sm|md|lg|xl|2xl|dark|placeholder|file|open|aria-[a-z]+|data-\[[^\]]+\]):)+/;

const EXACT = new Set([
  'flex', 'inline-flex', 'grid', 'inline-grid', 'block', 'inline-block', 'inline', 'hidden', 'contents',
  'relative', 'absolute', 'fixed', 'sticky', 'static', 'truncate', 'uppercase', 'lowercase', 'capitalize',
  'normal-case', 'underline', 'line-through', 'no-underline', 'italic', 'not-italic', 'border', 'rounded',
  'shadow', 'outline', 'ring', 'transition', 'grow', 'shrink', 'resize', 'sr-only', 'antialiased',
  'visible', 'invisible', 'isolate', 'container', 'tabular-nums', 'outline-none',
]);

const PREFIXED = new RegExp(
  '^(?:p[xytblr]?|m[xytblr]?|gap(?:-[xy])?|space-[xy]|w|h|min-w|min-h|max-w|max-h|size|inset(?:-[xy])?|top|bottom|left|right|z|basis|order|' +
    'col(?:-span|-start|-end)?|row(?:-span|-start|-end)?|grid-cols|grid-rows|grid-flow|auto-cols|auto-rows|opacity|duration|delay|ease|leading|tracking|' +
    'text|bg|font|items|justify(?:-items|-self)?|content|self|place-(?:content|items|self)|overflow(?:-[xy])?|cursor|pointer-events|select|whitespace|break|' +
    'object|aspect|flex(?:-[a-z]+)?|float|clear|ring(?:-offset)?|outline|divide(?:-[xy])?|fill|stroke|list|align|animate|transform|scale|rotate|' +
    'translate-[xy]|skew-[xy]|origin|border(?:-[xytblr])?|rounded(?:-[a-z]{1,2})?|shadow|transition|from|via|to|line-clamp|decoration|underline-offset|' +
    'indent|accent|caret|appearance|columns|backdrop-blur|blur|brightness|table|shrink|grow)-.+$',
);

export function isTailwindToken(token) {
  let t = token.replace(VARIANT, '');
  t = t.replace(/^!/, '').replace(/^-/, '');
  if (!t) return false;
  return EXACT.has(t) || PREFIXED.test(t);
}

// s[i] is a quote or backtick; returns the index after the literal.
function skipString(s, i) {
  const q = s[i];
  i++;
  while (i < s.length) {
    const c = s[i];
    if (c === '\\') i += 2;
    else if (c === q) return i + 1;
    else if (q === '`' && c === '$' && s[i + 1] === '{') i = skipBraces(s, i + 1);
    else i++;
  }
  return i;
}

// s[i] === '{'; returns the index after the matching '}'.
function skipBraces(s, i) {
  let depth = 0;
  while (i < s.length) {
    const c = s[i];
    if (c === '"' || c === "'" || c === '`') {
      i = skipString(s, i);
      continue;
    }
    if (c === '{') depth++;
    else if (c === '}') {
      depth--;
      if (depth === 0) return i + 1;
    }
    i++;
  }
  return i;
}

// Static text of every string literal in an expression; `${...}` parts are dropped.
function literalsIn(expr) {
  const out = [];
  let i = 0;
  while (i < expr.length) {
    const c = expr[i];
    if (c === '"' || c === "'") {
      const end = skipString(expr, i);
      out.push(expr.slice(i + 1, end - 1));
      i = end;
    } else if (c === '`') {
      const end = skipString(expr, i);
      let text = '';
      let j = i + 1;
      while (j < end - 1) {
        if (expr[j] === '$' && expr[j + 1] === '{') {
          j = skipBraces(expr, j + 1);
          text += ' ';
        } else {
          text += expr[j++];
        }
      }
      out.push(text);
      i = end;
    } else i++;
  }
  return out;
}

const CLASS_ATTR = /\b[A-Za-z]*[cC]lassName\s*=\s*/g;

/** Static class strings found in className-like JSX attributes. */
export function extractClassStrings(source) {
  const out = [];
  CLASS_ATTR.lastIndex = 0;
  let m;
  while ((m = CLASS_ATTR.exec(source))) {
    const i = m.index + m[0].length;
    const c = source[i];
    if (c === '"' || c === "'") {
      const end = skipString(source, i);
      out.push(source.slice(i + 1, end - 1));
      CLASS_ATTR.lastIndex = end;
    } else if (c === '{') {
      const end = skipBraces(source, i);
      out.push(...literalsIn(source.slice(i + 1, end - 1)));
      CLASS_ATTR.lastIndex = end;
    }
  }
  return out;
}

export function countTailwindTokens(source) {
  let n = 0;
  for (const str of extractClassStrings(source)) {
    for (const tok of str.split(/\s+/)) if (tok && isTailwindToken(tok)) n++;
  }
  return n;
}

/** Errors for any tailwind package in package.json (Tailwind is removed; keep it out). */
export function tailwindDependencyErrors(pkg) {
  const errors = [];
  for (const block of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']) {
    for (const name of Object.keys(pkg[block] ?? {})) {
      if (/tailwind/i.test(name)) errors.push(`package.json ${block}: ${name} (Tailwind was removed)`);
    }
  }
  return errors;
}

/** Messages for every file whose count exceeds its baseline. */
export function evaluateBaseline(counts, baseline) {
  const failures = [];
  for (const [file, n] of Object.entries(counts)) {
    const allowed = baseline[file] ?? 0;
    if (n > allowed) failures.push(`${file}: ${n} tokens (baseline ${allowed})`);
  }
  return failures;
}

/** Next baseline from current counts; refuses to raise. `baseline` null = seed. */
export function lowerBaseline(counts, baseline) {
  const errors = [];
  const next = {};
  for (const [file, n] of Object.entries(counts)) {
    if (baseline) {
      const allowed = baseline[file] ?? 0;
      if (n > allowed) errors.push(`${file}: ${n} > baseline ${allowed}`);
    }
    if (n > 0) next[file] = n;
  }
  const sorted = Object.fromEntries(Object.entries(next).sort(([a], [b]) => a.localeCompare(b)));
  return { baseline: sorted, errors };
}

function* walk(dir) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) yield* walk(p);
    else if (/\.tsx$/.test(name) && !/\.test\.tsx$/.test(name)) yield p;
  }
}

function collectCounts() {
  const counts = {};
  for (const file of walk(SRC)) {
    const rel = relative(ROOT, file).split('\\').join('/');
    counts[rel] = countTailwindTokens(readFileSync(file, 'utf8'));
  }
  return counts;
}

function main() {
  const counts = collectCounts();
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  const baseline = existsSync(BASELINE) ? JSON.parse(readFileSync(BASELINE, 'utf8')) : null;
  if (process.argv.includes('--update')) {
    const r = lowerBaseline(counts, baseline);
    if (r.errors.length) {
      console.error('check:tailwind --update refused:\n  ' + r.errors.join('\n  '));
      process.exit(1);
    }
    writeFileSync(BASELINE, JSON.stringify(r.baseline, null, 2) + '\n');
    console.log(`tailwind baseline written: ${total} tokens in ${Object.keys(r.baseline).length} files.`);
    return;
  }
  const failures = [
    ...evaluateBaseline(counts, baseline ?? {}),
    ...tailwindDependencyErrors(JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))),
  ];
  if (failures.length) {
    console.error('Tailwind token count rose (use Mantine props / CSS modules instead):\n  ' + failures.join('\n  '));
    process.exit(1);
  }
  console.log(`check:tailwind OK: ${total} tokens (baseline-bounded).`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
