import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { Button as MantineButton, type MantineColor } from '@mantine/core';
import styles from './ActionButton.module.css';

export type ButtonVariant =
  | 'primary'    // tenant primary - main action per screen (Save, Create, Build)
  | 'secondary'  // tenant secondary - important secondary action (Optimise, Build Runs)
  | 'warning'    // orange - dispatch / send-to-live
  | 'neutral'    // outline - most toolbar buttons (Refresh, Cancel, filter triggers)
  | 'ghost'      // no border - tertiary text buttons (Clear selection, Move date)
  | 'danger';    // red outline - destructive action (Delete run, Delete all)

export type ButtonSize = 'sm' | 'md' | 'lg';

interface Props extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'color'> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  leftSection?: ReactNode;
  /** e.g. <DropdownChevron open={open} /> on a button that opens a menu. */
  rightSection?: ReactNode;
  active?: boolean; // for toggle-style buttons (e.g. Auto Zoom on/off, filter pills)
  children: ReactNode;
}

// Our sizes are one step denser than Mantine's names.
const SIZE: Record<ButtonSize, 'xs' | 'sm' | 'md'> = { sm: 'xs', md: 'sm', lg: 'md' };

interface Look { variant: string; color?: MantineColor }

const VARIANT: Record<ButtonVariant, { normal: Look; active: Look }> = {
  primary: { normal: { variant: 'filled', color: 'brand' }, active: { variant: 'filled', color: 'brand' } },
  secondary: { normal: { variant: 'filled', color: 'reflex' }, active: { variant: 'filled', color: 'reflex' } },
  warning: { normal: { variant: 'filled', color: 'orange' }, active: { variant: 'filled', color: 'orange' } },
  neutral: { normal: { variant: 'default' }, active: { variant: 'light', color: 'brand' } },
  ghost: { normal: { variant: 'subtle', color: 'gray' }, active: { variant: 'light', color: 'gray' } },
  danger: { normal: { variant: 'outline', color: 'red' }, active: { variant: 'filled', color: 'red' } },
};

/**
 * Single source of truth for button styling, on Mantine so it follows the
 * tenant Branding (primary = `brand`, secondary = `reflex`). Six variants,
 * three sizes; `active` marks a toggled-on button.
 *
 * Usage:
 *   <Button variant="primary" onClick={...}>Save</Button>
 *   <Button variant="warning" size="sm">Send to Live</Button>
 *   <Button variant="neutral" active={autoZoom}>Auto Zoom</Button>
 */
export const Button = forwardRef<HTMLButtonElement, Props>(function Button(
  { variant = 'neutral', size = 'md', active = false, type, className, children, ...rest },
  ref,
) {
  const look = active ? VARIANT[variant].active : VARIANT[variant].normal;
  // despatchweb look: neutral is a raised chip, filled variants share the chip's shadow, ghost stays flat.
  const tone = variant === 'neutral' ? styles.chip
    : variant === 'ghost' || (variant === 'danger' && !active) ? styles.ghost
    : styles.filled;
  return (
    <MantineButton
      ref={ref}
      className={[styles.root, tone, className].filter(Boolean).join(' ')}
      data-selected={variant === 'neutral' && active ? '' : undefined}
      type={type ?? 'button'}
      size={SIZE[size]}
      variant={look.variant}
      color={look.color}
      autoContrast
      {...rest}
    >
      {children}
    </MantineButton>
  );
});
