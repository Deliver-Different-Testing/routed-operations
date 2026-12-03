import { TextInput, UnstyledButton, Text } from '@mantine/core';
import { useMemo, useState } from 'react';
import type { Fleet } from '../../types';
import { Panel } from '../common/Panel';
import classes from './FleetsPanel.module.css';

interface Props {
  fleets: Fleet[];
  search: string;
  onSetSearch: (search: string) => void;
}

/**
 * Fleets panel. Legacy potentialCourierFleets.tpl - lists every fleet the
 * tenant has active, grouped, with each courier draggable onto a run to
 * assign. Search filters both fleet + courier name. Fleets collapse to save
 * vertical space when the operator has 20+ fleets.
 */
export function FleetsPanel({ fleets, search, onSetSearch }: Props) {
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());

  const filtered = useMemo(() => {
    if (!search.trim()) return fleets;
    const needle = search.trim().toLowerCase();
    return fleets
      .map((f) => ({
        ...f,
        couriers: f.couriers.filter((c) =>
          c.displayName.toLowerCase().includes(needle) ||
          (f.fleet ?? '').toLowerCase().includes(needle)),
      }))
      .filter((f) => f.couriers.length > 0 || f.fleet.toLowerCase().includes(needle));
  }, [fleets, search]);

  const toggle = (fleet: string) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(fleet)) next.delete(fleet); else next.add(fleet);
      return next;
    });
  };

  return (
    <Panel
      title={`Fleets (${filtered.length})`}
      actions={
        <TextInput
          type="text"
          size="xs"
          styles={{ input: { height: 24, minHeight: 24 } }}
          value={search}
          onChange={(e) => onSetSearch(e.currentTarget.value)}
          placeholder="Filter..."
          w={96}
        />
      }
    >
      <ul className={classes.c1}>
        {filtered.map((f) => {
          const isCollapsed = collapsed.has(f.fleet);
          return (
            <li key={f.fleet} className={classes.c2}>
              <UnstyledButton
                type="button"
                onClick={() => toggle(f.fleet)}
                w="100%" ta="left" display="flex" fz="sm" fw={500} className={classes.c3}
              >
                <span>
                  <Text component="span" display="inline-block" w={12} className={classes.c4}>{isCollapsed ? '+' : '-'}</Text>
                  {f.fleet}
                </span>
                <Text component="span" fz="xs" fw={400} className={classes.c4}>
                  {f.couriers.length}
                </Text>
              </UnstyledButton>
              {!isCollapsed && (
                <ul className={classes.c5}>
                  {f.couriers.map((c) => (
                    <li
                      key={c.courierId}
                      draggable
                      onDragStart={(e) => {
                        e.dataTransfer.setData('application/x-courier-id', String(c.courierId));
                        e.dataTransfer.effectAllowed = 'copy';
                      }}
                      className={classes.c6}
                      title="Drag onto a run in the Runs list to assign this courier"
                    >
                      {c.displayName}
                    </li>
                  ))}
                </ul>
              )}
            </li>
          );
        })}
        {filtered.length === 0 && (
          <li className={classes.c7}>
            {search.trim() ? 'No fleets match the filter.' : 'No active couriers.'}
          </li>
        )}
      </ul>
    </Panel>
  );
}
