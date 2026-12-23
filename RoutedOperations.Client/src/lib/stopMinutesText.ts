// Part 3: the job detail "Stop time" text (spec R1 and R3).
//
// The server resolves each half on its own: rate, else the service's pickup
// or delivery minutes, else tenant default, else 5. One label when both
// halves agree on minutes and source, otherwise one per half. A per-piece
// service shows its sum: "from service, 20 min x 3 pieces".

import type { JobDetailExtras, StopMinutesSource } from '../services/jobService';

function sourceText(source: StopMinutesSource | undefined): string {
  if (source === 'rate') return 'from rate';
  if (source === 'service') return 'from service';
  return 'tenant default';
}

// "12 min (from rate)", "30 min (from service)", "5 min (tenant default)", or
// "Pickup 4 min (from service) / Delivery 9 min (tenant default)". From the
// per-job detail call (M19); "-" until it arrives.
export function stopMinutesText(extras: JobDetailExtras | null): string {
  const p = extras?.pickupStopMinutes;
  const d = extras?.deliveryStopMinutes;
  if (p == null && d == null) return '-';
  const ps = extras?.pickupStopMinutesSource;
  const ds = extras?.deliveryStopMinutesSource;
  const pieces = extras?.deliveryStopPieces;
  const perPiece = d != null && pieces ? `, ${d / pieces} min x ${pieces} ${pieces === 1 ? 'piece' : 'pieces'}` : '';
  const dText = sourceText(ds) + perPiece;
  if (p == null || d == null || (p === d && sourceText(ps) === dText)) {
    return p != null ? `${p} min (${sourceText(ps)})` : `${d} min (${dText})`;
  }
  return `Pickup ${p} min (${sourceText(ps)}) / Delivery ${d} min (${dText})`;
}
