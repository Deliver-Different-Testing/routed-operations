import { Text } from '@mantine/core';
import { estWindowText, isOutsideBookedWindow } from '../../../lib/estWindow';

interface Props {
  estWindowStart?: string | null;
  estWindowEnd?: string | null;
  /** Booked schedule window (Route Builder only). Omit and the flag never shows. */
  bookedStart?: string | null;
  bookedEnd?: string | null;
  isUsTenant: boolean;
}

/**
 * Part 3 "Est. window" cell. Amber + bold with a title when the estimate
 * reaches outside the booked window (spec R5); a zero-width booked window
 * never flags.
 */
export function EstWindowCell({ estWindowStart, estWindowEnd, bookedStart, bookedEnd, isUsTenant }: Props) {
  const text = estWindowText(estWindowStart, estWindowEnd, isUsTenant);
  if (!text) return null;
  if (!isOutsideBookedWindow(estWindowStart, estWindowEnd, bookedStart, bookedEnd)) {
    return <>{text}</>;
  }
  return (
    <Text
      component="span" inherit c="orange.8" fw={600}
      title="Estimated window is outside the booked window"
      data-testid="est-window-flag"
    >
      {text}
    </Text>
  );
}
