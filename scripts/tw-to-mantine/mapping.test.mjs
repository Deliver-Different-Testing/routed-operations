import { describe, it, expect } from 'vitest';
import { mapToken } from './mapping.mjs';

describe('mapToken spacing', () => {
  it('maps spacing utilities to style props (tokens where px matches the Mantine scale)', () => {
    expect(mapToken('px-3')).toEqual({ prop: ['px', 'sm'] });
    expect(mapToken('py-4')).toEqual({ prop: ['py', 'md'] });
    expect(mapToken('p-5')).toEqual({ prop: ['p', 'lg'] });
    expect(mapToken('mb-8')).toEqual({ prop: ['mb', 'xl'] });
    expect(mapToken('mt-2.5')).toEqual({ prop: ['mt', 'xs'] });
  });
  it('keeps exact px for values with no matching token (Mantine xs is 10px, not 8px)', () => {
    expect(mapToken('gap-2')).toEqual({ prop: ['gap', 8] });
    expect(mapToken('p-1')).toEqual({ prop: ['p', 4] });
    expect(mapToken('p-0')).toEqual({ prop: ['p', 0] });
  });
  it('handles negative and auto margins', () => {
    expect(mapToken('-mt-2')).toEqual({ prop: ['mt', -8] });
    expect(mapToken('mx-auto')).toEqual({ prop: ['mx', 'auto'] });
  });
  it('maps gap axes', () => {
    expect(mapToken('gap-x-4')).toEqual({ prop: ['columnGap', 'md'] });
    expect(mapToken('gap-y-3')).toEqual({ prop: ['rowGap', 'sm'] });
  });
});

describe('mapToken sizing', () => {
  it('maps width/height', () => {
    expect(mapToken('w-full')).toEqual({ prop: ['w', '100%'] });
    expect(mapToken('h-full')).toEqual({ prop: ['h', '100%'] });
    expect(mapToken('w-8')).toEqual({ prop: ['w', 32] });
    expect(mapToken('min-w-0')).toEqual({ prop: ['miw', 0] });
    expect(mapToken('max-w-md')).toEqual({ prop: ['maw', '28rem'] });
    expect(mapToken('w-1/2')).toEqual({ prop: ['w', '50%'] });
  });
});

describe('mapToken type', () => {
  it('maps font size, weight, line-height, transforms', () => {
    expect(mapToken('text-xs')).toEqual({ prop: ['fz', 'xs'] });
    expect(mapToken('text-sm')).toEqual({ prop: ['fz', 'sm'] });
    expect(mapToken('text-base')).toEqual({ prop: ['fz', 'md'] });
    expect(mapToken('font-semibold')).toEqual({ prop: ['fw', 600] });
    expect(mapToken('font-medium')).toEqual({ prop: ['fw', 500] });
    expect(mapToken('leading-tight')).toEqual({ prop: ['lh', 1.25] });
    expect(mapToken('uppercase')).toEqual({ prop: ['tt', 'uppercase'] });
    expect(mapToken('text-center')).toEqual({ prop: ['ta', 'center'] });
    expect(mapToken('underline')).toEqual({ prop: ['td', 'underline'] });
    expect(mapToken('truncate')).toEqual({ prop: ['truncate', true] });
  });
});

describe('mapToken colour', () => {
  it('maps status and text tokens to theme colours', () => {
    expect(mapToken('text-error')).toEqual({ prop: ['c', 'red'] });
    expect(mapToken('text-warning')).toEqual({ prop: ['c', 'orange'] });
    expect(mapToken('text-success')).toEqual({ prop: ['c', 'green'] });
    expect(mapToken('text-text-primary')).toEqual({ prop: ['c', 'var(--mantine-color-text)'] });
    expect(mapToken('text-text-secondary')).toEqual({ prop: ['c', 'dimmed'] });
    expect(mapToken('text-text-muted')).toEqual({ prop: ['c', 'dimmed'] });
  });
  it('maps surfaces to the --dd-surface tokens defined in mantineTheme.ts', () => {
    expect(mapToken('bg-surface-white')).toEqual({ prop: ['bg', 'var(--dd-surface-container)'] });
    expect(mapToken('bg-surface-light')).toEqual({ prop: ['bg', 'var(--dd-surface)'] });
    expect(mapToken('bg-surface-cream')).toEqual({ prop: ['bg', 'var(--dd-surface)'] });
  });
  it('maps status backgrounds (solid = filled, -bg and /10 = light)', () => {
    expect(mapToken('bg-error')).toEqual({ prop: ['bg', 'var(--mantine-color-red-filled)'] });
    expect(mapToken('bg-warning-bg')).toEqual({ prop: ['bg', 'var(--mantine-color-orange-light)'] });
    expect(mapToken('bg-success/10')).toEqual({ prop: ['bg', 'var(--mantine-color-green-light)'] });
  });
  it('does not map Tailwind palette hues', () => {
    expect(mapToken('text-slate-500')).toEqual({ unmapped: true });
    expect(mapToken('bg-emerald-50')).toEqual({ unmapped: true });
  });
});

describe('mapToken border, radius, shadow', () => {
  it('maps a bare border to a 1px keyline', () => {
    expect(mapToken('border')).toEqual({ prop: ['bd', '1px solid var(--dd-outline-variant)'] });
    expect(mapToken('border-error')).toEqual({ prop: ['bd', '1px solid var(--mantine-color-red-filled)'] });
  });
  it('sends sided borders to css', () => {
    expect(mapToken('border-b').css).toContain('border-bottom: 1px solid var(--dd-outline-variant)');
  });
  it('maps radius', () => {
    expect(mapToken('rounded')).toEqual({ prop: ['bdrs', 'sm'] });
    expect(mapToken('rounded-lg')).toEqual({ prop: ['bdrs', 'sm'] });
    expect(mapToken('rounded-xl')).toEqual({ prop: ['bdrs', 'var(--mantine-radius-card)'] });
  });
  it('reports rounded-full (pill rule)', () => {
    expect(mapToken('rounded-full')).toEqual({ unmapped: true });
  });
  it('maps shadow', () => {
    expect(mapToken('shadow-sm')).toEqual({ prop: ['shadow', 'xs'] });
    expect(mapToken('shadow-lg')).toEqual({ prop: ['shadow', 'md'] });
  });
});

describe('mapToken layout', () => {
  it('maps flex and grid structure', () => {
    expect(mapToken('flex')).toEqual({ prop: ['display', 'flex'] });
    expect(mapToken('flex-col')).toEqual({ prop: ['direction', 'column'] });
    expect(mapToken('flex-wrap')).toEqual({ prop: ['wrap', 'wrap'] });
    expect(mapToken('items-center')).toEqual({ prop: ['align', 'center'] });
    expect(mapToken('items-start')).toEqual({ prop: ['align', 'flex-start'] });
    expect(mapToken('justify-between')).toEqual({ prop: ['justify', 'space-between'] });
    expect(mapToken('flex-1')).toEqual({ prop: ['flex', 1] });
    expect(mapToken('hidden')).toEqual({ prop: ['display', 'none'] });
    expect(mapToken('grid-cols-3')).toEqual({ prop: ['cols', 3] });
    expect(mapToken('relative')).toEqual({ prop: ['pos', 'relative'] });
  });
});

describe('mapToken css and unmapped', () => {
  it('returns css for variant-prefixed tokens', () => {
    const r = mapToken('hover:bg-surface-light');
    expect(r.css).toContain(':hover');
    expect(r.css).toContain('background');
    expect(r.prop).toBeUndefined();
  });
  it('returns css for simple non-prop utilities', () => {
    expect(mapToken('cursor-pointer').css).toBe('cursor: pointer');
    expect(mapToken('z-10').css).toBe('z-index: 10');
  });
  it('reports sibling-selector and unknown utilities', () => {
    expect(mapToken('space-y-2')).toEqual({ unmapped: true });
    expect(mapToken('divide-y')).toEqual({ unmapped: true });
    expect(mapToken('w-[13px]')).toEqual({ unmapped: true });
  });
});
