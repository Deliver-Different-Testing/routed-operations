import { describe, it, expect } from 'vitest';
import { convertSource } from './convert.mjs';
import { countTailwindTokens } from '../check-no-tailwind.mjs';

const F = 'X.tsx';
const wrap = (jsx, imports = '') => `${imports}export const X = () => (\n  ${jsx}\n);\n`;
const conv = (jsx, imports = '') => convertSource(wrap(jsx, imports), F);

describe('convertSource layout', () => {
  it('turns a flex row div into Group (explicit nowrap, exact px gap) and adds the import', () => {
    const { output, report } = conv('<div className="flex items-center gap-2">x</div>');
    expect(output).toContain('<Group gap={8} wrap="nowrap">x</Group>');
    expect(output).toContain("import { Group } from '@mantine/core';");
    expect(report.converted).toBe(3);
    expect(report.unmapped).toEqual([]);
  });

  it('keeps a flex row without items-* stretching, like Tailwind', () => {
    const { output } = conv('<div className="flex gap-3">x</div>');
    expect(output).toContain('<Group gap="sm" align="stretch" wrap="nowrap">x</Group>');
  });

  it('drops wrap="nowrap" when flex-wrap is present', () => {
    const { output } = conv('<div className="flex flex-wrap items-center gap-4">x</div>');
    expect(output).toContain('<Group gap="md">x</Group>');
  });

  it('turns flex-col into Stack', () => {
    const { output } = conv('<div className="flex flex-col gap-3">x</div>');
    expect(output).toContain('<Stack gap="sm">x</Stack>');
  });

  it('sets gap 0 explicitly because Mantine defaults to md', () => {
    const { output } = conv('<div className="flex flex-col">x</div>');
    expect(output).toContain('<Stack gap={0}>x</Stack>');
  });

  it('merges the import into an existing @mantine/core import', () => {
    const { output } = conv('<div className="flex flex-col gap-3">x</div>', "import { Button } from '@mantine/core';\n");
    expect(output).toContain("import { Button, Stack } from '@mantine/core';");
    expect(output.match(/@mantine\/core/g)).toHaveLength(1);
  });

  it('converts grid with responsive columns to SimpleGrid (Tailwind md maps to Mantine sm)', () => {
    const { output } = conv('<div className="grid grid-cols-1 md:grid-cols-3 gap-4">x</div>');
    expect(output).toContain('<SimpleGrid cols={{ base: 1, sm: 3 }} spacing="md">x</SimpleGrid>');
  });

  it('keeps responsive columns as classes when the element is not a grid', () => {
    const { report } = conv('<div className="p-3 md:grid-cols-3">x</div>');
    expect(report.unmapped).toEqual(['md:grid-cols-3']);
  });

  it('turns a plain div with only style props into Box', () => {
    const { output } = conv('<div className="px-3 mt-4">x</div>');
    expect(output).toContain('<Box px="sm" mt="md">x</Box>');
  });
});

describe('convertSource type and colour', () => {
  it('turns span into Text component="span"', () => {
    const { output } = conv('<span className="text-sm font-semibold text-error">x</span>');
    expect(output).toContain('<Text component="span" fz="sm" fw={600} c="red">x</Text>');
  });

  it('merges bare border with a status border colour', () => {
    const { output } = conv('<div className="border border-error p-3">x</div>');
    expect(output).toContain('<Box bd="1px solid var(--mantine-color-red-filled)" p="sm">x</Box>');
  });

  it('maps a bare border to the keyline', () => {
    const { output } = conv('<div className="border p-3">x</div>');
    expect(output).toContain('bd="1px solid var(--dd-outline-variant)"');
  });

  it('leaves a border colour alone when there is no bare border', () => {
    const { output, report } = conv('<div className="border-error p-3">x</div>');
    expect(output).toContain('className="border-error"');
    expect(report.unmapped).toContain('border-error');
  });
});

describe('convertSource safety', () => {
  it('reports space-y and keeps it with a TODO(tw) marker', () => {
    const { output, report } = conv('<div className="space-y-2 p-3">x</div>');
    expect(report.unmapped).toContain('space-y-2');
    expect(output).toContain('<Box p="sm" /* TODO(tw) */ className="space-y-2">');
  });

  it('keeps non-Tailwind classes and only reports Tailwind leftovers', () => {
    const { output, report } = conv('<div className="foo p-3 hover:bg-surface-light">x</div>');
    expect(output).toContain('className="foo hover:bg-surface-light"');
    expect(report.unmapped).toEqual(['hover:bg-surface-light']);
  });

  it('leaves dynamic className strings unchanged and counts them', () => {
    const src = wrap('<div className={`p-2 ${x}`}>x</div>');
    const { output, report } = convertSource(src, F);
    expect(output).toBe(src);
    expect(report.dynamic).toBe(1);
  });

  it('does not convert a token whose variant would be overridden by an inline style prop', () => {
    const { output } = conv('<div className="bg-surface-light hover:bg-surface-cream p-2">x</div>');
    expect(output).toContain('<Box p={8} /* TODO(tw) */ className="bg-surface-light hover:bg-surface-cream">');
  });

  it('does not convert flex when a responsive display variant exists', () => {
    const { output } = conv('<div className="hidden md:flex gap-2">x</div>');
    expect(output).not.toContain('<Group');
    expect(output).toContain('hidden');
    expect(output).toContain('md:flex');
  });

  it('keeps explicit props and reports the token', () => {
    const { output, report } = conv('<Box p="md" className="p-2 mt-2">x</Box>', "import { Box } from '@mantine/core';\n");
    expect(output).toContain('<Box p="md" mt={8} /* TODO(tw) */ className="p-2">');
    expect(report.unmapped).toEqual(['p-2']);
  });

  it('reports rounded-full (pill rule) and palette hues', () => {
    const { report } = conv('<div className="rounded-full text-slate-500">x</div>');
    expect(report.unmapped).toEqual(['rounded-full', 'text-slate-500']);
  });

  it('does not convert unsupported elements but reports their tokens', () => {
    const src = wrap('<button className="px-2">x</button>');
    const { output, report } = convertSource(src, F);
    expect(output).toContain('<button /* TODO(tw) */ className="px-2">');
    expect(report.unmapped).toEqual(['px-2']);
  });

  it('ignores non-tsx files', () => {
    const { output } = convertSource('const a = 1;', 'a.ts');
    expect(output).toBe('const a = 1;');
  });
});

describe('convertSource idempotence and effect', () => {
  const cases = [
    '<div className="flex items-center gap-2">x</div>',
    '<div className="space-y-2 p-3 foo">x</div>',
    '<span className="text-sm text-error">x</span>',
    '<div className="grid grid-cols-2 gap-4"><span className="uppercase">y</span></div>',
    '<div className="flex hover:bg-surface-light px-2">x</div>',
  ];
  it.each(cases)('is idempotent: %s', (jsx) => {
    const once = conv(jsx).output;
    const twice = convertSource(once, F).output;
    expect(twice).toBe(once);
  });

  it('lowers the Tailwind token count', () => {
    const src = wrap('<div className="flex items-center gap-2 p-3 hover:bg-surface-light">x</div>');
    const { output } = convertSource(src, F);
    expect(countTailwindTokens(output)).toBeLessThan(countTailwindTokens(src));
  });

  it('preserves CRLF line endings when adding an import', () => {
    const src = wrap('<div className="px-2">x</div>').replace(/\n/g, '\r\n');
    const { output } = convertSource(src, F);
    expect(output).not.toMatch(/[^\r]\n/);
  });
});
