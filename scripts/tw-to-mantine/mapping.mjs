// Table-driven Tailwind token -> Mantine mapping.
// mapToken(token) returns exactly one of:
//   { prop: [name, value] }  a Mantine style/layout prop (value is string | number | true)
//   { css: string }          a CSS declaration or rule for a CSS module (not a prop)
//   { unmapped: true }       no safe mapping (pill rule, palette hues, sibling selectors, arbitrary values)
// Decisions that deviate from a naive scale are explained inline.

const KEYLINE = '1px solid var(--dd-outline-variant)';

// Mantine default spacing is xs=10 sm=12 md=16 lg=20 xl=32 px (the app theme does not override it),
// so only an exact px match becomes a token; everything else stays a number (px, auto-converted to rem).
const SPACING_TOKENS = { 10: 'xs', 12: 'sm', 16: 'md', 20: 'lg', 32: 'xl' };

function scaleToPx(n) {
  if (n === 'px') return 1;
  if (/^\d+(\.\d+)?$/.test(n)) return Number(n) * 4;
  return null;
}

function spacing(n, negative = false) {
  const px = scaleToPx(n);
  if (px === null) return null;
  if (negative) return px === 0 ? 0 : -px;
  return SPACING_TOKENS[px] ?? px;
}

const SIDE_PROP = { '': '', x: 'x', y: 'y', t: 't', b: 'b', l: 'l', r: 'r' };
const FONT_SIZE = { xs: 'xs', sm: 'sm', base: 'md', lg: 'lg', xl: 'xl' };
const FONT_WEIGHT = { light: 300, normal: 400, medium: 500, semibold: 600, bold: 700 };
const LEADING = { none: 1, tight: 1.25, snug: 1.375, normal: 1.5, relaxed: 1.625, loose: 2 };
const TEXT_ALIGN = { left: 'left', center: 'center', right: 'right', justify: 'justify' };
const ALIGN = { start: 'flex-start', end: 'flex-end', center: 'center', baseline: 'baseline', stretch: 'stretch' };
const JUSTIFY = {
  start: 'flex-start',
  end: 'flex-end',
  center: 'center',
  between: 'space-between',
  around: 'space-around',
  evenly: 'space-evenly',
};
const MAX_W = {
  xs: '20rem', sm: '24rem', md: '28rem', lg: '32rem', xl: '36rem', '2xl': '42rem', '3xl': '48rem',
  '4xl': '56rem', '5xl': '64rem', '6xl': '72rem', '7xl': '80rem', full: '100%', none: 'none',
};
const STATUS_HUE = { error: 'red', warning: 'orange', success: 'green' };
const SURFACE = {
  white: 'var(--dd-surface-container)',
  light: 'var(--dd-surface)',
  cream: 'var(--dd-surface)',
};
const DISPLAY = {
  flex: 'flex', 'inline-flex': 'inline-flex', grid: 'grid', 'inline-grid': 'inline-grid',
  block: 'block', 'inline-block': 'inline-block', inline: 'inline', hidden: 'none', contents: 'contents',
};
const POSITION = ['relative', 'absolute', 'fixed', 'sticky', 'static'];

const SIMPLE_CSS = {
  'cursor-pointer': 'cursor: pointer',
  'cursor-default': 'cursor: default',
  'cursor-not-allowed': 'cursor: not-allowed',
  'cursor-grab': 'cursor: grab',
  'cursor-move': 'cursor: move',
  'overflow-hidden': 'overflow: hidden',
  'overflow-auto': 'overflow: auto',
  'overflow-visible': 'overflow: visible',
  'overflow-scroll': 'overflow: scroll',
  'overflow-x-auto': 'overflow-x: auto',
  'overflow-y-auto': 'overflow-y: auto',
  'overflow-x-hidden': 'overflow-x: hidden',
  'overflow-y-hidden': 'overflow-y: hidden',
  'shrink-0': 'flex-shrink: 0',
  shrink: 'flex-shrink: 1',
  grow: 'flex-grow: 1',
  'grow-0': 'flex-grow: 0',
  'whitespace-nowrap': 'white-space: nowrap',
  'whitespace-pre-wrap': 'white-space: pre-wrap',
  'pointer-events-none': 'pointer-events: none',
  'pointer-events-auto': 'pointer-events: auto',
  'select-none': 'user-select: none',
  'outline-none': 'outline: none',
  'border-t': `border-top: ${KEYLINE}`,
  'border-b': `border-bottom: ${KEYLINE}`,
  'border-l': `border-left: ${KEYLINE}`,
  'border-r': `border-right: ${KEYLINE}`,
};

const PROP_CSS = {
  m: 'margin', mx: 'margin-inline', my: 'margin-block', mt: 'margin-top', mb: 'margin-bottom', ml: 'margin-left', mr: 'margin-right',
  p: 'padding', px: 'padding-inline', py: 'padding-block', pt: 'padding-top', pb: 'padding-bottom', pl: 'padding-left', pr: 'padding-right',
  gap: 'gap', columnGap: 'column-gap', rowGap: 'row-gap',
  w: 'width', h: 'height', miw: 'min-width', mih: 'min-height', maw: 'max-width', mah: 'max-height',
  fz: 'font-size', fw: 'font-weight', lh: 'line-height', ta: 'text-align', tt: 'text-transform', td: 'text-decoration', fs: 'font-style',
  c: 'color', bg: 'background-color', bd: 'border', bdrs: 'border-radius', display: 'display', flex: 'flex', pos: 'position',
  top: 'top', right: 'right', bottom: 'bottom', left: 'left', inset: 'inset', opacity: 'opacity',
  align: 'align-items', justify: 'justify-content', direction: 'flex-direction', wrap: 'flex-wrap',
};
const SPACING_PROPS = new Set(['m', 'mx', 'my', 'mt', 'mb', 'ml', 'mr', 'p', 'px', 'py', 'pt', 'pb', 'pl', 'pr', 'gap', 'columnGap', 'rowGap']);

function cssValue(prop, value) {
  if (typeof value === 'number') return value === 0 ? '0' : prop === 'fw' || prop === 'lh' || prop === 'opacity' || prop === 'flex' ? String(value) : `${value}px`;
  if (SPACING_PROPS.has(prop) && /^(xs|sm|md|lg|xl)$/.test(value)) return `var(--mantine-spacing-${value})`;
  if (prop === 'fz') return `var(--mantine-font-size-${value})`;
  if (prop === 'bdrs' && /^(xs|sm|md|lg|xl)$/.test(value)) return `var(--mantine-radius-${value})`;
  if (prop === 'c' && value === 'dimmed') return 'var(--mantine-color-dimmed)';
  return String(value);
}

function propDecl(name, value) {
  const css = PROP_CSS[name];
  if (!css || value === true) return null;
  return `${css}: ${cssValue(name, value)}`;
}

const VARIANT_SELECTOR = {
  hover: '&:hover',
  focus: '&:focus',
  'focus-visible': '&:focus-visible',
  active: '&:active',
  disabled: '&:disabled',
  first: '&:first-child',
  last: '&:last-child',
  'group-hover': '.group:hover &',
};
const BREAKPOINT = { sm: 640, md: 768, lg: 1024 };

function variantCss(variant, decl) {
  if (VARIANT_SELECTOR[variant]) return `${VARIANT_SELECTOR[variant]} { ${decl} }`;
  if (BREAKPOINT[variant]) return `@media (min-width: ${BREAKPOINT[variant]}px) { ${decl} }`;
  return null;
}

/** Property family a (possibly variant) token writes, for conflict checks. */
export function tokenKey(token) {
  const base = token.includes(':') ? token.slice(token.lastIndexOf(':') + 1) : token;
  const r = mapToken(base);
  if (r.prop) return r.prop[0];
  if (r.css) return r.css.split(':')[0];
  return null;
}

export function mapToken(token) {
  const unmapped = { unmapped: true };
  if (token.startsWith('!')) return unmapped;

  const colon = token.lastIndexOf(':');
  if (colon > -1 && !token.slice(0, colon).includes('[')) {
    const variants = token.slice(0, colon).split(':');
    if (variants.length !== 1) return unmapped;
    const base = mapToken(token.slice(colon + 1));
    const decl = base.css ?? (base.prop ? propDecl(base.prop[0], base.prop[1]) : null);
    const css = decl && variantCss(variants[0], decl);
    return css ? { css } : unmapped;
  }

  if (token in SIMPLE_CSS) return { css: SIMPLE_CSS[token] };
  if (token in DISPLAY) return { prop: ['display', DISPLAY[token]] };
  if (POSITION.includes(token)) return { prop: ['pos', token] };

  const neg = token.startsWith('-');
  const t = neg ? token.slice(1) : token;
  let m;

  // spacing: p/m (+ axis/side)
  if ((m = t.match(/^([pm])([xytblr]?)-(.+)$/))) {
    const v = m[3] === 'auto' && m[1] === 'm' ? 'auto' : spacing(m[3], neg);
    return v === null ? unmapped : { prop: [m[1] + SIDE_PROP[m[2]], v] };
  }
  if ((m = t.match(/^gap(?:-([xy]))?-(.+)$/))) {
    const v = spacing(m[2]);
    if (v === null) return unmapped;
    return { prop: [m[1] === 'x' ? 'columnGap' : m[1] === 'y' ? 'rowGap' : 'gap', v] };
  }
  if (neg) return unmapped;

  // sizing
  if ((m = t.match(/^(w|h|min-w|min-h|max-w|max-h)-(.+)$/))) {
    const prop = { w: 'w', h: 'h', 'min-w': 'miw', 'min-h': 'mih', 'max-w': 'maw', 'max-h': 'mah' }[m[1]];
    const v = m[2];
    if (v === 'full') return { prop: [prop, '100%'] };
    if (v === 'auto') return { prop: [prop, 'auto'] };
    if (v === 'screen') return m[1].endsWith('w') ? { prop: [prop, '100vw'] } : { prop: [prop, '100vh'] };
    if (v === 'fit') return { prop: [prop, 'fit-content'] };
    if (v === 'min') return { prop: [prop, 'min-content'] };
    if (v === 'max') return { prop: [prop, 'max-content'] };
    if ((m[1] === 'max-w') && MAX_W[v]) return { prop: [prop, MAX_W[v]] };
    let f;
    if ((f = v.match(/^(\d+)\/(\d+)$/))) return { prop: [prop, `${+(Number(f[1]) / Number(f[2]) * 100).toFixed(4)}%`] };
    const px = scaleToPx(v);
    return px === null ? unmapped : { prop: [prop, px] };
  }

  // position offsets
  if ((m = t.match(/^(inset|top|right|bottom|left)-(.+)$/))) {
    const px = scaleToPx(m[2]);
    return px === null ? unmapped : { prop: [m[1], px] };
  }
  if ((m = t.match(/^z-(\d+)$/))) return { css: `z-index: ${m[1]}` };

  // flex / grid structure
  if (t === 'flex-col') return { prop: ['direction', 'column'] };
  if (t === 'flex-row') return { prop: ['direction', 'row'] };
  if (t === 'flex-wrap') return { prop: ['wrap', 'wrap'] };
  if (t === 'flex-nowrap') return { prop: ['wrap', 'nowrap'] };
  if (t === 'flex-1') return { prop: ['flex', 1] };
  if (t === 'flex-none') return { prop: ['flex', 'none'] };
  if (t === 'flex-auto') return { prop: ['flex', 'auto'] };
  if ((m = t.match(/^items-(.+)$/)) && ALIGN[m[1]]) return { prop: ['align', ALIGN[m[1]]] };
  if ((m = t.match(/^justify-(.+)$/)) && JUSTIFY[m[1]]) return { prop: ['justify', JUSTIFY[m[1]]] };
  if ((m = t.match(/^grid-cols-(\d+)$/))) return { prop: ['cols', Number(m[1])] };

  // type
  if ((m = t.match(/^text-(.+)$/))) {
    const v = m[1];
    if (FONT_SIZE[v]) return { prop: ['fz', FONT_SIZE[v]] };
    if (TEXT_ALIGN[v]) return { prop: ['ta', TEXT_ALIGN[v]] };
    if (STATUS_HUE[v]) return { prop: ['c', STATUS_HUE[v]] };
    if (v === 'white') return { prop: ['c', 'white'] };
    const tm = v.match(/^text-(primary|secondary|muted)$/);
    if (tm) return { prop: ['c', tm[1] === 'primary' ? 'var(--mantine-color-text)' : 'dimmed'] };
    return unmapped;
  }
  if ((m = t.match(/^font-(.+)$/)) && FONT_WEIGHT[m[1]]) return { prop: ['fw', FONT_WEIGHT[m[1]]] };
  if ((m = t.match(/^leading-(.+)$/))) {
    if (LEADING[m[1]]) return { prop: ['lh', LEADING[m[1]]] };
    const px = scaleToPx(m[1]);
    return px === null ? unmapped : { prop: ['lh', `${px / 16}rem`] };
  }
  if (t === 'uppercase' || t === 'lowercase' || t === 'capitalize') return { prop: ['tt', t] };
  if (t === 'underline' || t === 'line-through') return { prop: ['td', t] };
  if (t === 'italic') return { prop: ['fs', 'italic'] };
  if (t === 'truncate') return { prop: ['truncate', true] };
  if ((m = t.match(/^opacity-(\d+)$/))) return { prop: ['opacity', Number(m[1]) / 100] };

  // background
  if ((m = t.match(/^bg-(.+)$/))) {
    const v = m[1];
    if (v === 'white') return { prop: ['bg', SURFACE.white] };
    if (v === 'transparent') return { prop: ['bg', 'transparent'] };
    let s;
    if ((s = v.match(/^surface-(white|light|cream)$/))) return { prop: ['bg', SURFACE[s[1]]] };
    if ((s = v.match(/^(error|warning|success)(-bg|\/\d+)?$/))) {
      const hue = STATUS_HUE[s[1]];
      const light = s[2] && (s[2] === '-bg' || Number(s[2].slice(1)) <= 30);
      if (s[2] && !light) return unmapped;
      return { prop: ['bg', `var(--mantine-color-${hue}-${light ? 'light' : 'filled'})`] };
    }
    return unmapped;
  }

  // border colour (applied only together with a bare `border`, see convert.mjs) and bare border
  if (t === 'border') return { prop: ['bd', KEYLINE] };
  if ((m = t.match(/^border-(.+)$/))) {
    if (m[1] === 'border' || m[1] === 'border-light') return { prop: ['bd', KEYLINE] };
    if (STATUS_HUE[m[1]]) return { prop: ['bd', `1px solid var(--mantine-color-${STATUS_HUE[m[1]]}-filled)`] };
    return unmapped;
  }

  // radius, shadow
  if (t === 'rounded') return { prop: ['bdrs', 'sm'] };
  if ((m = t.match(/^rounded-(.+)$/))) {
    if (m[1] === 'sm') return { prop: ['bdrs', 'xs'] };
    if (m[1] === 'md' || m[1] === 'lg') return { prop: ['bdrs', 'sm'] };
    if (m[1] === 'xl' || m[1] === '2xl' || m[1] === '3xl') return { prop: ['bdrs', 'var(--mantine-radius-card)'] };
    if (m[1] === 'none') return { prop: ['bdrs', 0] };
    return unmapped; // rounded-full (pill rule) and sided radii
  }
  if (t === 'shadow') return { prop: ['shadow', 'xs'] };
  if ((m = t.match(/^shadow-(sm|md|lg)$/))) return { prop: ['shadow', { sm: 'xs', md: 'sm', lg: 'md' }[m[1]]] };

  return unmapped;
}
