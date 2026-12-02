import { useState } from 'react';
import { TextInput, UnstyledButton, Box, Group } from '@mantine/core';
import type { FilterPreset } from '../../lib/filterPresets';
import { Button } from '../common/Button';
import classes from './FilterPresetsMenu.module.css';

interface Props {
  presets: FilterPreset[];
  onSave: (name: string) => void;
  onLoad: (preset: FilterPreset) => void;
  onDelete: (name: string) => void;
}

/**
 * Filter preset dropdown - Plan §Phase 3 §7. Mirrors the LayoutMenu pattern
 * so operators find both in the same place. Persistence is localStorage;
 * server-side upgrade path is described in lib/filterPresets.ts.
 */
export function FilterPresetsMenu({ presets, onSave, onLoad, onDelete }: Props) {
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
        title="Save or recall a filter preset"
      >
        Presets
      </Button>
      {open && (
        <Box
          pos="absolute" right={0} mt={4} miw={224} bd="1px solid var(--dd-outline-variant)" bdrs="sm" fz="xs" className={classes.c1}
          onClick={(e) => e.stopPropagation()}
        >
          <Box px="sm" py={6} tt="uppercase" className={classes.c2}>
            Filter Presets
          </Box>

          {presets.length === 0 && (
            <Box px="sm" py={8} fs="italic" className={classes.c3}>No presets saved yet.</Box>
          )}

          {presets.map((p) => (
            <Group key={p.name} gap={0} wrap="nowrap" className={classes.c4}>
              <UnstyledButton
                type="button"
                onClick={() => { onLoad(p); setOpen(false); }}
                flex={1} ta="left" px="sm" py={6} className={classes.c5}
                title={`Regions: ${p.filters.regionIds.length}, Clients: ${p.filters.clientIds.length}, Speeds: ${p.filters.speeds.length}, OurRefs: ${p.filters.ourRefs.length}`}
              >
                {p.name}
              </UnstyledButton>
              <UnstyledButton
                type="button"
                onClick={() => {
                  if (confirm(`Delete preset "${p.name}"?`)) onDelete(p.name);
                }}
                px={8} py={6} className={classes.c6}
                title="Delete this preset"
              >
                x
              </UnstyledButton>
            </Group>
          ))}

          <Box className={classes.c7}>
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
                  placeholder="Preset name"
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
                w="100%" ta="left" px="sm" py={6} fw={500} className={classes.c5}
              >
                + Save current filters...
              </UnstyledButton>
            )}
          </Box>
        </Box>
      )}
    </Box>
  );
}
