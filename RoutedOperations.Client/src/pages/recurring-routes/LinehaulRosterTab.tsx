import { useCallback, useEffect, useMemo, useState } from 'react';
import { LoadingState } from '../../components/common/LoadingState';
import { RosterPickerModal } from '@/components/tenant/RosterPickerModal';
import { TargetTypeChip } from '@/components/tenant/TargetTypeChip';
import { AssignTargetValue } from '@/components/common/AssignTargetPicker';
import {
  linehaulService,
  extractLinehaulError,
  LinehaulRosterGrid,
  LinehaulRosterRow,
} from '@/services/linehaulService';
import { useSharedTargets } from './SharedTargetsContext';
import { Checkbox, NativeSelect, TextInput, UnstyledButton, Box, Group, Text, Table } from '@mantine/core';
import styles from './LinehaulRosterTab.module.css';
import { NoData } from '../../components/common/no-data';

// Linehaul Roster tab (Recurring Routes spec 4 + Fixes 6). Run x Day target grid
// backed by Dispatch_LinehaulRunRoster. Each cell can be a Courier, Agent, or
// Network Partner (Fixes 6), recurring weekly (1=Mon..7=Sun) in v1. Editing a
// cell never touches the run's own default target.

const DAYS: { dow: number; label: string }[] = [
  { dow: 1, label: 'Mon' },
  { dow: 2, label: 'Tue' },
  { dow: 3, label: 'Wed' },
  { dow: 4, label: 'Thu' },
  { dow: 5, label: 'Fri' },
  { dow: 6, label: 'Sat' },
  { dow: 7, label: 'Sun' },
];

export function LinehaulRosterTab() {
  const [grid, setGrid] = useState<LinehaulRosterGrid | null>(null);
  // Shared with the other tabs - one fetch per page load.
  const { targets } = useSharedTargets();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<{ runId: number; dow: number } | null>(null);

  const [runSearch, setRunSearch] = useState('');
  const [driverFilter, setDriverFilter] = useState<number>(0);
  const [activeOnly, setActiveOnly] = useState(false);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setGrid(await linehaulService.rosterGrid());
    } catch (e: unknown) {
      setError(extractLinehaulError(e, 'Couldn’t load roster'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { refresh(); }, [refresh]);

  const rows = useMemo(() => {
    if (!grid) return [];
    const q = runSearch.trim().toLowerCase();
    return grid.rows.filter((r) => {
      if (activeOnly && !r.active) return false;
      if (q && !r.runName.toLowerCase().includes(q)) return false;
      if (driverFilter > 0 && !r.cells.some((c) => c.courierId === driverFilter)) return false;
      return true;
    });
  }, [grid, runSearch, driverFilter, activeOnly]);

  const saveCell = async (row: LinehaulRosterRow, dow: number, value: AssignTargetValue | null) => {
    const cell = row.cells.find((c) => c.dayOfWeek === dow) ?? null;
    setEditing(null);
    try {
      if (value === null) {
        if (cell) await linehaulService.deleteRosterCell(cell.rosterId);
        else return;
      } else {
        if (cell && cell.targetType === value.type && cell.targetId === value.id) return;
        await linehaulService.upsertRosterCell({ linehaulRunId: row.runId, dayOfWeek: dow, targetType: value.type, targetId: value.id });
      }
      await refresh();
    } catch (e: unknown) {
      setError(extractLinehaulError(e, 'Couldn’t update roster cell'));
    }
  };

  if (loading) {
    return <LoadingState>Loading roster...</LoadingState>;
  }

  const editRow = editing ? grid?.rows.find((r) => r.runId === editing.runId) ?? null : null;
  const editCell = editRow && editing ? editRow.cells.find((c) => c.dayOfWeek === editing.dow) ?? null : null;
  const editValue: AssignTargetValue | null = editCell?.targetType && editCell?.targetId
    ? { type: editCell.targetType, id: editCell.targetId }
    : (editRow?.defaultTargetType && editRow?.defaultTargetId
        ? { type: editRow.defaultTargetType, id: editRow.defaultTargetId }
        : null);

  return (
    <Box className={styles.s2}>
      {error && <Box bdrs="sm" bd="1px solid var(--dd-outline-variant)" px="md" py="sm" fz="sm" className={styles.s3}>{error}</Box>}

      <Group gap={8}>
        <TextInput w={192} value={runSearch} onChange={(e) => setRunSearch(e.target.value)} placeholder="Search runs..." />
        <NativeSelect value={driverFilter} onChange={(e) => setDriverFilter(Number(e.target.value))}>
          <option value={0}>All drivers</option>
          {grid?.couriers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </NativeSelect>
        <label className={styles.s4}>
          <Checkbox size="xs" checked={activeOnly} onChange={(e) => setActiveOnly(e.target.checked)} />
          Active runs only
        </label>
      </Group>

      <Box bdrs="var(--mantine-radius-card)" bd="1px solid var(--dd-outline-variant)" className={styles.s5}>
        {(grid?.rows.length ?? 0) === 0 ? (
          <Box p={40} ta="center" fz="sm" className={styles.s6}>
            No linehaul runs yet - create one on the <strong>Linehaul</strong> tab first.
          </Box>
        ) : rows.length === 0 ? (
          <NoData title="No runs match" message="Change or clear the filters to see more runs." />
        ) : (
          <Table className={styles.s7}>
            <Table.Caption className={styles.srOnly}>Who is rostered on each linehaul run, by day of the week</Table.Caption>
            <Table.Thead className={styles.s8}>
              <Table.Tr className={styles.s9}>
                <Table.Th scope="col" className={`${styles.s10} ${styles.stickyCol}`}>Run</Table.Th>
                {DAYS.map((d) => <Table.Th key={d.dow} scope="col" className={styles.s11}>{d.label}</Table.Th>)}
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {rows.map((row) => (
                <Table.Tr key={row.runId} className={styles.s12}>
                  <Table.Th scope="row" fw="inherit" ta="left" className={`${styles.s13} ${styles.stickyCol}`}>
                    <Box fw={500} className={styles.s14}>{row.runName}</Box>
                    <Box className={styles.s15}>{row.fromDepotName || '-'} {'→'} {row.toDepotName || '-'}</Box>
                  </Table.Th>
                  {DAYS.map((d) => {
                    const cell = row.cells.find((c) => c.dayOfWeek === d.dow) ?? null;
                    return (
                      <Table.Td key={d.dow} className={styles.s16}>
                        <UnstyledButton
                          onClick={() => setEditing({ runId: row.runId, dow: d.dow })}
                          className={`${styles.cellBtn} ${cell?.targetName ? styles.cellBtnSet : styles.cellBtnEmpty}`}
                          title="Click to assign a Courier / Agent / NP"
                        >
                          {cell?.targetName ? (
                            <>
                              <span>{cell.targetName}</span>
                              {cell.targetType && <TargetTypeChip type={cell.targetType} />}
                            </>
                          ) : '- ·'}
                          <Text component="span" className={styles.s17}>{'▾'}</Text>
                        </UnstyledButton>
                      </Table.Td>
                    );
                  })}
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        )}
      </Box>

      {editing && editRow && (
        <RosterPickerModal
          title={`${editRow.runName} - ${DAYS.find((x) => x.dow === editing.dow)?.label} assignment`}
          targets={targets}
          value={editValue}
          onClose={() => setEditing(null)}
          onSave={(v) => saveCell(editRow, editing.dow, v)}
        />
      )}

      <Text component="p" className={styles.s18}>
        Recurring weekly roster. Editing a cell does not change the run's own default target - set that on the Linehaul tab.
        Date-specific overrides arrive in a later update.
      </Text>
    </Box>
  );
}
