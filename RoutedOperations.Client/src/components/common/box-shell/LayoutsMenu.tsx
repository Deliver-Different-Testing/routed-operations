import { useState } from 'react';
import { Button, Group, Menu, Modal, TextInput } from '@mantine/core';
import { Check, Columns3, LayoutDashboard, Plus, RotateCcw, Trash2 } from 'lucide-react';
import { Icon } from '../icon/Icon';
import type { UseBoxLayoutResult } from './useBoxLayout';
import { DropdownChevron } from '../DropdownChevron';

interface LayoutsMenuProps {
  boxLayout: UseBoxLayoutResult;
  columnEditMode: boolean;
  onToggleColumnEditMode: () => void;
}

const MAX_NAME = 100;

/**
 * Pick, create, delete and reset a page's saved layouts. The Default layout is
 * read-only; a new layout starts as a copy of the current one, and every drag
 * or resize on a custom layout is kept on it and synced to the person's account.
 */
export function LayoutsMenu({ boxLayout, columnEditMode, onToggleColumnEditMode }: LayoutsMenuProps) {
  const { layouts, currentLayoutName, isDefaultLayout } = boxLayout;
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState('');

  const trimmed = name.trim();
  const taken = layouts.some((l) => l.name.toLowerCase() === trimmed.toLowerCase());
  const error = !trimmed ? null : taken ? 'You already have a layout with that name.' : null;

  const create = () => {
    if (!trimmed || taken) return;
    boxLayout.addLayout(trimmed);
    setNaming(false);
    setName('');
  };

  return (
    <>
      <Menu position="bottom-end" withinPortal>
        <Menu.Target>
          <Button variant="default" size="xs" leftSection={<Icon lucide={LayoutDashboard} size={14} />} rightSection={<DropdownChevron size={14} />} aria-label="Layouts">
            Layout: {currentLayoutName}
          </Button>
        </Menu.Target>
        <Menu.Dropdown>
          <Menu.Label>Your layouts</Menu.Label>
          {layouts.map((layout, index) => (
            <Menu.Item
              key={layout.name}
              leftSection={layout.name === currentLayoutName ? <Icon lucide={Check} size={14} /> : <span style={{ width: 14 }} />}
              rightSection={
                index > 0 ? (
                  <Trash2
                    size={14}
                    aria-label={`Delete ${layout.name}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      boxLayout.deleteLayoutByIndex(index);
                    }}
                  />
                ) : null
              }
              onClick={() => boxLayout.loadLayoutByIndex(index)}
            >
              {layout.name}
            </Menu.Item>
          ))}
          <Menu.Divider />
          <Menu.Item leftSection={<Icon lucide={Plus} size={14} />} onClick={() => setNaming(true)}>
            Save as new layout...
          </Menu.Item>
          <Menu.Item
            leftSection={<Icon lucide={Columns3} size={14} />}
            disabled={isDefaultLayout}
            onClick={onToggleColumnEditMode}
          >
            {columnEditMode ? 'Done editing columns' : 'Edit columns'}
          </Menu.Item>
          <Menu.Item leftSection={<Icon lucide={RotateCcw} size={14} />} disabled={isDefaultLayout} onClick={boxLayout.resetCurrentLayout}>
            Reset this layout
          </Menu.Item>
        </Menu.Dropdown>
      </Menu>

      <Modal opened={naming} onClose={() => setNaming(false)} title="Save as new layout" size="sm">
        <TextInput
          data-autofocus
          label="Layout name"
          description="Starts as a copy of the layout you are on. Drag and resize panels to change it."
          value={name}
          maxLength={MAX_NAME}
          error={error}
          onChange={(e) => setName(e.currentTarget.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') create(); }}
        />
        <Group justify="flex-end" mt="md">
          <Button variant="default" onClick={() => setNaming(false)}>Cancel</Button>
          <Button onClick={create} disabled={!trimmed || taken}>Save layout</Button>
        </Group>
      </Modal>
    </>
  );
}
