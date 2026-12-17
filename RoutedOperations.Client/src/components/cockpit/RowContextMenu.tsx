import { Menu } from '@mantine/core';
import { useEffect } from 'react';
import classes from './RowContextMenu.module.css';
import { iconForMenuLabel } from '../common/contextMenuIcons';

export interface ContextMenuItem {
  label: string;
  onClick: () => void;
  danger?: boolean;
  disabled?: boolean;
  separatorAfter?: boolean;
}

interface Props {
  clientX: number | null;
  clientY: number | null;
  title?: string;
  items: ContextMenuItem[];
  onClose: () => void;
}

/**
 * Generic row-level context menu. Panels render one of these when the
 * operator right-clicks a row, seeded with per-row action items. Closes on
 * Escape or outside click. Built on a controlled Mantine Menu anchored to a
 * zero-size fixed target at the click point; floating-ui keeps it in the
 * viewport. Right-clicks on other rows REPLACE the coordinates atomically via
 * their own row-level handler, so no document-level contextmenu listener.
 *
 * Legacy analogue: the runListMenu / runBuilderMenu / jobListMenu /
 * groupedJobsMenu / detailAddressMenu / voidRunBuilderMenu bindings in
 * homeView.html, each pointing at an angular-context-menu directive.
 */
export function RowContextMenu({ clientX, clientY, title, items, onClose }: Props) {
  const open = clientX != null && clientY != null;
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (clientX == null || clientY == null) return null;

  return (
    <Menu
      opened
      onClose={onClose}
      position="bottom-start"
      offset={0}
      shadow="md"
      withinPortal
      closeOnItemClick={false}
      closeOnEscape={false}
      transitionProps={{ duration: 0 }}
      zIndex={50}
    >
      <Menu.Target>
        <span
          aria-hidden="true"
          style={{ position: 'fixed', top: clientY, left: clientX, width: 0, height: 0 }}
        />
      </Menu.Target>
      <Menu.Dropdown
        className={classes.c1}
        onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); }}
      >
        {title && <Menu.Label className={classes.c2}>{title}</Menu.Label>}
        {items.map((item, i) => (
          <div key={i}>
            <Menu.Item
              disabled={item.disabled}
              leftSection={iconForMenuLabel(item.label)}
              onClick={() => { item.onClick(); onClose(); }}
              data-danger={item.danger ? 'true' : undefined}
              className={item.danger ? classes.c3 : undefined}
            >
              {item.label}
            </Menu.Item>
            {item.separatorAfter && <Menu.Divider />}
          </div>
        ))}
      </Menu.Dropdown>
    </Menu>
  );
}
