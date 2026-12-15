import { EllipsisVertical } from 'lucide-react';
import { Icon } from '../common/icon/Icon';
import { ActionIcon, Menu } from '@mantine/core';

// Row-overflow (kebab) menu for table rows whose whole body is clickable
// (Recurring Routes Fixes 3/4). Folds the leftover action(s) (Copy, etc.)
// into a popover so a dedicated column isn't needed. The wrapper stops click
// and keydown propagation so opening the menu (or picking an item) never
// also fires the row's onClick that opens the edit panel.
//
// Mantine's Menu portals the dropdown, so it escapes the table wrapper's
// `overflow-hidden` and flips upward when low on space.

export interface RowAction {
  label: string;
  onClick: () => void;
  danger?: boolean;
  disabled?: boolean;
}

export function RowActionsMenu({ actions, label = 'Row actions' }: { actions: RowAction[]; label?: string }) {
  if (actions.length === 0) return null;

  return (
    <span
      style={{ display: 'inline-block' }}
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => e.stopPropagation()}
    >
      <Menu position="bottom-end" width={160} withinPortal>
        <Menu.Target>
          <ActionIcon variant="subtle" color="gray" radius="xl" aria-label={label}>
            <Icon lucide={EllipsisVertical} size={20} aria-hidden />
          </ActionIcon>
        </Menu.Target>
        <Menu.Dropdown>
          {actions.map((a) => (
            <Menu.Item key={a.label} color={a.danger ? 'red' : undefined} fz={13} onClick={a.onClick} disabled={a.disabled}>
              {a.label}
            </Menu.Item>
          ))}
        </Menu.Dropdown>
      </Menu>
    </span>
  );
}
