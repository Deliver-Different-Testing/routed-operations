import { useEffect, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { DrawerShell } from '../dialog/DrawerShell';
import { schedulesV2Service } from '../../services/schedulesV2Service';
import type { ScheduleGroupSummary } from '../../services/scheduleService';
import { schedulesV2Keys } from '../../hooks/queries/useSchedulesV2';
import { useAuth } from '../../context/AuthContext';
import { Checkbox, TextInput, Group, Text, Box } from '@mantine/core';
import { Button } from '../common/Button';
import classes from './CopyScheduleModal.module.css';

// Copy Schedule modal. Replaces the previous window.prompt() flow that
// only surfaced a bare "new name" input. This modal shows the source
// (name + id + client codes preview), a validated New name input
// seeded from "{source} (copy)", and a Copy button that hits
// POST /api/v2/schedules/{id}/copy. On success the list query is
// invalidated so the new schedule shows up in the table.

interface Props {
  source: ScheduleGroupSummary | null;
  onClose: () => void;
  onSuccess?: () => void;
}

export function CopyScheduleModal({ source, onClose, onSuccess }: Props) {
  const qc = useQueryClient();
  const auth = useAuth();
  const tenantId = auth.currentTenantId ?? 0;
  const [newName, setNewName] = useState('');
  const [copyClientLinks, setCopyClientLinks] = useState(false);
  // D4: a copy starts inactive unless the operator ticks Activate.
  const [activate, setActivate] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const seedName = source ? `${source.name ?? `Schedule #${source.scheduleId}`} (copy)` : '';

  useEffect(() => {
    setNewName(seedName);
    setCopyClientLinks(false);
    setActivate(false);
    setError(null);
    // seedName follows source.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source]);

  // Anything the operator changed would be lost by closing.
  const dirty = source != null && (newName !== seedName || copyClientLinks || activate);

  const copyMut = useMutation({
    mutationFn: (name: string) =>
      schedulesV2Service.copy(source!.scheduleId, name, [], { copyClientLinks, isActive: activate }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: schedulesV2Keys.listAll(tenantId) });
      onSuccess?.();
      onClose();
    },
    onError: (e: Error) => setError(e.message),
  });

  const submit = () => {
    const trimmed = newName.trim();
    if (!trimmed) { setError('New name is required.'); return; }
    if (source && trimmed === (source.name ?? '').trim()) {
      setError('New name must differ from the source name.'); return;
    }
    copyMut.mutate(trimmed);
  };

  return (
    <DrawerShell
      opened={source != null}
      onClose={onClose}
      panelKey="copy-schedule"
      title={source ? `Copy schedule #${source.scheduleId}` : 'Copy schedule'}
      dirty={dirty}
      saving={copyMut.isPending}
      loadingMessage="Copying schedule..."
      footer={(requestClose) => (
        <Group gap={8} justify="flex-end" wrap="nowrap" w="100%">
          {error && <Text component="span" fz="xs" c="red" mr="auto">{error}</Text>}
          <Button variant="neutral" size="sm"
            type="button"
            onClick={requestClose}
          >
            Cancel
          </Button>
          <Button variant="primary" size="sm"
            type="button"
            onClick={submit}
            disabled={!source || copyMut.isPending || !newName.trim()}
          >
            Copy
          </Button>
        </Group>
      )}
    >
      {source && (
        <Box className={classes.box1}>
          <section className={classes.section1}>
            <Box fz="xs" tt="uppercase" mb={4} className={classes.box2}>Source</Box>
            <Box fz="sm" fw={500} className={classes.box3}>
              {source.name ?? `Schedule #${source.scheduleId}`}
            </Box>
            <Box fz="xs" mt={2} className={classes.box4}>
              #{source.scheduleId}
              {source.regionName && <> · destination {source.regionName}</>}
              {source.clientCount > 0 && <> · {source.clientCount} client{source.clientCount === 1 ? '' : 's'}</>}
            </Box>
          </section>

          <label className={classes.label1}>
            <Text component="span" fz="xs" tt="uppercase" className={classes.box2}>New name</Text>
            <TextInput mt={4} w="100%"
              type="text"
              autoFocus
              data-autofocus
              value={newName}
              onChange={(e) => { setNewName(e.target.value); setError(null); }}
              onKeyDown={(e) => { if (e.key === 'Enter') submit(); }}
            />
          </label>

          <label className={classes.label2}>
            <Checkbox
              size="xs"
              checked={copyClientLinks}
              disabled={source.clientCount === 0}
              onChange={(e) => setCopyClientLinks(e.target.checked)}
            />
            <span className={source.clientCount === 0 ? classes.box4 : classes.box3}>
              Also link the source's {source.clientCount} client{source.clientCount === 1 ? '' : 's'}
            </span>
          </label>

          <label className={classes.label2}>
            <Checkbox
              size="xs"
              checked={activate}
              onChange={(e) => setActivate(e.target.checked)}
            />
            <Text component="span" className={classes.box3}>Activate the copy now</Text>
          </label>

          <Text component="p" fz="xs" fs="italic" className={classes.box4}>
            The copy inherits the source's day windows, linehauls, zones, delivery route, display
            name and booking settings. It is created for specific clients, not as a default, so
            nobody can book it until you link a client or set it to all clients. It also starts
            inactive unless you tick Activate, so it cannot be booked while you check it.
          </Text>
        </Box>
      )}
    </DrawerShell>
  );
}
