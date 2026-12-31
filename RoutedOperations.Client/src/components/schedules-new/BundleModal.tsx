import { useEffect, useId, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { DrawerShell } from '../dialog/DrawerShell';
import { DISCARD_QUESTION } from '../dialog/discardGuard';
import { StatusBadge } from '../common/StatusBadge';
import { ClientMultiPicker, type ClientHint } from './ClientMultiPicker';
import { ChangedByLine } from '../common/ChangedByLine';
import { schedulesV2Service, type ScheduleBundleMember } from '../../services/schedulesV2Service';
import { messageWithRef } from '../../services/api';
import { schedulesV2Keys, useSchedulesV2Bundle } from '../../hooks/queries/useSchedulesV2';
import { useAuth } from '../../context/AuthContext';
import { useToast } from '../../context/ToastContext';
import { useConfirm } from '../../context/ConfirmContext';
import { Popover, TextInput, UnstyledButton, Box, Text, Group, SimpleGrid, Table } from '@mantine/core';
import { Button } from '../common/Button';
import classes from './BundleModal.module.css';
import { NoData } from '../../components/common/no-data';
import { Icon } from '../../components/common/icon/Icon';
import { Inbox } from 'lucide-react';

// Bundle modal - Steve 2026-10-16 (SCHEDULE-BUNDLES-UI-2026-10-16).
//
// A bundle is the same idea as a rate card in Settings: a named set of
// schedules that a new client of a given profile is dropped onto in one
// go. The bundle never holds clients itself; adding one writes a
// tblScheduleClient row on every live member, defaults included (B3,
// 2026-11-12). On a default the row means "configured for this client"
// (spec 6.1): it ranks first within its speed and is the hook an
// override hangs off. Before B3 defaults were skipped, so a client could
// not be added to a bundle of defaults at all.
//
// Layout: schedules on the left (searchable add, no ids typed), clients
// on the right with coverage ("On n of m" when a client joined before a
// member did) plus Complete / Remove. Rename + description edit inline.
//
// Replaces the expand-in-place card + window.prompt flows that shipped
// with the Phase 4 bundle writes.

const DAY_LABELS: Array<{ n: number; label: string }> = [
  { n: 1, label: 'M' }, { n: 2, label: 'T' }, { n: 3, label: 'W' }, { n: 4, label: 'T' },
  { n: 5, label: 'F' }, { n: 6, label: 'S' }, { n: 7, label: 'S' },
];

interface Props {
  bundleId: number | null;
  onClose: () => void;
  /** Opens the schedule detail modal for a member row (SchedulesNew openBase). */
  onScheduleClick: (scheduleId: number) => void;
}

export function BundleModal({ bundleId, onClose, onScheduleClick }: Props) {
  const qc = useQueryClient();
  const auth = useAuth();
  const tenantId = auth.currentTenantId ?? 0;
  const toast = useToast();
  const confirm = useConfirm();
  const detail = useSchedulesV2Bundle(bundleId);

  const [editing, setEditing] = useState(false);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [addingSchedule, setAddingSchedule] = useState(false);
  const [pickedClients, setPickedClients] = useState<number[]>([]);
  const emptyNoticeId = useId();

  // Reset the transient state whenever a different bundle opens.
  useEffect(() => {
    setEditing(false);
    setAddingSchedule(false);
    setPickedClients([]);
  }, [bundleId]);

  // Link rows change under the Schedules tab too, so refresh everything
  // under the schedules-v2 root rather than just this bundle.
  const invalidate = () => {
    qc.invalidateQueries({ queryKey: schedulesV2Keys.bundles(tenantId) });
    if (bundleId != null) qc.invalidateQueries({ queryKey: schedulesV2Keys.bundle(tenantId, bundleId) });
    qc.invalidateQueries({ queryKey: schedulesV2Keys.listAll(tenantId) });
    qc.invalidateQueries({ queryKey: schedulesV2Keys.detailAll(tenantId) });
  };
  const fail = (what: string) => (e: Error) => toast.show(`${what} failed: ${messageWithRef(e)}`, 'error');

  const renameMut = useMutation({
    mutationFn: () => schedulesV2Service.updateBundle(bundleId!, { name: name.trim(), description: description.trim() }),
    onSuccess: () => { invalidate(); setEditing(false); toast.show('Bundle updated.', 'success'); },
    onError: fail('Rename'),
  });
  const addMemberMut = useMutation({
    mutationFn: (args: { scheduleId: number; linkExistingClients: boolean }) =>
      schedulesV2Service.addBundleMembers(bundleId!, [args.scheduleId], args.linkExistingClients),
    onSuccess: (_r, args) => {
      invalidate();
      toast.show(args.linkExistingClients ? 'Schedule added and the bundle\'s clients linked to it.' : 'Schedule added.', 'success');
    },
    onError: fail('Add schedule'),
  });
  const removeMemberMut = useMutation({
    mutationFn: (scheduleId: number) => schedulesV2Service.removeBundleMember(bundleId!, scheduleId),
    onSuccess: () => { invalidate(); toast.show('Schedule removed from the bundle.', 'success'); },
    onError: fail('Remove schedule'),
  });
  const attachMut = useMutation({
    mutationFn: (clientIds: number[]) => schedulesV2Service.attachClientsToBundle(bundleId!, clientIds),
    onSuccess: (r, clientIds) => {
      invalidate();
      setPickedClients([]);
      // F3: say what happened to the bundle first, then the link count.
      toast.show(`${clientIds.length === 1 ? 'Client' : `${clientIds.length} clients`} added to bundle (${r.added} schedule link${r.added === 1 ? '' : 's'}).`, 'success');
    },
    onError: fail('Add client'),
  });
  const detachMut = useMutation({
    mutationFn: (clientId: number) => schedulesV2Service.detachClientFromBundle(bundleId!, clientId),
    onSuccess: (r) => { invalidate(); toast.show(`Client removed from bundle (${r.removed} schedule link${r.removed === 1 ? '' : 's'}).`, 'success'); },
    onError: fail('Remove client'),
  });
  const deleteMut = useMutation({
    mutationFn: () => schedulesV2Service.deleteBundle(bundleId!),
    onSuccess: () => { invalidate(); toast.show('Bundle deleted.', 'success'); onClose(); },
    onError: fail('Delete'),
  });

  const d = detail.data;
  const members = d?.members ?? [];
  const clients = d?.clients ?? [];
  const memberIds = useMemo(() => new Set(members.map((m) => m.scheduleId)), [members]);
  const clientHints = useMemo(() => {
    const map = new Map<number, ClientHint>();
    for (const c of clients) {
      if (c.onMembers >= c.ofMembers) map.set(c.clientId, { disabled: true, hint: 'already on this bundle' });
      else map.set(c.clientId, { hint: `on ${c.onMembers} of ${c.ofMembers}` });
    }
    return map;
  }, [clients]);

  const startEdit = () => {
    setName(d?.name ?? '');
    setDescription(d?.description ?? '');
    setEditing(true);
  };

  const handleAddSchedule = async (row: SchedulePickRow) => {
    setAddingSchedule(false);
    let link = false;
    if (clients.length > 0) {
      link = await confirm({
        title: 'Link the bundle\'s clients?',
        message: `${clients.length} client${clients.length === 1 ? ' is' : 's are'} on this bundle. Link ${clients.length === 1 ? 'it' : 'them'} to "${row.name}" as well? (Answering No leaves the clients showing "on n of m" until you press Complete.)`,
        confirmLabel: 'Yes, link them',
        cancelLabel: 'No, just add the schedule',
      });
    }
    addMemberMut.mutate({ scheduleId: row.scheduleId, linkExistingClients: link });
  };

  const handleRemoveSchedule = async (m: ScheduleBundleMember) => {
    const ok = await confirm({
      title: 'Remove from bundle?',
      message: `Remove "${m.name}" from this bundle? The schedule and its client links are not touched.`,
      confirmLabel: 'Remove',
      danger: true,
    });
    if (ok) removeMemberMut.mutate(m.scheduleId);
  };

  const handleRemoveClient = async (clientId: number, code: string) => {
    const ok = await confirm({
      title: 'Remove client from bundle?',
      message: `Remove ${code} from every schedule in this bundle? This deletes its link rows on all ${members.length} member${members.length === 1 ? '' : 's'}. A default stays bookable by every client; it just stops being configured for ${code}.`,
      confirmLabel: 'Remove',
      danger: true,
    });
    if (ok) detachMut.mutate(clientId);
  };

  const handleDelete = async () => {
    const ok = await confirm({
      title: 'Delete bundle?',
      message: `Delete "${d?.name}" (${members.length} schedule${members.length === 1 ? '' : 's'}, ${clients.length} client${clients.length === 1 ? '' : 's'})? This cannot be undone. The underlying schedules and their client links are NOT touched - only the bundle is removed.`,
      confirmLabel: 'Delete',
      danger: true,
      requireText: d?.name ?? undefined,
    });
    if (ok) deleteMut.mutate();
  };

  const busy = renameMut.isPending || addMemberMut.isPending || removeMemberMut.isPending
    || attachMut.isPending || detachMut.isPending || deleteMut.isPending;

  // Every action here saves on its own. Only two things wait for a button:
  // the rename editor (Save) and clients picked but not yet added (Add N).
  // Those are what closing, or opening a schedule, would lose.
  const renameDirty = editing && d != null
    && (name.trim() !== (d.name ?? '').trim() || description.trim() !== (d.description ?? '').trim());
  const dirty = renameDirty || pickedClients.length > 0;

  // Today's behaviour: the schedule opens over the bundle. With unsaved
  // input it asks first; Discard drops that input and opens the schedule.
  const openSchedule = async (scheduleId: number) => {
    if (dirty) {
      if (!(await confirm(DISCARD_QUESTION))) return;
      setEditing(false);
      setPickedClients([]);
    }
    onScheduleClick(scheduleId);
  };

  return (
    <DrawerShell
      opened={bundleId != null}
      onClose={onClose}
      panelKey="bundle"
      title={d ? d.name : 'Schedule bundle'}
      dirty={dirty}
      saving={deleteMut.isPending}
      loading={detail.isLoading}
      loadingMessage={deleteMut.isPending ? 'Deleting bundle...' : 'Loading bundle...'}
    >
      {detail.isError && (
        <Box fz="sm" c="red" py={24} ta="center">
          Couldn’t load bundle: {messageWithRef(detail.error)}
        </Box>
      )}
      {d && (
        <Box className={classes.box1}>
          {/* F3 (Marcus, 16 Nov release): there is no Save button because
              every action below saves on its own; say so. */}
          <Text component="p" fz="xs" mt={-8} className={classes.text1}>Changes save as you make them.</Text>
          {/* Header strip: description + actions, or the inline editor. */}
          <Group gap="sm" align="flex-start" wrap="nowrap">
            {editing ? (
              <Box flex={1} className={classes.box2}>
                <TextInput w="100%"
                  type="text"
                  autoFocus
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Bundle name"
                />
                <TextInput w="100%"
                  type="text"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="What a new client of this profile gets on day one..."
                />
                <Group gap={8} align="center" wrap="nowrap">
                  <Button variant="primary" size="sm"
                    type="button"
                    disabled={!name.trim() || renameMut.isPending}
                    aria-describedby={!name.trim() && !renameMut.isPending ? 'bundle-rename-reason' : undefined}
                    onClick={() => renameMut.mutate()}
                  >
                    Save
                  </Button>
                  <Button variant="neutral" size="sm" type="button" onClick={() => setEditing(false)}>
                    Cancel
                  </Button>
                  {!name.trim() && !renameMut.isPending && (
                    <Text id="bundle-rename-reason" fz="xs" c="dimmed">Enter a name to save.</Text>
                  )}
                </Group>
              </Box>
            ) : (
              <>
                <Box flex={1} miw={0}>
                  <Group gap={8} wrap="nowrap">
                    <StatusBadge label={d.isActive ? 'Active' : 'Inactive'} kind={d.isActive ? 'success' : 'default'} />
                    <Text component="span" fz="xs" className={classes.text1}>Bundle #{d.bundleId}</Text>
                  </Group>
                  <Text component="p" fz="sm" mt={4} className={classes.text1}>
                    {d.description || <Text component="span" fs="italic">No description.</Text>}
                  </Text>
                  <ChangedByLine
                    withZone
                    testId="bundle-changed-by"
                    modifiedDate={d.modifiedDate}
                    modifiedBy={d.modifiedBy}
                    modifiedByName={d.modifiedByName}
                    isUsTenant={auth.isUsTenant}
                    timeZone={auth.timeZone}
                  />
                </Box>
                <Group gap={8} align="stretch" wrap="nowrap" className={classes.group1}>
                  <Button variant="neutral" size="sm" type="button" onClick={startEdit}>
                    Rename
                  </Button>
                </Group>
              </>
            )}
          </Group>

          <div className={classes.panes}>
          <SimpleGrid cols={5} spacing="md">
            {/* Schedules */}
            <section className={classes.section1}>
              <Group gap={0} justify="space-between" wrap="nowrap" mb={8} className={classes.group2}>
                <h4 className={classes.el1}>
                  Schedules in this bundle <Text component="span" fw={400} className={classes.text1}>- {members.length}</Text>
                </h4>
                {addingSchedule ? (
                  <SchedulePicker
                    excludeIds={memberIds}
                    onPick={handleAddSchedule}
                    onCancel={() => setAddingSchedule(false)}
                  />
                ) : (
                  <Button variant="primary" size="sm"
                    type="button"
                    onClick={() => setAddingSchedule(true)}
                  >
                    + Schedule
                  </Button>
                )}
              </Group>
              <Table className={classes.el2}>
                <Table.Thead className={classes.el3}>
                  <Table.Tr>
                    <Table.Th className={classes.headCell1}>Schedule</Table.Th>
                    <Table.Th className={classes.headCell1}>Who can book</Table.Th>
                    <Table.Th className={classes.headCell1}>Depot</Table.Th>
                    <Table.Th className={classes.headCell1}>Speed</Table.Th>
                    <Table.Th className={classes.headCell1}>Days</Table.Th>
                    <Table.Th className={classes.headCell2} />
                  </Table.Tr>
                </Table.Thead>
                <Table.Tbody>
                  {members.map((m) => (
                    <Table.Tr key={m.scheduleId} className={classes.row1}>
                      <Table.Td className={classes.headCell2}>
                        <UnstyledButton
                          type="button"
                          onClick={() => { void openSchedule(m.scheduleId); }}
                          fw={500} ta="left" className={classes.unstyledbutton1}
                          title={`Open schedule #${m.scheduleId}`}
                        >
                          {m.name}
                        </UnstyledButton>
                      </Table.Td>
                      <Table.Td className={classes.cell1}>
                        {m.isDefault
                          ? <StatusBadge label="All clients" kind="success" />
                          : <Text component="span" className={classes.text1}>{m.clientCount} linked</Text>}
                      </Table.Td>
                      <Table.Td className={classes.cell1}>{m.regionName ?? '-'}</Table.Td>
                      <Table.Td className={classes.cell1}>{m.speedName ?? '-'}</Table.Td>
                      <Table.Td className={classes.headCell2}><DayStrip active={m.activeDays} /></Table.Td>
                      <Table.Td className={classes.cell2}>
                        <Button variant="ghost" size="sm"
                          type="button"
                          onClick={() => handleRemoveSchedule(m)}
                          disabled={busy}
                        >
                          Remove
                        </Button>
                      </Table.Td>
                    </Table.Tr>
                  ))}
                  {members.length === 0 && (
                    <Table.Tr><Table.Td colSpan={6} className={classes.cell3}><NoData compact icon={<Icon lucide={Inbox} />} title="No schedules yet" message="Use + Schedule to add one." /></Table.Td></Table.Tr>
                  )}
                </Table.Tbody>
              </Table>
              <Text component="p" mt={8} className={classes.text2}>
                Removing a schedule from the bundle does not touch the schedule or its client links.
              </Text>
            </section>

            {/* Clients */}
            <section className={classes.section2}>
              <Group gap={0} justify="space-between" wrap="nowrap" mb={8} className={classes.group2}>
                <h4 className={classes.el1}>
                  Clients on this bundle <Text component="span" fw={400} className={classes.text1}>- {clients.length}</Text>
                </h4>
              </Group>
              {/* F3: an empty bundle cannot take a client (the server refuses
                  too, ScheduleService.EmptyBundleAttachMessage). Say so where
                  the operator is looking, with the way out beside it. */}
              {members.length === 0 && (
                <Group
                  gap={8} wrap="nowrap" mb={8} fz="xs" c="orange" bd="1px solid var(--dd-outline-variant)" bdrs="sm" px="sm" py={8} className={classes.group3}
                  data-testid="bundle-empty-notice"
                >
                  <Text id={emptyNoticeId} component="span" flex={1}>Add a schedule to this bundle first. Clients can only be added once it has one.</Text>
                  <Button variant="primary" size="sm"
                    type="button"
                    onClick={() => setAddingSchedule(true)}
                    data-testid="bundle-empty-notice-add-schedule"
                  >
                    + Schedule
                  </Button>
                </Group>
              )}
              <Group gap={8} align="stretch" wrap="nowrap" mb={8}>
                <ClientMultiPicker
                  selected={pickedClients}
                  onChange={setPickedClients}
                  placeholder={members.length === 0 ? 'Add a schedule first' : 'Add clients...'}
                  hintsById={clientHints}
                  triggerWidth="flex-1"
                  panelTitle="Clients to add"
                  compact
                  disabled={members.length === 0}
                  describedBy={members.length === 0 ? emptyNoticeId : undefined}
                />
                <Button variant="primary" size="sm"
                  type="button"
                  disabled={pickedClients.length === 0 || members.length === 0 || attachMut.isPending}
                  onClick={() => attachMut.mutate(pickedClients)}
                  title={members.length === 0 ? 'This bundle has no schedules yet. Add a schedule before adding clients.' : undefined}
                >
                  {attachMut.isPending ? 'Adding...' : `Add${pickedClients.length > 0 ? ` ${pickedClients.length}` : ''}`}
                </Button>
              </Group>
              <ul className={classes.list1}>
                {clients.map((c) => {
                  const full = c.onMembers >= c.ofMembers;
                  return (
                    <li key={c.clientId} className={classes.item1}>
                      <Text component="span" fw={600} px={6} py={2} bdrs="sm" className={classes.text3}>{c.code}</Text>
                      <Box flex={1} miw={0}>
                        <Box fz="sm" className={classes.box3}>{c.name || c.code || `Client #${c.clientId}`}</Box>
                        <div className={`${classes.box4} ${full ? classes.text1 : classes.box5}`}>
                          {full ? `On all ${c.ofMembers} schedule${c.ofMembers === 1 ? '' : 's'}` : `On ${c.onMembers} of ${c.ofMembers} schedules`}
                        </div>
                      </Box>
                      {!full && (
                        <Button variant="ghost" size="sm"
                          type="button"
                          onClick={() => attachMut.mutate([c.clientId])}
                          disabled={busy}
                          title="Link to the members this client is missing"
                        >
                          Complete
                        </Button>
                      )}
                      <Button variant="ghost" size="sm"
                        type="button"
                        onClick={() => handleRemoveClient(c.clientId, c.code)}
                        disabled={busy}
                      >
                        Remove
                      </Button>
                    </li>
                  );
                })}
                {clients.length === 0 && (
                  <li className={classes.cell3}>No clients linked yet.</li>
                )}
              </ul>
              <Text component="p" mt={8} className={classes.text2}>
                Adding a client links it to every schedule here. On a schedule for specific clients the link
                lets the client book it. On a default (all clients) it marks the schedule as configured for that
                client, so it ranks first within its speed and can carry an override; it never hides the
                client&apos;s other defaults. "On n of m" means the client was added before a schedule joined the bundle.
              </Text>
            </section>
          </SimpleGrid>
          </div>

          {/* #1121: kept at the bottom, away from Rename, so it is not hit by accident. */}
          {!editing && (
            <Group justify="flex-end">
              <Button variant="danger" size="sm" type="button" onClick={handleDelete} disabled={busy}>
                Delete bundle
              </Button>
            </Group>
          )}
        </Box>
      )}
    </DrawerShell>
  );
}

function DayStrip({ active }: { active: number[] }) {
  const set = new Set(active);
  return (
    <Group gap={1} align="stretch" wrap="nowrap">
      {DAY_LABELS.map(({ n, label }) => (
        <span
          key={n}
          className={`${classes.text4} ${
            set.has(n) ? classes.text5 : classes.text6
          }`}
        >
          {label}
        </span>
      ))}
    </Group>
  );
}

export interface SchedulePickRow {
  scheduleId: number;
  name: string;
}

/** Searchable schedule picker for "+ Schedule". Server-side name search
 *  against /api/v2/schedules (25 rows), members already in the bundle
 *  filtered out. Picks one schedule per use. */
export function SchedulePicker({ excludeIds, onPick, onCancel }: {
  excludeIds: Set<number>;
  onPick: (row: SchedulePickRow) => void;
  onCancel: () => void;
}) {
  const [search, setSearch] = useState('');
  const [debounced, setDebounced] = useState('');
  useEffect(() => {
    const t = window.setTimeout(() => setDebounced(search.trim()), 250);
    return () => window.clearTimeout(t);
  }, [search]);
  const q = useQuery({
    queryKey: ['schedules-v2-bundle-schedule-picker', debounced],
    queryFn: () => schedulesV2Service.list({ type: 'all', q: debounced, page: 0, pageSize: 25 }),
    staleTime: 30_000,
  });
  const rows = (q.data?.rows ?? []).filter((r) => !excludeIds.has(r.scheduleId));
  return (
    <Popover opened onClose={onCancel} width="target" position="bottom-start" withinPortal transitionProps={{ duration: 0 }}>
      <Popover.Target>
        <Box w={320}>
          <TextInput w="100%"
            type="text"
            autoFocus
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            // preventDefault keeps the Esc here: the drawer under the picker stays open.
            onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); onCancel(); } }}
            placeholder="Search schedules by name..."
          />
        </Box>
      </Popover.Target>
      <Popover.Dropdown p={0} data-testid="bundle-schedule-picker-panel">
      <ul className={classes.list2}>
        {q.isLoading && <li className={classes.item2}>Searching...</li>}
        {rows.map((r) => (
          <li key={r.scheduleId}>
            <UnstyledButton
              type="button"
              onClick={() => onPick({ scheduleId: r.scheduleId, name: r.name ?? `#${r.scheduleId}` })}
              w="100%" ta="left" px={8} py={6} display="flex" className={classes.unstyledbutton2}
            >
              {/* S4: wrap long names instead of truncating them; the panel is
                  only as wide as the search box, and the tail of the name is
                  often what tells two schedules apart. */}
              <Text component="span" fw={500} miw={0} className={classes.text7} title={r.name ?? undefined}>{r.name ?? `#${r.scheduleId}`}</Text>
              <Text component="span" className={classes.text8}>
                {[r.regionName, r.speedName].filter(Boolean).join(' - ')}
                {r.clientCount === 0 ? ' - all clients' : ` - ${r.clientCount} linked`}
              </Text>
            </UnstyledButton>
          </li>
        ))}
        {!q.isLoading && rows.length === 0 && <li className={classes.item2}>No schedules match.</li>}
        <li className={classes.row1}>
          <UnstyledButton type="button" onClick={onCancel} w="100%" ta="left" px={8} py={6} className={classes.unstyledbutton3}>Cancel</UnstyledButton>
        </li>
      </ul>
      </Popover.Dropdown>
    </Popover>
  );
}
