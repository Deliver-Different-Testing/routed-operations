import { useEffect, useMemo, useRef, useState } from 'react';
import { Button as MButton, Group, Paper, Text, TextInput, UnstyledButton } from '@mantine/core';
import type { AssignableTarget, AssignableTargets, AssignTargetType } from '@/services/recurringRouteService';

// Inline Courier / Agent / NP picker. Mirrors the Configurator control:
// a type toggle + searchable dropdown filtered to the chosen type. NP = an
// agent with IsNetworkPartner = 1 (server-side split into targets.nps).

const TYPES: { key: AssignTargetType; label: string }[] = [
  { key: 'Courier', label: 'Courier' },
  { key: 'Agent', label: 'Agent' },
  { key: 'NetworkPartner', label: 'NP' },
];

const PLACEHOLDER: Record<AssignTargetType, string> = {
  Courier: 'Search courier...',
  Agent: 'Search agent...',
  NetworkPartner: 'Search Network Partner...',
};

export interface AssignTargetValue {
  type: AssignTargetType;
  id: number;
}

interface Props {
  targets: AssignableTargets | null;
  value: AssignTargetValue | null;
  onChange: (v: AssignTargetValue | null) => void;
}

export function AssignTargetPicker({ targets, value, onChange }: Props) {
  const [type, setType] = useState<AssignTargetType>(value?.type ?? 'Courier');
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const boxRef = useRef<HTMLDivElement>(null);

  const list: AssignableTarget[] = useMemo(() => {
    if (!targets) return [];
    switch (type) {
      case 'Agent': return targets.agents;
      case 'NetworkPartner': return targets.nps;
      default: return targets.couriers;
    }
  }, [targets, type]);

  const selected = useMemo(
    () => (value && value.type === type ? list.find((t) => t.id === value.id) ?? null : null),
    [value, type, list],
  );

  useEffect(() => {
    setQuery(selected ? selected.name : '');
  }, [selected]);

  useEffect(() => {
    const onDoc = (e: MouseEvent) => {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, []);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q || (selected && q === selected.name.toLowerCase())) return list;
    return list.filter((t) => t.name.toLowerCase().includes(q) || t.hint.toLowerCase().includes(q));
  }, [query, list, selected]);

  const pickType = (t: AssignTargetType) => {
    if (t === type) return;
    setType(t);
    setQuery('');
    setOpen(true);
    onChange(null);
  };

  const pick = (t: AssignableTarget) => {
    onChange({ type, id: t.id });
    setQuery(t.name);
    setOpen(false);
  };

  const clear = () => {
    onChange(null);
    setQuery('');
  };

  return (
    <div ref={boxRef}>
      <Paper withBorder radius="sm" p={4} mb="xs" w="fit-content" bg="var(--dd-surface)">
        <Group gap={4} wrap="nowrap">
          {TYPES.map((t) => (
            <MButton
              key={t.key}
              type="button"
              size="compact-sm"
              variant={type === t.key ? 'white' : 'subtle'}
              color={type === t.key ? 'dark' : 'gray'}
              onClick={() => pickType(t.key)}
              style={type === t.key ? { boxShadow: 'var(--mantine-shadow-xs)' } : undefined}
            >
              {t.label}
            </MButton>
          ))}
        </Group>
      </Paper>

      <div style={{ position: 'relative' }}>
        <TextInput
          value={query}
          onChange={(e) => { setQuery(e.currentTarget.value); setOpen(true); }}
          onFocus={() => setOpen(true)}
          placeholder={PLACEHOLDER[type]}
          rightSection={selected ? (
            <UnstyledButton type="button" onClick={clear} title="Clear" fz="lg" c="dimmed" lh={1}>x</UnstyledButton>
          ) : undefined}
        />
        {open && filtered.length > 0 && (
          <Paper
            withBorder
            shadow="md"
            radius="sm"
            style={{ position: 'absolute', zIndex: 20, marginTop: 4, width: '100%', maxHeight: 224, overflowY: 'auto' }}
          >
            {filtered.slice(0, 50).map((t) => (
              <UnstyledButton
                key={t.id}
                type="button"
                onClick={() => pick(t)}
                px="sm"
                py={8}
                fz={13}
                w="100%"
                style={{ textAlign: 'left', display: 'flex', justifyContent: 'space-between', gap: 8, borderBottom: '1px solid var(--dd-outline-variant)' }}
              >
                <span>{t.name}</span>
                {t.hint && <Text component="span" fz={11} c="dimmed" style={{ alignSelf: 'center' }}>{t.hint}</Text>}
              </UnstyledButton>
            ))}
          </Paper>
        )}
        {open && targets && filtered.length === 0 && (
          <Paper withBorder shadow="md" radius="sm" px="sm" py={8} style={{ position: 'absolute', zIndex: 20, marginTop: 4, width: '100%' }}>
            <Text fz={12} c="dimmed">
              No {type === 'NetworkPartner' ? 'Network Partners' : type === 'Agent' ? 'agents' : 'couriers'} match.
            </Text>
          </Paper>
        )}
      </div>
    </div>
  );
}
