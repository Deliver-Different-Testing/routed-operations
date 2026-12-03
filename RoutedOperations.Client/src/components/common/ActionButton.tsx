import type { ComponentProps } from 'react';
import { Button } from './Button';

type ActionButtonProps = Omit<ComponentProps<typeof Button>, 'variant' | 'active'> & {
  /** Filled primary action (tenant primary) instead of the raised chip. */
  primary?: boolean;
  /** Selected/toggled-on chip. */
  selected?: boolean;
};

/**
 * despatchweb ActionButton equivalent: a raised chip lozenge, or the filled
 * primary action when `primary` is set. Thin wrapper over the shared Button.
 */
export function ActionButton({ primary = false, selected = false, ...rest }: ActionButtonProps) {
  return <Button variant={primary ? 'primary' : 'neutral'} active={selected} {...rest} />;
}
