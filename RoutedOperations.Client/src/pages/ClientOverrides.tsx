import { useEffect, useMemo, useRef, useState } from 'react';
import { LoadingState } from '../components/common/LoadingState';
import { useQuery } from '@tanstack/react-query';
import { Anchor, Badge, Group, Paper, ScrollArea, Table, Text, TextInput, Title, UnstyledButton, Box } from '@mantine/core';
import { scheduleService, type LookupItem } from '../services/scheduleService';
import { schedulesV2Service, type ClientOverrideRef } from '../services/schedulesV2Service';
import { ScheduleDetailModal, type OverrideEditContext } from '../components/schedules-new/ScheduleDetailModal';
import { AttachClientsModal } from '../components/schedules-new/AttachClientsModal';
import { useAuth } from '../context/AuthContext';

/**
 * Client-first overrides view (Steve F1 UI polish item H, 2026-09-24).
 *
 * The "differs from N schedules" surface ops actually wants. Pick a
 * client, see every schedule they own a delta on, jump into the
 * schedule's detail modal to inspect or edit the delta. Impossible
 * on the schedule-first Schedules NEW page because that would need
 * opening every one of ~2,725 schedules to spot the ones the client
 * has diverged from.
 *
 * Data:
 *   GET /api/v2/clients/{clientId}/overrides -> ClientOverrideRef[]
 *   (backed by ScheduleOverrideService.ListForClientAsync)
 *
 * Interaction:
 *   Row click -> open ScheduleDetailModal on that scheduleId; the
 *   Client Overrides tab surfaces the actual delta rows for editing.
 */

// Small in-memory cache of resolved LookupItem -> clientId so that
// re-selecting the same client from the picker doesn't re-hit search.
// LookupItem.id IS the LegacyClientId that the overrides endpoint
// wants (see ScheduleService.SearchClients projection).

const SCOPE_LABELS: Record<string, string> = {
  schedule: 'Schedule',
  collection: 'Collection',
  delivery: 'Delivery',
  depot: 'Depot',
};

function ScopeChip({ scope }: { scope: string }) {
  const label = SCOPE_LABELS[scope] ?? scope;
  return <Badge variant="light" size="sm">{label}</Badge>;
}

function formatUpdated(iso: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '';
  return d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

interface ClientPickerProps {
  selected: LookupItem | null;
  onSelect: (client: LookupItem | null) => void;
}

/** Single-select client picker with debounced server-side search.
 *  Shares the search endpoint the multi-select picker uses so the
 *  server hit is identical; the local shape is simpler (no chips,
 *  no Set). */
function SingleClientPicker({ selected, onSelect }: ClientPickerProps) {
  const [filter, setFilter] = useState('');
  const [results, setResults] = useState<LookupItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const debounceRef = useRef<number | null>(null);

  useEffect(() => {
    if (debounceRef.current !== null) window.clearTimeout(debounceRef.current);
    if (abortRef.current) abortRef.current.abort();

    debounceRef.current = window.setTimeout(async () => {
      setLoading(true);
      setError(null);
      try {
        const res = await scheduleService.searchClients(filter.trim());
        setResults(res.response ?? []);
      } catch (e) {
        setError((e as Error).message);
        setResults([]);
      } finally {
        setLoading(false);
      }
    }, 250);

    return () => {
      if (debounceRef.current !== null) window.clearTimeout(debounceRef.current);
    };
  }, [filter]);

  return (
    <div>
      <Text component="label" fz="xs" tt="uppercase" c="dimmed" mb={4} display="block">
        Client
      </Text>
      {selected ? (
        <Group gap="xs">
          <Paper px="sm" py={6} radius="md" bg="var(--mantine-primary-color-light)" fz="sm" fw={500}>
            {selected.name}
          </Paper>
          <Anchor component="button" type="button" fz="xs" c="dimmed" td="underline" onClick={() => { onSelect(null); setFilter(''); }}>
            change
          </Anchor>
        </Group>
      ) : (
        <>
          <TextInput
            value={filter}
            onChange={(e) => setFilter(e.currentTarget.value)}
            placeholder="Filter clients by code / name..."
            autoFocus
          />
          <Paper withBorder radius="md" mt="xs">
            <ScrollArea.Autosize mah={224}>
              {loading && <LoadingState>Searching...</LoadingState>}
              {error && <Text p="sm" fz="xs" fs="italic" c="red">{error}</Text>}
              {!loading && !error && results.length === 0 && (
                <Text p="sm" fz="xs" fs="italic" c="dimmed">
                  {filter.trim() ? 'No clients match.' : 'Type to search clients.'}
                </Text>
              )}
              {!loading && !error && results.slice(0, 100).map((c) => (
                <UnstyledButton
                  key={c.id}
                  onClick={() => onSelect(c)}
                  w="100%"
                  px="sm"
                  py={6}
                  fz="xs"
                  style={{ textAlign: 'left', display: 'block', borderBottom: '1px solid var(--dd-outline-variant)' }}
                >
                  {c.name}
                </UnstyledButton>
              ))}
            </ScrollArea.Autosize>
          </Paper>
        </>
      )}
    </div>
  );
}

interface RowProps {
  row: ClientOverrideRef;
  onOpen: (scheduleId: number) => void;
}

function OverrideRow({ row, onOpen }: RowProps) {
  const sortedScopes = useMemo(() => [...row.scopes].sort(), [row.scopes]);
  return (
    <Table.Tr onClick={() => onOpen(row.scheduleId)} style={{ cursor: 'pointer' }}>
      <Table.Td fz="sm" fw={500}>{row.scheduleName}</Table.Td>
      <Table.Td>
        <Group gap={4}>
          {sortedScopes.map((s) => <ScopeChip key={s} scope={s} />)}
        </Group>
      </Table.Td>
      <Table.Td fz="xs" c="dimmed">{formatUpdated(row.updatedUtc)}</Table.Td>
    </Table.Tr>
  );
}

export default function ClientOverrides() {
  const auth = useAuth();
  const tenantId = auth.currentTenantId ?? 0;
  const [selectedClient, setSelectedClient] = useState<LookupItem | null>(null);
  const [openScheduleId, setOpenScheduleId] = useState<number | null>(null);
  // Kevin 2026-09-25: this page's row-click opens the same
  // ScheduleDetailModal in override-edit mode for the currently selected
  // client (the whole point of the page IS a per-client override edit).
  const [openOverride, setOpenOverride] = useState<OverrideEditContext | null>(null);
  const [attachScheduleId, setAttachScheduleId] = useState<number | null>(null);

  const overridesQuery = useQuery({
    queryKey: ['client-overrides', tenantId, selectedClient?.id],
    queryFn: () => schedulesV2Service.clientOverrides(selectedClient!.id),
    enabled: selectedClient !== null,
    staleTime: 30_000,
  });

  const rows = overridesQuery.data ?? [];

  return (
    <Box p={24} maw="56rem">
      <Box mb="md">
        <Title order={1} fz="lg" fw={600}>Client overrides</Title>
        <Text fz="xs" c="dimmed" mt={2}>
          Pick a client to see every schedule they have a delta on.
          Click a row to open the schedule and edit the delta.
        </Text>
      </Box>

      <Paper withBorder radius="md" p="md" mb="lg">
        <SingleClientPicker selected={selectedClient} onSelect={setSelectedClient} />
      </Paper>

      {selectedClient && (
        <Paper withBorder radius="md" style={{ overflow: 'hidden' }}>
          {overridesQuery.isLoading && <LoadingState>Loading...</LoadingState>}
          {overridesQuery.isError && (
            <Text p="lg" fz="sm" c="red">
              Failed to load: {(overridesQuery.error as Error).message}
            </Text>
          )}
          {!overridesQuery.isLoading && !overridesQuery.isError && rows.length === 0 && (
            <Text p="lg" fz="sm" fs="italic" c="dimmed">
              {selectedClient.name} doesn't have any overrides. Every one of their
              bookable schedules matches the shared shape.
            </Text>
          )}
          {!overridesQuery.isLoading && !overridesQuery.isError && rows.length > 0 && (
            <>
              <Text px="sm" py={8} fz="xs" tt="uppercase" c="dimmed" style={{ background: 'var(--dd-surface)', borderBottom: '1px solid var(--dd-outline-variant)' }}>
                {rows.length} schedule{rows.length === 1 ? '' : 's'} differ{rows.length === 1 ? 's' : ''} from base for {selectedClient.name}
              </Text>
              <Table highlightOnHover>
                <Table.Thead>
                  <Table.Tr>
                    <Table.Th fz="xs" tt="uppercase" fw={500} c="dimmed">Schedule</Table.Th>
                    <Table.Th fz="xs" tt="uppercase" fw={500} c="dimmed">Differs on</Table.Th>
                    <Table.Th fz="xs" tt="uppercase" fw={500} c="dimmed">Updated</Table.Th>
                  </Table.Tr>
                </Table.Thead>
                <Table.Tbody>
                  {rows.map((r) => (
                    <OverrideRow
                      key={r.scheduleId}
                      row={r}
                      onOpen={(scheduleId) => {
                        if (!selectedClient) return;
                        setOpenOverride({
                          clientId: selectedClient.id,
                          // Client picker exposes id + name only; no code
                          // available on this page, so reuse name for both
                          // fields (the info banner reads clientName first).
                          clientCode: selectedClient.name,
                          clientName: selectedClient.name,
                          deltaLabels: r.scopes,
                        });
                        setOpenScheduleId(scheduleId);
                      }}
                    />
                  ))}
                </Table.Tbody>
              </Table>
            </>
          )}
        </Paper>
      )}

      <ScheduleDetailModal
        scheduleId={openScheduleId}
        onClose={() => {
          setOpenScheduleId(null);
          setOpenOverride(null);
        }}
        onAttachClients={setAttachScheduleId}
        onOpenSchedule={(id) => {
          // Jumping to a different schedule from within the modal
          // (e.g. via a "Base schedule" link) exits override-edit mode.
          setOpenOverride(null);
          setOpenScheduleId(id);
        }}
        onOpenOverride={(id, client) => {
          setOpenOverride(client);
          setOpenScheduleId(id);
        }}
        overrideMode={openOverride}
      />
      <AttachClientsModal
        scheduleId={attachScheduleId}
        onClose={() => setAttachScheduleId(null)}
      />
    </Box>
  );
}
