import { useEffect, useMemo, useState } from 'react';
import { LoadingState } from '../common/LoadingState';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Modal } from '../common/Modal';
import { scheduleService } from '../../services/scheduleService';
import { schedulesV2Service } from '../../services/schedulesV2Service';
import { schedulesV2Keys } from '../../hooks/queries/useSchedulesV2';
import { useAuth } from '../../context/AuthContext';
import { Checkbox, TextInput, Group, Text, Box } from '@mantine/core';
import { Button } from '../common/Button';
import classes from './AttachClientsModal.module.css';

// Attach Clients modal - Steve's mockup (screenshot 10 in Kevin's
// 2026-09-14 review). Opened from the "attach clients" action icon
// on a Schedules row.
//
// Wired end-to-end: Attach button POSTs to /api/v2/schedules/{id}/clients
// and invalidates the list + detail queries so the row re-renders with
// the new client chips.
//
// Per-row status semantics:
//   - "already attached"  = client is in this schedule's clientIds.
//     Checkbox is pre-checked and disabled (they're already on it).
//   - "has own override #<id>" = client owns an override of this
//     schedule. Attaching would be ambiguous. Disabled.
//   - otherwise attachable - checkbox available.

interface Props {
  scheduleId: number | null;
  onClose: () => void;
  /** S3: also list inactive accounts, labelled "(inactive)". Set by the
   *  schedule modal's Clients tab; the overrides page leaves it off. */
  includeInactive?: boolean;
}

export function AttachClientsModal({ scheduleId, onClose, includeInactive = false }: Props) {
  const qc = useQueryClient();
  const auth = useAuth();
  const tenantId = auth.currentTenantId ?? 0;
  const [search, setSearch] = useState('');
  const [debounced, setDebounced] = useState('');
  const [selected, setSelected] = useState<number[]>([]);
  const [error, setError] = useState<string | null>(null);

  // Reset the selection each time the modal opens for a different
  // schedule so leftovers don't leak between rows.
  useEffect(() => {
    setSelected([]);
    setSearch('');
    setDebounced('');
    setError(null);
  }, [scheduleId]);

  useEffect(() => {
    const t = window.setTimeout(() => setDebounced(search.trim()), 250);
    return () => window.clearTimeout(t);
  }, [search]);

  // Detail fetch - gives us the schedule's name + currently-attached
  // client ids (for the "already attached" indicator). Only fires
  // when the modal is open.
  const detailQuery = useQuery({
    queryKey: schedulesV2Keys.detail(tenantId, scheduleId ?? 0),
    queryFn: () => schedulesV2Service.getById(scheduleId!),
    enabled: scheduleId != null && scheduleId > 0,
    staleTime: 60_000,
    retry: false,
  });

  // Client search - 50 rows per response, live server-side match.
  const clientsQuery = useQuery({
    queryKey: ['schedules-v2-attach-search', tenantId, debounced, includeInactive],
    queryFn: () => scheduleService.searchClients(debounced, 50, includeInactive).then((r) => r.response),
    enabled: scheduleId != null,
    staleTime: 30_000,
  });

  const attachedIds = useMemo(
    () => new Set(detailQuery.data?.clientIds ?? []),
    [detailQuery.data],
  );

  // For Phase 1 we don't yet know which clients have overrides of the
  // current base (needs a new endpoint). We render the field as a
  // placeholder so Steve can see the intent; when the "list clients
  // with override of base X" endpoint lands it drops in.
  const overrideByClient = new Map<number, string>();

  const options = clientsQuery.data ?? [];
  const selectedSet = new Set(selected);
  const toggle = (id: number) => {
    if (attachedIds.has(id)) return; // already-attached rows are non-toggleable
    if (overrideByClient.has(id)) return;
    if (selectedSet.has(id)) setSelected(selected.filter((v) => v !== id));
    else setSelected([...selected, id]);
  };

  const attachMut = useMutation({
    mutationFn: (clientIds: number[]) =>
      schedulesV2Service.attachClients(scheduleId!, clientIds),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: schedulesV2Keys.listAll(tenantId) });
      if (scheduleId != null) {
        qc.invalidateQueries({ queryKey: schedulesV2Keys.detail(tenantId, scheduleId) });
      }
      onClose();
    },
    onError: (e: Error) => setError(e.message),
  });

  // Spec 6.1 rule 2: the operator-facing verb is "configure for", not
  // "attach". The endpoints keep their attach/detach verbs, which is what the
  // audit trail on link rows records.
  const title = detailQuery.data
    ? `Configure #${detailQuery.data.scheduleId} for clients`
    : 'Configure for clients';
  const subtitle = detailQuery.data
    ? `"${detailQuery.data.name}" - each client you tick has this schedule `
      + `configured for it. On a schedule every client can book, that changes `
      + `what those clients see, not who is allowed.`
    : '';

  return (
    <Modal
      open={scheduleId != null}
      onClose={onClose}
      title={title}
      size="lg"
      loading={detailQuery.isLoading || attachMut.isPending}
      loadingMessage={attachMut.isPending ? 'Attaching...' : 'Loading schedule...'}
      footer={
        <Group gap={0} justify="space-between" wrap="nowrap" w="100%">
          <Text component="span" fz="xs" className={classes.text1}>
            {error
              ? <Text component="span" c="red">{error}</Text>
              : selected.length === 0 ? 'Nothing selected' : `${selected.length} to attach`}
          </Text>
          <Group gap={8} align="stretch" wrap="nowrap">
            <Button variant="neutral" size="sm"
              type="button"
              onClick={onClose}
            >
              Cancel
            </Button>
            <Button variant="primary" size="sm"
              type="button"
              onClick={() => attachMut.mutate(selected)}
              disabled={selected.length === 0 || attachMut.isPending}
            >
              {attachMut.isPending ? 'Attaching...' : 'Attach'}
            </Button>
          </Group>
        </Group>
      }
    >
      {subtitle && (
        <Text component="p" fz="xs" mb="sm" className={classes.text1}>{subtitle}</Text>
      )}

      <Box mb={8}>
        <TextInput w="100%"
          type="search"
          autoFocus
          placeholder="Search clients by name or code..."
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      </Box>

      <Box mah={384} bd="1px solid var(--dd-outline-variant)" bdrs="sm" className={classes.box1}>
        {clientsQuery.isLoading && (
          <LoadingState>Loading clients...</LoadingState>
        )}
        {clientsQuery.isError && (
          <Box p="md" fz="xs" c="red" ta="center">
            Failed to load clients: {(clientsQuery.error as Error).message}
          </Box>
        )}
        {options.length === 0 && !clientsQuery.isLoading && (
          <Box p="md" fz="xs" ta="center" className={classes.text1}>No clients match.</Box>
        )}
        {options.map((c) => {
          const isAttached = attachedIds.has(c.id);
          const overrideOf = overrideByClient.get(c.id);
          const isDisabled = isAttached || !!overrideOf;
          const isChecked = isAttached || selectedSet.has(c.id);
          return (
            <label
              key={c.id}
              className={`${classes.label1} ${
                isDisabled ? classes.label2 : classes.label3
              }`}
            >
              <Checkbox
                size="xs"
                checked={isChecked}
                disabled={isDisabled}
                onChange={() => toggle(c.id)}
              />
              <Text component="span" flex={1} fw={500} className={classes.text2}>{c.name}</Text>
              {isAttached && (
                <Text component="span" fs="italic" className={classes.text3}>already attached</Text>
              )}
              {overrideOf && (
                <Text component="span" c="orange" fs="italic" className={classes.text4}>has own override {overrideOf}</Text>
              )}
            </label>
          );
        })}
      </Box>
    </Modal>
  );
}
