import { describe, it, expect } from 'vitest';
import { countTailwindTokens, isTailwindToken, evaluateBaseline, lowerBaseline, tailwindDependencyErrors } from './check-no-tailwind.mjs';

describe('countTailwindTokens', () => {
  it('counts only Tailwind utilities in a static className', () => {
    expect(countTailwindTokens('<div className="flex gap-2 text-sm foo">')).toBe(3);
  });
  it('counts variant-prefixed utilities once each', () => {
    expect(countTailwindTokens('<a className="hover:bg-surface-light">')).toBe(1);
  });
  it('counts only the static tokens of a template literal', () => {
    expect(countTailwindTokens('<a className={`p-2 ${x}`}>')).toBe(1);
  });
  it('counts string literals inside a conditional expression', () => {
    expect(countTailwindTokens(`<a className={on ? 'px-2 foo' : "py-1"}>`)).toBe(2);
  });
  it('ignores classes outside className and non-Tailwind names', () => {
    expect(countTailwindTokens(`const a = 'flex p-2'; <a className="rv-car-label mantine-Button-root">`)).toBe(0);
  });
  it('counts negative, important and arbitrary-value utilities', () => {
    expect(countTailwindTokens('<a className="-mt-2 !p-4 w-[13px]">')).toBe(3);
  });
  it('is zero for a Mantine-only file', () => {
    expect(countTailwindTokens('<Group gap="xs" className={classes.root}>')).toBe(0);
  });
});

describe('isTailwindToken', () => {
  it('recognises utilities and rejects custom classes', () => {
    expect(isTailwindToken('space-y-2')).toBe(true);
    expect(isTailwindToken('md:grid-cols-2')).toBe(true);
    expect(isTailwindToken('foo')).toBe(false);
    expect(isTailwindToken('rv-car-label')).toBe(false);
  });
});

describe('evaluateBaseline', () => {
  it('fails when a file exceeds its baseline', () => {
    expect(evaluateBaseline({ 'a.tsx': 3 }, { 'a.tsx': 2 }).length).toBe(1);
  });
  it('fails when an unlisted file has a nonzero count', () => {
    expect(evaluateBaseline({ 'b.tsx': 1 }, {}).length).toBe(1);
  });
  it('passes when counts are at or below baseline', () => {
    expect(evaluateBaseline({ 'a.tsx': 1, 'c.tsx': 0 }, { 'a.tsx': 2 })).toEqual([]);
  });
});

describe('lowerBaseline', () => {
  it('lowers counts and drops zeros', () => {
    const r = lowerBaseline({ 'a.tsx': 1, 'b.tsx': 0 }, { 'a.tsx': 2, 'b.tsx': 4 });
    expect(r.errors).toEqual([]);
    expect(r.baseline).toEqual({ 'a.tsx': 1 });
  });
  it('refuses to raise a count', () => {
    const r = lowerBaseline({ 'a.tsx': 5 }, { 'a.tsx': 2 });
    expect(r.errors.length).toBe(1);
  });
  it('refuses a new nonzero file', () => {
    expect(lowerBaseline({ 'n.tsx': 1 }, {}).errors.length).toBe(1);
  });
  it('seeds freely when there is no baseline yet', () => {
    const r = lowerBaseline({ 'a.tsx': 5, 'z.tsx': 0 }, null);
    expect(r.errors).toEqual([]);
    expect(r.baseline).toEqual({ 'a.tsx': 5 });
  });
});

describe('tailwindDependencyErrors', () => {
  it('flags tailwindcss in any dependency block', () => {
    expect(tailwindDependencyErrors({ devDependencies: { tailwindcss: '^3' } })).toHaveLength(1);
    expect(tailwindDependencyErrors({ dependencies: { '@tailwindcss/vite': '^4' } })).toHaveLength(1);
  });
  it('passes a clean package.json', () => {
    expect(tailwindDependencyErrors({ dependencies: { react: '^18' } })).toEqual([]);
  });
});
