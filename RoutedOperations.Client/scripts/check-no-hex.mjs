// Fails if a literal hex colour appears in src outside the allowlist.
// Brand colours must come from Mantine tokens (var(--mantine-*)) / styles/mantineTheme.ts.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

const ROOT = 'src';
const EXT = /\.(ts|tsx|css)$/;
const HEX = /(['"`(\s:,=])#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3,4})\b/;

// Path patterns (regex on forward-slash relative path) where hex is allowed, and why.
const ALLOW = [
  [/\.test\.tsx?$/, 'test fixtures assert on literal colours'],
  [/^styles\/(mantineTheme|md3|colorMath|appearance|heroBackground)\.tsx?$/, 'theme definition and colour maths: the one place palettes live'],
  [/^styles\/highContrast\.css$/, 'theme definition: high-contrast palette'],
  [/^index\.css$/, 'global CSS fallbacks for tokens and map label halo'],
  [/^components\/cockpit\/(GoogleMap|mapPinDiff)\.tsx?$/, 'map code: Google marker/polyline colours must be literals'],
  [/^components\/route-viewer\/RvMapBox\.tsx$/, 'map code: route viewer map markers'],
  [/^pages\/(PolygonBuilder|ScheduledRoutes)\.tsx$/, 'map code: polygon/marker palettes and SVG pins for Google Maps'],
  [/^components\/polygon-builder\/(geometry|constants)\.ts$/, 'map code: polygon marker SVGs and palettes split out of PolygonBuilder.tsx'],
  [/^pages\/route-viewer\/RunViewer\.tsx$/, 'map code: per-run route colour palette and map pills'],
  [/^components\/schedules\/ScheduleCoverageMap\.tsx$/, 'map code: coverage polygons'],
  [/^components\/polygon\/PolygonBulkHeader\.tsx$/, 'map code: legend swatches mirror the literal polygon map palette'],
  [/^components\/territory\/ZoneGroupMapPanel\.tsx$/, 'map code: territory zone polygons'],
  [/^components\/polygon\/.*(Map|Zones|Palette|Layer).*\.tsx?$/, 'map code: polygon builder palettes'],
  [/^lib\/(polygonFilters|polygonLayers|jobStatusTint|runDropTarget)\.ts$/, 'map/pin colour data (polygon layers, status tints for map pins)'],
  [/^lib\/(labelPrint|printRowKey)\.ts$/, 'print HTML: runs outside the Mantine theme'],
  // Existing non-map literals pending cleanup by the phase 3-8 slices; shrink this list, never grow it.
];

function* walk(dir) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) yield* walk(p);
    else if (EXT.test(name)) yield p;
  }
}

const bad = [];
const dashes = [];
// Repo rule: plain ASCII hyphens only. En/em-dashes are banned everywhere in src, comments and allowlisted files included.
const DASH = /[–—]/;
for (const file of walk(ROOT)) {
  const rel = relative(ROOT, file).split(sep).join('/');
  const lines = readFileSync(file, 'utf8').split(/\r?\n/);
  lines.forEach((line, i) => {
    if (DASH.test(line)) dashes.push(`${ROOT}/${rel}:${i + 1}: ${line.trim().slice(0, 120)}`);
  });
  if (ALLOW.some(([re]) => re.test(rel))) continue;
  lines.forEach((line, i) => {
    const t = line.trim();
    if (t.startsWith('//') || t.startsWith('*') || t.startsWith('/*')) return;
    const code = line.replace(/\/\*.*?\*\//g, '').replace(/(^|\s)\/\/.*$/, '');
    if (HEX.test(code)) bad.push(`${ROOT}/${rel}:${i + 1}: ${t.slice(0, 120)}`);
  });
}

if (dashes.length) {
  console.error(`En/em-dashes found (use a plain hyphen):\n${dashes.join('\n')}`);
  process.exit(1);
}

if (bad.length) {
  console.error(`Literal hex colours found outside the allowlist (use Mantine tokens):\n${bad.join('\n')}`);
  process.exit(1);
}
console.log('check:hex OK');
