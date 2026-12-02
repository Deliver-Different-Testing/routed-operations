import { useState } from 'react';
import { TextInput, UnstyledButton, Box, Group } from '@mantine/core';
import type { CockpitLayout } from '../../lib/layouts';
import { DEFAULT_LAYOUT } from '../../lib/layouts';
import { Button } from '../common/Button';
import classes from './LayoutMenu.module.css';

interface Props {
  layouts: CockpitLayout[];
  onSave: (name: string) => void;
  onLoad: (layout: CockpitLayout) => void;
  onDelete: (name: string) => void;
}

/**
 * Dropdown menu at the top of the cockpit for saving / loading / deleting
 * named panel layouts. Direct port of the legacy Save Layout / Load Layout
 * dropdown from homeView.html.
 */
export function LayoutMenu({ layouts, onSave, onLoad, onDelete }: Props) {
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [name, setName] = useState('');

  const commit = () => {
    const clean = name.trim();
    if (!clean) return;
    onSave(clean);
    setName('');
    setSaving(false);
    setOpen(false);
  };

  return (
    <Box pos="relative">
      <Button
        variant="neutral"
        size="sm"
        onClick={() => setOpen((v) => !v)}
        active={open}
        title="Save or restore a panel layout"
      >
        Layout
      </Button>
      {open && (
        <Box
          pos="absolute" right={0} mt={4} miw={224} bd="1px solid var(--dd-outline-variant)" bdrs="sm" fz="xs" className={classes.c1}
          onClick={(e) => e.stopPropagation()}
        >
          <Box px="sm" py={6} tt="uppercase" className={classes.c2}>
            Layouts
          </Box>

          <UnstyledButton
            type="button"
            onClick={() => { onLoad(DEFAULT_LAYOUT); setOpen(false); }}
            w="100%" ta="left" px="sm" py={6} className={classes.c3}
          >
            Reset to default
          </UnstyledButton>

          {layouts.map((l) => (
            <Group key={l.name} gap={0} wrap="nowrap" className={classes.c4}>
              <UnstyledButton
                type="button"
                onClick={() => { onLoad(l); setOpen(false); }}
                flex={1} ta="left" px="sm" py={6} className={classes.c3}
              >
                {l.name}
              </UnstyledButton>
              <UnstyledButton
                type="button"
                onClick={() => {
                  if (confirm(`Delete layout "${l.name}"?`)) onDelete(l.name);
                }}
                px={8} py={6} className={classes.c5}
                title="Delete this layout"
              >
                x
              </UnstyledButton>
            </Group>
          ))}

          <Box className={classes.c6}>
            {saving ? (
              <Group gap={4} align="stretch" wrap="nowrap" p={8}>
                <TextInput
                  autoFocus
                  size="xs"
                  value={name}
                  onChange={(e) => setName(e.currentTarget.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') commit();
                    if (e.key === 'Escape') { setSaving(false); setName(''); }
                  }}
                  placeholder="Layout name"
                  flex={1}
                />
                <Button variant="primary" size="sm" onClick={commit}>
                  Save
                </Button>
              </Group>
            ) : (
              <UnstyledButton
                type="button"
                onClick={() => setSaving(true)}
                w="100%" ta="left" px="sm" py={6} fw={500} className={classes.c3}
              >
                + Save current layout...
              </UnstyledButton>
            )}
          </Box>
        </Box>
      )}
    </Box>
  );
}
