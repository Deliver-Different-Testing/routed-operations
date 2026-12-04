import { ChevronDown } from 'lucide-react';
import { Icon } from './icon/Icon';

/**
 * The chevron on a button that opens a menu or popover, same as DespatchWeb's
 * HeaderMenuButton and DFRNT CRM's menu buttons: a lucide ChevronDown on the right,
 * turned over while the panel is open. Pass as the button's `rightSection`.
 */
export function DropdownChevron({ open = false, size = 16 }: { open?: boolean; size?: number }) {
  return (
    <Icon
      lucide={ChevronDown}
      size={size}
      aria-hidden
      style={{ transform: open ? 'rotate(180deg)' : undefined, transition: 'transform 120ms ease' }}
    />
  );
}
