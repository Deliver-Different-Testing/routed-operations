// Fails when a raw <table>, <select>, <textarea> or <input> tag appears in app code
// (tests excluded). Use Mantine Table / Select / NativeSelect / Textarea / TextInput.
// ALLOW lists the few deliberate exceptions, with the reason.
import fs from 'fs';
import path from 'path';

const ALLOW = {
  'src/components/cockpit/SendSelectedModal.tsx': 'native multi-row <select size> listbox beside a filter box',
  'src/components/common/AssistantWidget.tsx': 'chat composer textarea, styled by the Auto-mate chat window',
  'src/components/common/DataTable.tsx': 'table primitive',
};
const walk = (d) =>
  fs.readdirSync(d, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name).split(path.sep).join('/')]);
const bad = [];
for (const f of walk('src')) {
  if (!f.endsWith('.tsx') || f.includes('.test.') || ALLOW[f]) continue;
  fs.readFileSync(f, 'utf8').split(/\r?\n/).forEach((line, i) => {
    if (/^\s*(\*|\/\/)|\*\/\s*\}?\s*$/.test(line)) return;
    if (/<(table|select|textarea)[\s>]|<input[\s/>]/.test(line)) bad.push(`${f}:${i + 1}: ${line.trim().slice(0, 80)}`);
  });
}
if (bad.length) { console.error('Raw controls found (use Mantine):\n' + bad.join('\n')); process.exit(1); }
console.log('check:controls OK');
