import { useState } from 'react';
import { TextInput, UnstyledButton } from '@mantine/core';
import type { FilterPreset } from '../../lib/filterPresets';
import { Button } from '../common/Button';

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
    <div className="relative">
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
        <div
          className="absolute right-0 top-full mt-1 min-w-56 bg-[color:var(--dd-surface-container)] border border-[color:var(--dd-outline-variant)] rounded shadow-lg z-40 text-xs"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="px-3 py-1.5 border-b border-[color:var(--dd-outline-variant)] bg-[color:var(--mantine-color-default-hover)] text-[color:var(--mantine-color-dimmed)] uppercase tracking-wide text-[10px]">
            Filter Presets
          </div>

          {presets.length === 0 && (
            <div className="px-3 py-2 text-[color:var(--mantine-color-dimmed)] italic">No presets saved yet.</div>
          )}

          {presets.map((p) => (
            <div key={p.name} className="flex items-center border-t border-[color:var(--dd-outline-variant)]">
              <UnstyledButton
                type="button"
                onClick={() => { onLoad(p); setOpen(false); }}
                className="flex-1 text-left px-3 py-1.5 hover:bg-[color:var(--mantine-color-default-hover)]"
                title={`Regions: ${p.filters.regionIds.length}, Clients: ${p.filters.clientIds.length}, Speeds: ${p.filters.speeds.length}, OurRefs: ${p.filters.ourRefs.length}`}
              >
                {p.name}
              </UnstyledButton>
              <UnstyledButton
                type="button"
                onClick={() => {
                  if (confirm(`Delete preset "${p.name}"?`)) onDelete(p.name);
                }}
                className="px-2 py-1.5 text-[color:var(--mantine-color-error)] hover:bg-[color:var(--mantine-color-red-light)]"
                title="Delete this preset"
              >
                x
              </UnstyledButton>
            </div>
          ))}

          <div className="border-t border-[color:var(--dd-outline-variant)] bg-[color:var(--mantine-color-default-hover)]">
            {saving ? (
              <div className="p-2 flex gap-1">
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
                  className="flex-1"
                />
                <Button variant="primary" size="sm" onClick={commit}>
                  Save
                </Button>
              </div>
            ) : (
              <UnstyledButton
                type="button"
                onClick={() => setSaving(true)}
                className="w-full text-left px-3 py-1.5 hover:bg-[color:var(--mantine-color-default-hover)] font-medium"
              >
                + Save current filters...
              </UnstyledButton>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
