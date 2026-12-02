// convertSource: rewrite static Tailwind className strings on JSX elements into Mantine props.
// Only text ranges of edited elements change; everything else in the file is untouched.
// Anything without a safe mapping stays in className (with a TODO(tw) marker) and is reported.
import { parse } from '@babel/parser';
import { mapToken, tokenKey } from './mapping.mjs';
import { isTailwindToken } from '../check-no-tailwind.mjs';

const MARKER = '/* TODO(tw) */';
const MARKER_BEFORE = /\/\*\s*TODO\(tw\)\s*\*\/\s*$/;

// Mantine style props valid on every Mantine component (Box-derived).
const UNIVERSAL = new Set([
  'm', 'mx', 'my', 'mt', 'mb', 'ml', 'mr', 'p', 'px', 'py', 'pt', 'pb', 'pl', 'pr',
  'w', 'h', 'miw', 'mih', 'maw', 'mah', 'fz', 'fw', 'lh', 'ta', 'tt', 'td', 'fs', 'c', 'bg', 'bd', 'bdrs',
  'display', 'flex', 'pos', 'top', 'right', 'bottom', 'left', 'inset', 'opacity',
]);
const FLEX_PROPS = new Set(['gap', 'align', 'justify']);
const STRUCTURAL = new Set(['display', 'direction', 'wrap', 'align', 'justify', 'cols']);
const TW_BREAKPOINT_TO_MANTINE = { sm: 'xs', md: 'sm', lg: 'md' };
const RESPONSIVE_COLS = /^(sm|md|lg):grid-cols-(\d+)$/;

function allowedProps(comp) {
  const s = new Set(UNIVERSAL);
  if (comp === 'Group' || comp === 'Stack') FLEX_PROPS.forEach((p) => s.add(p));
  if (comp === 'Flex') [...FLEX_PROPS, 'columnGap', 'rowGap', 'direction', 'wrap'].forEach((p) => s.add(p));
  if (comp === 'Text') s.add('truncate');
  if (comp === 'Paper' || comp === 'Card') s.add('shadow');
  if (comp === 'SimpleGrid') ['cols', 'spacing', 'verticalSpacing'].forEach((p) => s.add(p));
  return s;
}

function walk(node, visit) {
  if (!node || typeof node.type !== 'string') return;
  visit(node);
  for (const key of Object.keys(node)) {
    if (key === 'loc' || key === 'leadingComments' || key === 'trailingComments' || key === 'innerComments') continue;
    const v = node[key];
    if (Array.isArray(v)) v.forEach((c) => walk(c, visit));
    else if (v && typeof v === 'object') walk(v, visit);
  }
}

function staticClassString(attr) {
  const v = attr.value;
  if (!v) return null;
  if (v.type === 'StringLiteral') return v.value;
  if (v.type === 'JSXExpressionContainer') {
    const e = v.expression;
    if (e.type === 'StringLiteral') return e.value;
    if (e.type === 'TemplateLiteral' && e.expressions.length === 0) return e.quasis[0].value.cooked;
  }
  return null;
}

function formatProp([name, value]) {
  if (value === true) return name;
  if (typeof value === 'number') return `${name}={${value}}`;
  if (typeof value === 'object') return `${name}={${value.raw}}`;
  return `${name}="${value}"`;
}

/** Decide the component and props for one element's Tailwind tokens. */
function plan(tag, tokens, attrNames, mantineNames) {
  const tw = tokens.filter(isTailwindToken);
  const others = tokens.filter((t) => !isTailwindToken(t));
  const leftover = [];
  const consumed = [];
  let mapped = [];
  const responsive = {};
  const responsiveToks = [];

  for (const tok of tw) {
    const rm = tok.match(RESPONSIVE_COLS);
    if (rm) {
      responsive[TW_BREAKPOINT_TO_MANTINE[rm[1]]] = Number(rm[2]);
      responsiveToks.push(tok);
      continue;
    }
    const r = mapToken(tok);
    if (r.prop) mapped.push({ tok, name: r.prop[0], value: r.prop[1] });
    else leftover.push(tok);
  }

  // Variant tokens keep their class; an inline style prop on the same property would beat it.
  const variantKeys = new Set(leftover.filter((t) => t.includes(':')).map(tokenKey).filter(Boolean));
  const structuralBlocked = [...variantKeys].some((k) => STRUCTURAL.has(k)) || Object.keys(responsive).length > 0 && variantKeys.has('cols');
  const demote = (pred) => {
    mapped = mapped.filter((m) => (pred(m) ? (leftover.push(m.tok), false) : true));
  };
  demote((m) => variantKeys.has(m.name));
  if (structuralBlocked) demote((m) => STRUCTURAL.has(m.name));

  // bare `border` merges with one border colour token; a colour alone is left (it draws nothing without a width)
  const borderIdx = mapped.findIndex((m) => m.tok === 'border');
  const colourToks = mapped.filter((m) => m.name === 'bd' && m.tok !== 'border');
  if (borderIdx >= 0 && colourToks.length) {
    mapped[borderIdx].value = colourToks[colourToks.length - 1].value;
    colourToks.forEach((c) => {
      consumed.push(c.tok);
      mapped.splice(mapped.indexOf(c), 1);
    });
  } else {
    demote((m) => m.name === 'bd' && m.tok !== 'border');
  }

  // explicit props win; duplicates within the element keep the first
  const seen = new Set(attrNames);
  demote((m) => {
    if (seen.has(m.name)) return true;
    seen.add(m.name);
    return false;
  });

  const has = (n) => mapped.find((m) => m.name === n);
  const take = (n) => {
    const m = has(n);
    if (m) {
      mapped.splice(mapped.indexOf(m), 1);
      consumed.push(m.tok);
    }
    return m?.value;
  };

  let comp = tag;
  let rename = null;
  let extra = [];
  const isMantine = mantineNames.has(tag);
  if (!isMantine) {
    if (tag === 'div') {
      const display = has('display')?.value;
      if (!structuralBlocked && display === 'grid' && (has('cols') || Object.keys(responsive).length)) {
        rename = comp = 'SimpleGrid';
      } else if (!structuralBlocked && display === 'flex') {
        const dir = has('direction')?.value;
        rename = comp = dir === 'column' ? 'Stack' : 'Group';
      } else rename = comp = 'Box';
    } else if (tag === 'span' || tag === 'p') {
      rename = comp = 'Text';
      extra = [['component', tag]];
    }
  }

  // responsive columns are only expressible as SimpleGrid cols; otherwise they stay as classes
  if (rename === 'SimpleGrid') consumed.push(...responsiveToks);
  else leftover.push(...responsiveToks);

  const supported = rename || isMantine;
  if (!supported) {
    return { rename: null, props: [], consumed: [], leftover: tw, others, comp: tag };
  }

  // Group/Stack/SimpleGrid default to different flex/grid behaviour than Tailwind, so the
  // defaults are made explicit. Only done when we create the component, never on an existing one.
  let props = [];
  if (rename === 'Group' || rename === 'Stack') {
    take('display');
    take('direction');
    const wrap = rename === 'Group' ? take('wrap') : undefined;
    const gap = take('gap');
    const align = take('align');
    const justify = take('justify');
    props.push(['gap', gap ?? 0]);
    const finalAlign = align ?? 'stretch';
    if (finalAlign !== (rename === 'Group' ? 'center' : 'stretch')) props.push(['align', finalAlign]);
    if (justify && justify !== 'flex-start') props.push(['justify', justify]);
    if (rename === 'Group' && wrap !== 'wrap') props.push(['wrap', 'nowrap']);
  } else if (rename === 'SimpleGrid') {
    take('display');
    const base = take('cols');
    const gap = take('gap');
    const hasResp = Object.keys(responsive).length > 0;
    const entries = ['base: ' + (base ?? 1), ...Object.entries(responsive).map(([k, v]) => k + ': ' + v)];
    props.push(['cols', hasResp ? { raw: '{ ' + entries.join(', ') + ' }' } : base]);
    props.push(['spacing', gap ?? 0]);
  }

  const allowed = allowedProps(comp);
  const rest = [];
  for (const m of mapped) {
    if (allowed.has(m.name)) {
      rest.push([m.name, m.value]);
      consumed.push(m.tok);
    } else leftover.push(m.tok);
  }
  props = [...extra, ...props, ...rest];
  return { rename, props, consumed, leftover, others, comp };
}

export function convertSource(source, filename) {
  const report = { converted: 0, unmapped: [], dynamic: 0 };
  if (!/\.[jt]sx$/.test(filename)) return { output: source, report };

  let ast;
  try {
    ast = parse(source, { sourceType: 'module', plugins: ['jsx', 'typescript'] });
  } catch (e) {
    throw new Error(`${filename}: ${e.message}`);
  }

  const mantineNames = new Set();
  let mantineImport = null;
  let lastImportEnd = 0;
  for (const n of ast.program.body) {
    if (n.type !== 'ImportDeclaration') continue;
    lastImportEnd = n.end;
    if (n.source.value === '@mantine/core' && n.importKind !== 'type') {
      n.specifiers.forEach((s) => s.type === 'ImportSpecifier' && s.importKind !== 'type' && mantineNames.add(s.local.name));
      if (n.specifiers.length && n.specifiers.every((s) => s.type === 'ImportSpecifier')) mantineImport = n;
    }
  }

  const edits = [];
  const needed = new Set();

  walk(ast.program, (node) => {
    if (node.type !== 'JSXElement') return;
    const opening = node.openingElement;
    if (opening.name.type !== 'JSXIdentifier') return;
    const attr = opening.attributes.find((a) => a.type === 'JSXAttribute' && a.name.name === 'className');
    if (!attr) return;
    const str = staticClassString(attr);
    if (str === null) {
      report.dynamic++;
      return;
    }
    const tokens = str.split(/\s+/).filter(Boolean);
    if (!tokens.length) return;

    const attrNames = new Set(opening.attributes.filter((a) => a.type === 'JSXAttribute').map((a) => a.name.name));
    const p = plan(opening.name.name, tokens, attrNames, mantineNames);
    report.converted += p.consumed.length;
    report.unmapped.push(...p.leftover);

    const remaining = [...p.others, ...p.leftover];
    // keep original token order in the remaining className
    const order = new Map(tokens.map((t, i) => [t, i]));
    remaining.sort((a, b) => order.get(a) - order.get(b));

    const before = source.slice(Math.max(0, attr.start - 40), attr.start);
    const mk = before.match(MARKER_BEFORE);
    const markerLen = mk ? mk[0].length : 0;
    const needMarker = p.leftover.length > 0;

    if (!p.props.length && !p.rename && !p.consumed.length && ((needMarker && mk) || !needMarker)) return;

    const parts = p.props.map(formatProp);
    if (needMarker) parts.push(MARKER);
    if (remaining.length) parts.push(`className="${remaining.join(' ')}"`);

    let start = attr.start - markerLen;
    let text = parts.join(' ');
    if (!text) {
      // drop the attribute and the whitespace before it
      while (start > 0 && /\s/.test(source[start - 1])) start--;
    }
    edits.push({ start, end: attr.end, text });

    if (p.rename) {
      edits.push({ start: opening.name.start, end: opening.name.end, text: p.rename });
      if (node.closingElement) edits.push({ start: node.closingElement.name.start, end: node.closingElement.name.end, text: p.rename });
      if (!mantineNames.has(p.rename)) needed.add(p.rename);
    }
  });

  if (!edits.length) return { output: source, report };

  const nl = source.includes('\r\n') ? '\r\n' : '\n';
  if (needed.size) {
    const names = [...needed];
    if (mantineImport) {
      const last = mantineImport.specifiers[mantineImport.specifiers.length - 1];
      edits.push({ start: last.end, end: last.end, text: names.map((n) => `, ${n}`).join('') });
    } else {
      const line = `import { ${names.join(', ')} } from '@mantine/core';`;
      edits.push(
        lastImportEnd
          ? { start: lastImportEnd, end: lastImportEnd, text: nl + line }
          : { start: 0, end: 0, text: line + nl },
      );
    }
  }

  edits.sort((a, b) => b.start - a.start || b.end - a.end);
  let output = source;
  for (const e of edits) output = output.slice(0, e.start) + e.text + output.slice(e.end);
  return { output, report };
}
