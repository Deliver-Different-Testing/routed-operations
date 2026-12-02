#!/usr/bin/env node
// Usage: npm run tw:convert -- <file-or-dir>... [--write | --dry-run]
//   (default and --dry-run)  print a per-file report, change nothing
//   --write                  rewrite each file that changes
// Each file is read, converted and written independently and the tool keeps no shared
// state (it never touches tailwind-baseline.json), so several workers can run it at once
// on disjoint file lists. Directories are walked for *.tsx (test files skipped).
import { readdirSync, readFileSync, writeFileSync, statSync, existsSync } from 'node:fs';
import { join, resolve, relative } from 'node:path';
import { convertSource } from './convert.mjs';

export function collectFiles(inputs) {
  const files = [];
  const missing = [];
  const visit = (p) => {
    if (statSync(p).isDirectory()) {
      for (const name of readdirSync(p).sort()) visit(join(p, name));
    } else if (/\.tsx$/.test(p) && !/\.test\.tsx$/.test(p)) {
      files.push(p);
    }
  };
  for (const input of inputs) {
    const p = resolve(input);
    if (!existsSync(p)) missing.push(input);
    else visit(p);
  }
  return { files: [...new Set(files)], missing };
}

function main(argv) {
  const write = argv.includes('--write');
  if (write && argv.includes('--dry-run')) {
    console.error('Use either --write or --dry-run, not both.');
    return 2;
  }
  const inputs = argv.filter((a) => !a.startsWith('--'));
  if (!inputs.length) {
    console.error('Usage: npm run tw:convert -- <file-or-dir>... [--write | --dry-run]');
    return 2;
  }
  const { files, missing } = collectFiles(inputs);
  let status = 0;
  for (const m of missing) {
    console.error(`not found: ${m}`);
    status = 1;
  }
  const total = { converted: 0, unmapped: 0, dynamic: 0, changed: 0 };
  for (const file of files) {
    const rel = relative(process.cwd(), file).split('\\').join('/');
    try {
      const source = readFileSync(file, 'utf8');
      const { output, report } = convertSource(source, file);
      const changed = output !== source;
      total.converted += report.converted;
      total.unmapped += report.unmapped.length;
      total.dynamic += report.dynamic;
      if (changed) total.changed++;
      if (write && changed) writeFileSync(file, output);
      console.log(`${rel}: converted=${report.converted} unmapped=${report.unmapped.length} dynamic=${report.dynamic}${changed ? (write ? ' written' : ' would-change') : ''}`);
      if (!write && report.unmapped.length) console.log(`  unmapped: ${[...new Set(report.unmapped)].join(' ')}`);
    } catch (e) {
      console.error(`${rel}: ERROR ${e.message}`);
      status = 1;
    }
  }
  console.log(`TOTAL files=${files.length} changed=${total.changed} converted=${total.converted} unmapped=${total.unmapped} dynamic=${total.dynamic}${write ? '' : ' (dry run, nothing written)'}`);
  return status;
}

process.exitCode = main(process.argv.slice(2));
