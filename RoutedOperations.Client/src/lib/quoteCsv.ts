import type { QuoteJobUploadRow } from '../services/quoteService';

/**
 * Header names match ignoring case, spaces, underscores and hyphens, plus a
 * leading byte-order mark, so "To Address", "to_address" and "ToAddress" are
 * the same column.
 */
const norm = (s: string) => s.replace(/^\uFEFF/, '').trim().toLowerCase().replace(/[\s_-]+/g, '');

/**
 * Every column the parser reads, by field. Where a field has more than one
 * name, the first non-blank cell wins in this order (Suburb before City,
 * Postcode before ZIP), per row.
 */
const COLUMNS = {
  customer: ['customer'],
  fromAddress: ['fromaddress'],
  toAddress: ['toaddress'],
  fromPostCode: ['frompostcode', 'fromzip', 'fromzipcode'],
  toPostCode: ['topostcode', 'tozip', 'tozipcode'],
  fromSuburb: ['fromsuburb', 'fromcity'],
  toSuburb: ['tosuburb', 'tocity'],
  fromState: ['fromstate'],
  toState: ['tostate'],
  toCompany: ['tocompany'],
  toContact: ['tocontact'],
  items: ['items'],
  reference: ['reference'],
  weight: ['weightkg'],
  winS: ['windowstart'],
  winE: ['windowend'],
  pickup: ['ispickup'],
} as const;

type Field = keyof typeof COLUMNS;

const KNOWN = new Set<string>(Object.values(COLUMNS).flat());

function columnIndexes(header: string[]): Record<Field, number[]> {
  const out = {} as Record<Field, number[]>;
  for (const field of Object.keys(COLUMNS) as Field[]) {
    out[field] = COLUMNS[field].flatMap((name) => {
      const i = header.indexOf(name);
      return i >= 0 ? [i] : [];
    });
  }
  return out;
}

export interface QuoteCsvHeaderCheck {
  /** Original header text of every column the parser ignores. */
  unrecognised: string[];
  /** Friendly names of the fields pricing needs that no column provides. */
  missingRequired: string[];
}

/**
 * Checks the header row before upload: which columns will be ignored, and
 * which fields pricing needs are not in the file at all. US tenants need
 * state on both ends, and their fields are named City and ZIP.
 */
export function analyseQuoteCsvHeader(text: string, isUs: boolean): QuoteCsvHeaderCheck {
  if (!text.trim()) return { unrecognised: [], missingRequired: [] };
  const lines = splitLines(text);
  if (lines.length === 0) return { unrecognised: [], missingRequired: [] };
  const raw = parseLine(lines[0]);
  const header = raw.map(norm);
  const col = columnIndexes(header);

  const unrecognised = raw
    .map((h) => h.replace(/^\uFEFF/, '').trim())
    .filter((h, i) => h !== '' && !KNOWN.has(header[i]));

  const suburb = isUs ? 'city' : 'suburb';
  const postcode = isUs ? 'ZIP' : 'postcode';
  const required: [Field, string][] = [
    ['fromAddress', 'From address'],
    ['fromSuburb', `From ${suburb}`],
    ['fromPostCode', `From ${postcode}`],
    ...(isUs ? [['fromState', 'From state'] as [Field, string]] : []),
    ['toAddress', 'To address'],
    ['toSuburb', `To ${suburb}`],
    ['toPostCode', `To ${postcode}`],
    ...(isUs ? [['toState', 'To state'] as [Field, string]] : []),
  ];
  const missingRequired = required.filter(([f]) => col[f].length === 0).map(([, label]) => label);
  return { unrecognised, missingRequired };
}

/**
 * CSV parser for the Quoting upload. Handles quoted fields (embedded commas
 * and escaped quotes) and skips blank lines. The header row maps columns by
 * name (see `norm`) so operators can rearrange the export. Postcodes
 * stay text: never padded, never stripped (AU 08xx keeps its zero).
 */
export function parseQuoteCsv(text: string): QuoteJobUploadRow[] {
  if (!text.trim()) return [];
  const lines = splitLines(text);
  if (lines.length === 0) return [];
  const col = columnIndexes(parseLine(lines[0]).map(norm));

  const rows: QuoteJobUploadRow[] = [];
  for (let li = 1; li < lines.length; li++) {
    const cells = parseLine(lines[li]);
    if (cells.length === 0 || (cells.length === 1 && cells[0] === '')) continue;
    const readStr = (indexes: readonly number[]): string | null => {
      for (const i of indexes) {
        const v = cells[i]?.trim();
        if (v) return v;
      }
      return null;
    };
    const readNum = (i: readonly number[]): number | null => {
      const v = readStr(i);
      if (v == null) return null;
      const n = Number(v);
      return Number.isFinite(n) ? n : null;
    };
    const readTime = (i: readonly number[]): string | null => {
      const v = readStr(i);
      if (v == null) return null;
      if (/^\d{2}:\d{2}$/.test(v)) return v + ':00';
      if (/^\d{2}:\d{2}:\d{2}$/.test(v)) return v;
      return null;
    };
    const readBool = (i: readonly number[]): boolean => {
      const v = (readStr(i) ?? '').toLowerCase();
      return v === 'true' || v === '1' || v === 'yes' || v === 'pickup';
    };
    rows.push({
      customer: readStr(col.customer),
      fromAddress: readStr(col.fromAddress),
      toAddress: readStr(col.toAddress),
      fromPostCode: readStr(col.fromPostCode),
      toPostCode: readStr(col.toPostCode),
      fromSuburb: readStr(col.fromSuburb),
      toSuburb: readStr(col.toSuburb),
      fromState: readStr(col.fromState),
      toState: readStr(col.toState),
      toCompany: readStr(col.toCompany),
      toContact: readStr(col.toContact),
      items: readNum(col.items),
      reference: readStr(col.reference),
      weightKg: readNum(col.weight),
      windowStart: readTime(col.winS),
      windowEnd: readTime(col.winE),
      isPickup: readBool(col.pickup),
    });
  }
  return rows;
}

function splitLines(text: string): string[] {
  return text.replace(/\r\n/g, '\n').split('\n').filter((l) => l.trim().length > 0);
}

function parseLine(line: string): string[] {
  const out: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') { cur += '"'; i++; }
        else inQuotes = false;
      } else {
        cur += ch;
      }
    } else if (ch === ',') { out.push(cur); cur = ''; }
    else if (ch === '"') inQuotes = true;
    else cur += ch;
  }
  out.push(cur);
  return out;
}
