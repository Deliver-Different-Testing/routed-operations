import { useEffect, useMemo, useState } from 'react';
import { LoadingState } from '../common/LoadingState';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { DrawerShell } from '../dialog/DrawerShell';
import { scheduleService } from '../../services/scheduleService';
import { schedulesV2Service } from '../../services/schedulesV2Service';
import { schedulesV2Keys } from '../../hooks/queries/useSchedulesV2';
import { useAuth } from '../../context/AuthContext';
import { messageWithRef } from '../../services/api';
import { Checkbox, TextInput, Group, Text, Box, Pill, SegmentedControl, Select } from '@mantine/core';
import { Button } from '../common/Button';
import {
  allExceptIds, CLIENT_SEARCH_ROWS, listActiveClients, mergeGroup, searchClientGroups, type ClientGroup,
} from './attachSelection';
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
  // 'pick': the ticks are the clients to configure. 'allExcept': the ticks
  // are the exceptions and every other active client is configured.
  const [mode, setMode] = useState<'pick' | 'allExcept'>('pick');
  const [picks, setPicks] = useState<number[]>([]);
  const [exceptions, setExceptions] = useState<number[]>([]);
  const selected = mode === 'pick' ? picks : exceptions;
  const setSelected = mode === 'pick' ? setPicks : setExceptions;
  const [error, setError] = useState<string | null>(null);
  const [groupSearch, setGroupSearch] = useState('');
  const [groupDebounced, setGroupDebounced] = useState('');
  const [groupNote, setGroupNote] = useState<string | null>(null);
  // Names of every client seen in a list, so a pick still has a name after
  // the search moves on.
  const [known, setKnown] = useState<Map<number, string>>(new Map());

  // Reset the selection each time the modal opens for a different
  // schedule so leftovers don't leak between rows.
  useEffect(() => {
    setMode('pick');
    setPicks([]);
    setExceptions([]);
    setSearch('');
    setDebounced('');
    setGroupSearch('');
    setGroupDebounced('');
    setGroupNote(null);
    setError(null);
  }, [scheduleId]);

  useEffect(() => {
    const t = window.setTimeout(() => setDebounced(search.trim()), 250);
    return () => window.clearTimeout(t);
  }, [search]);
  useEffect(() => {
    const t = window.setTimeout(() => setGroupDebounced(groupSearch.trim()), 250);
    return () => window.clearTimeout(t);
  }, [groupSearch]);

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

  // Client search - CLIENT_SEARCH_ROWS per response, live server-side match.
  const clientsQuery = useQuery({
    queryKey: ['schedules-v2-attach-search', tenantId, debounced, includeInactive],
    queryFn: () => scheduleService.searchClients(debounced, CLIENT_SEARCH_ROWS, includeInactive).then((r) => r.response),
    enabled: scheduleId != null,
    staleTime: 30_000,
  });

  // Every active client the caller can see, uncapped: the set "All except"
  // works from, and the names of group members the search has not shown.
  // Fetched only when one of those needs it (2,786 rows on Urgent).
  const needsAll = mode === 'allExcept' || selected.some((id) => !known.has(id));
  const activeQuery = useQuery({
    queryKey: ['schedules-v2-attach-active-clients', tenantId],
    queryFn: () => listActiveClients().then((r) => r.response),
    enabled: scheduleId != null && needsAll,
    staleTime: 30_000,
    retry: false,
  });
  const allLoaded = activeQuery.data != null;

  const groupsQuery = useQuery({
    queryKey: ['schedules-v2-attach-groups', tenantId, groupDebounced],
    queryFn: () => searchClientGroups(groupDebounced, 50).then((r) => r.response),
    enabled: scheduleId != null,
    staleTime: 30_000,
  });

  useEffect(() => {
    const rows = [...(clientsQuery.data ?? []), ...(activeQuery.data ?? [])];
    if (rows.length === 0) return;
    setKnown((prev) => {
      const next = new Map(prev);
      for (const r of rows) next.set(r.id, r.name);
      return next;
    });
  }, [clientsQuery.data, activeQuery.data]);

  const attachedIds = useMemo(
    () => new Set(detailQuery.data?.clientIds ?? []),
    [detailQuery.data],
  );

  const allIds = useMemo(() => (activeQuery.data ?? []).map((c) => c.id), [activeQuery.data]);
  const allExcept = useMemo(
    () => allExceptIds(allIds, attachedIds, exceptions),
    [allIds, attachedIds, exceptions],
  );
  // Never a partial "all": until the full list is in, All except sends nothing.
  const toSend = mode === 'pick' ? picks : allLoaded ? allExcept : [];

  const groupLabel = (g: ClientGroup) =>
    `${[g.code, g.name].filter(Boolean).join(' ')} (${g.clientIds.length} clients)`;
  const pickGroup = (value: string | null) => {
    const g = (groupsQuery.data ?? []).find((x) => String(x.groupId) === value);
    if (!g) return;
    const r = mergeGroup(selected, g.clientIds, attachedIds);
    setSelected(r.next);
    setGroupSearch('');
    const verb = mode === 'pick' ? 'Added' : 'Excepted';
    setGroupNote(`${verb} ${r.added} from ${g.name ?? g.code ?? 'the group'}. `
      + `${r.alreadyAttached} already configured, ${r.alreadyPicked} already ${mode === 'pick' ? 'picked' : 'excepted'}.`);
  };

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
    onError: (e: Error) => setError(`Couldn't configure the clients: ${messageWithRef(e)}`),
  });

  // Why Attach is off, said beside it.
  const attachBlocked = toSend.length > 0 ? null
    : mode === 'pick' ? 'Pick a client or a group first.'
    : activeQuery.isError ? "The client list didn't load, so there is nothing to attach yet."
    : !allLoaded ? 'Counting clients...'
    : 'Every active client is already configured or excepted.';
  const nameOf = (id: number) => known.get(id)
    ?? (activeQuery.isError ? `Name not loaded (#${id})` : 'Loading name...');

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
    <DrawerShell
      opened={scheduleId != null}
      onClose={onClose}
      panelKey="attach-clients"
      title={title}
      // Picks, exceptions, or choosing All except are what closing would lose.
      dirty={picks.length > 0 || exceptions.length > 0 || mode === 'allExcept'}
      saving={attachMut.isPending}
      loading={detailQuery.isLoading}
      loadingMessage={attachMut.isPending ? 'Attaching...' : 'Loading schedule...'}
      footer={(requestClose) => (
        <Group gap={0} justify="space-between" wrap="nowrap" w="100%">
          <Text component="span" fz="xs" className={classes.text1} data-testid="attach-footer-status">
            {error
              ? <Text component="span" c="red">{error}</Text>
              : attachBlocked ?? `${toSend.length} to attach`}
          </Text>
          <Group gap={8} align="stretch" wrap="nowrap">
            <Button variant="neutral" size="sm"
              type="button"
              onClick={requestClose}
            >
              Cancel
            </Button>
            <Button variant="primary" size="sm"
              type="button"
              onClick={() => attachMut.mutate(toSend)}
              disabled={toSend.length === 0 || attachMut.isPending}
              title={attachBlocked ?? undefined}
            >
              {attachMut.isPending ? 'Attaching...' : 'Attach'}
            </Button>
          </Group>
        </Group>
      )}
    >
      {subtitle && (
        <Text component="p" fz="xs" mb="sm" className={classes.text1}>{subtitle}</Text>
      )}

      <Box mb="sm">
        <SegmentedControl
          size="xs"
          value={mode}
          onChange={(v) => { setMode(v as 'pick' | 'allExcept'); setGroupNote(null); setError(null); }}
          aria-label="Which clients"
          data-testid="attach-mode"
          data={[
            { value: 'pick', label: 'Pick clients' },
            { value: 'allExcept', label: 'All except' },
          ]}
        />
        {needsAll && activeQuery.isError && (
          <Group gap={8} mt={4} wrap="nowrap" role="alert" data-testid="attach-all-error">
            <Text component="span" fz="xs" c="red">
              {mode === 'allExcept'
                ? "Couldn't load the client list, so All except can't count the clients."
                : "Couldn't load the client names."}
            </Text>
            <Button variant="ghost" size="sm" type="button" onClick={() => { void activeQuery.refetch(); }}>
              Retry
            </Button>
          </Group>
        )}
        {mode === 'allExcept' && !allLoaded && !activeQuery.isError && (
          <Text component="p" fz="xs" mt={4} className={classes.text1} data-testid="attach-all-except-loading">Counting clients...</Text>
        )}
        {mode === 'allExcept' && allLoaded && (
          <Text component="p" fz="sm" mt={8} fw={500} data-testid="attach-all-except-count">
            {`${allExcept.length} client${allExcept.length === 1 ? '' : 's'} will be configured: `
              + `${allIds.length} active, ${allIds.filter((id) => attachedIds.has(id)).length} already configured, `
              + `${allIds.filter((id) => !attachedIds.has(id) && exceptions.includes(id)).length} excepted. Tick the clients to leave out.`}
          </Text>
        )}
      </Box>

      <Box mb="sm">
        <Select
          size="sm"
          label="Add a client group"
          placeholder="Search groups by name or code..."
          searchable
          clearable={false}
          value={null}
          searchValue={groupSearch}
          onSearchChange={setGroupSearch}
          filter={({ options }) => options}
          data={(groupsQuery.data ?? []).map((g) => ({ value: String(g.groupId), label: groupLabel(g) }))}
          onChange={pickGroup}
          nothingFoundMessage={groupsQuery.isLoading ? 'Loading...' : groupsQuery.isError ? "Couldn't load groups." : 'No groups match.'}
          comboboxProps={{ withinPortal: true }}
          data-testid="attach-group-picker"
        />
        {groupNote && (
          <Text component="p" fz="xs" mt={4} role="status" data-testid="attach-group-note">{groupNote}</Text>
        )}
      </Box>

      {selected.length > 0 && (
        <Box mb="sm" data-testid="attach-picks">
          <Group gap={8} justify="space-between" wrap="nowrap" mb={4}>
            <Text component="span" fz="xs" fw={600}>
              {mode === 'pick' ? `Picked (${selected.length})` : `Excepted (${selected.length})`}
            </Text>
            <Button variant="ghost" size="sm" type="button" onClick={() => { setSelected([]); setGroupNote(null); }}>
              Clear
            </Button>
          </Group>
          <Pill.Group className={classes.picks}>
            {selected.map((id) => {
              const label = nameOf(id);
              return (
                <Pill
                  key={id}
                  withRemoveButton
                  title={label}
                  onRemove={() => setSelected(selected.filter((v) => v !== id))}
                  // Mantine hides the x from keyboard and screen readers by default.
                  removeButtonProps={{ 'aria-label': `Remove ${label}`, 'aria-hidden': false, tabIndex: 0 }}
                >
                  {label}
                </Pill>
              );
            })}
          </Pill.Group>
        </Box>
      )}

      <Box mb={8}>
        <TextInput w="100%"
          type="search"
          autoFocus
          data-autofocus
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
            Couldn’t load clients: {messageWithRef(clientsQuery.error)}
          </Box>
        )}
        {options.length === 0 && !clientsQuery.isLoading && (
          <Box p="md" fz="xs" ta="center" className={classes.text1}>No clients match.</Box>
        )}
        {options.length >= CLIENT_SEARCH_ROWS && (
          <Text component="p" fz="xs" px="sm" py={4} className={classes.text1} data-testid="attach-search-limit">
            {`Showing the first ${CLIENT_SEARCH_ROWS} matches. Type a name or code to find others.`}
          </Text>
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
    </DrawerShell>
  );
}
