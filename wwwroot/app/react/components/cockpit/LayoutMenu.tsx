import { useState } from 'react';
import { TextInput, UnstyledButton } from '@mantine/core';
import type { CockpitLayout } from '../../lib/layouts';
import { DEFAULT_LAYOUT } from '../../lib/layouts';
import { Button } from '../common/Button';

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
    <div className="relative">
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
        <div
          className="absolute right-0 top-full mt-1 min-w-56 bg-[color:var(--dd-surface-container)] border border-[color:var(--dd-outline-variant)] rounded shadow-lg z-40 text-xs"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="px-3 py-1.5 border-b border-[color:var(--dd-outline-variant)] bg-[color:var(--mantine-color-default-hover)] text-[color:var(--mantine-color-dimmed)] uppercase tracking-wide text-[10px]">
            Layouts
          </div>

          <UnstyledButton
            type="button"
            onClick={() => { onLoad(DEFAULT_LAYOUT); setOpen(false); }}
            className="w-full text-left px-3 py-1.5 hover:bg-[color:var(--mantine-color-default-hover)]"
          >
            Reset to default
          </UnstyledButton>

          {layouts.map((l) => (
            <div key={l.name} className="flex items-center border-t border-[color:var(--dd-outline-variant)]">
              <UnstyledButton
                type="button"
                onClick={() => { onLoad(l); setOpen(false); }}
                className="flex-1 text-left px-3 py-1.5 hover:bg-[color:var(--mantine-color-default-hover)]"
              >
                {l.name}
              </UnstyledButton>
              <UnstyledButton
                type="button"
                onClick={() => {
                  if (confirm(`Delete layout "${l.name}"?`)) onDelete(l.name);
                }}
                className="px-2 py-1.5 text-[color:var(--mantine-color-error)] hover:bg-[color:var(--mantine-color-red-light)]"
                title="Delete this layout"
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
                  placeholder="Layout name"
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
                + Save current layout...
              </UnstyledButton>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
