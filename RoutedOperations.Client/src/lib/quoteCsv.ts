import type { QuoteJobUploadRow } from '../services/quoteService';

/**
 * CSV parser for the Quoting upload. Handles quoted fields (embedded commas
 * and escaped quotes) and skips blank lines. The header row maps columns by
 * name (case-insensitive) so operators can rearrange the export. Postcodes
 * stay text: never padded, never stripped (AU 08xx keeps its zero).
 */
export function parseQuoteCsv(text: string): QuoteJobUploadRow[] {
  if (!text.trim()) return [];
  const lines = splitLines(text);
  if (lines.length === 0) return [];
  const header = parseLine(lines[0]).map((h) => h.trim().toLowerCase());
  const idx = (name: string) => header.indexOf(name.toLowerCase());
  const col = {
    customer: idx('customer'),
    fromAddress: idx('fromaddress'),
    toAddress: idx('toaddress'),
    fromPostCode: idx('frompostcode'),
    toPostCode: idx('topostcode'),
    fromSuburb: idx('fromsuburb'),
    toSuburb: idx('tosuburb'),
    fromState: idx('fromstate'),
    toState: idx('tostate'),
    toCompany: idx('tocompany'),
    toContact: idx('tocontact'),
    items: idx('items'),
    reference: idx('reference'),
    weight: idx('weightkg'),
    winS: idx('windowstart'),
    winE: idx('windowend'),
    pickup: idx('ispickup'),
  };

  const rows: QuoteJobUploadRow[] = [];
  for (let li = 1; li < lines.length; li++) {
    const cells = parseLine(lines[li]);
    if (cells.length === 0 || (cells.length === 1 && cells[0] === '')) continue;
    const readStr = (i: number): string | null => {
      if (i < 0) return null;
      const v = cells[i]?.trim();
      return v ? v : null;
    };
    const readNum = (i: number): number | null => {
      const v = readStr(i);
      if (v == null) return null;
      const n = Number(v);
      return Number.isFinite(n) ? n : null;
    };
    const readTime = (i: number): string | null => {
      const v = readStr(i);
      if (v == null) return null;
      if (/^\d{2}:\d{2}$/.test(v)) return v + ':00';
      if (/^\d{2}:\d{2}:\d{2}$/.test(v)) return v;
      return null;
    };
    const readBool = (i: number): boolean => {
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
