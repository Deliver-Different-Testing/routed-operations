import { StatusBadge } from '../common/StatusBadge';
import { kindIcon } from '../../lib/messageCentreSend';
import type { ChipKind } from '../../lib/messageCentre';

// A status badge with a glyph in front, so the state reads without colour.
export function StatusChip({ label, kind }: { label: string; kind: ChipKind }) {
  return (
    <span className="inline-flex items-center gap-1">
      <span aria-hidden="true" className="w-3 text-center text-xs font-bold">{kindIcon(kind)}</span>
      <StatusBadge label={label} kind={kind} />
    </span>
  );
}
