import { useMemo, useState } from 'react';
import { LoadingState } from '../../components/common/LoadingState';
import { NoData } from '../../components/common/no-data';
import { Icon } from '../../components/common/icon/Icon';
import { MessageSquare } from 'lucide-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useAuth } from '../../context/AuthContext';
import { useToast } from '../../context/ToastContext';
import { useConfirm } from '../../context/ConfirmContext';
import { useRouteViewerLookups } from '../../hooks/queries/useRouteViewerLookups';
import { useAutoPoll } from '../../hooks/useAutoPoll';
import { Button } from '../../components/common/Button';
import { StatusChip } from '../../components/message-centre/StatusChip';
import { SendNotificationsModal } from '../../components/message-centre/SendNotificationsModal';
import { JobTimeline } from '../../components/message-centre/JobTimeline';
import { messageWithRef } from '../../services/api';
import {
  messageCentreService,
  type ChannelState,
  type MessageCentreJob,
  type NotificationRow,
  type Outcome,
  type SendNotificationsRequest,
} from '../../services/messageCentreService';
import { addDaysYmd, tenantDateTime, tenantNowWallClock, tenantTime, tenantTodayYmd } from '../../lib/tenantDate';
import {
  JOB_FILTERS,
  callResultLabel,
  channelLabel,
  jobState,
  matchesFilter,
  matchesSearch,
  outcomeChip,
  statusChip,
  type JobFilter,
} from '../../lib/messageCentre';
import { hasActiveJobs, isTerminalStatus, statusSummary } from '../../lib/messageCentreSend';
import { Text, Stack, Group, Box, Checkbox, Table } from '@mantine/core';
import classes from './MessageCentre.module.css';

// Message Centre (Run the day). Pick a delivery day, choose receivers, and
// text, email or ring them (DFRNT Voice) now or at a time that suits. The
// Jobs tab shows where each receiver is up to; Activity lists everything sent
// for the day. Clicking a job opens its timeline: what was sent, replies, and
// call transcripts.

type Tab = 'jobs' | 'activity';
const jobKey = (j: { jobId: number | null; bulkJobId: number | null }) => `${j.bulkJobId ?? 0}:${j.jobId ?? 0}`;

function wallClockNow(opts: { isUsTenant: boolean; timeZone: string | null }): string {
  const d = tenantNowWallClock(opts);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

function ChannelCell({ state, format }: { state: ChannelState | null; format: (iso: string | null) => string }) {
  if (!state) return <Text component="span" fz="xs" c="dimmed">-</Text>;
  const chip = statusChip(state.status);
  return (
    <Stack gap={2} align="flex-start">
      <StatusChip label={chip.label} kind={chip.kind} />
      {state.at && <Text component="span" c="dimmed" fz="xs">{format(state.at)}</Text>}
    </Stack>
  );
}

export default function MessageCentre() {
  const user = useAuth();
  const toast = useToast();
  const confirm = useConfirm();
  const qc = useQueryClient();
  const tz = { isUsTenant: user.isUsTenant, timeZone: user.timeZone };
  const [runDate, setRunDate] = useState(() => tenantTodayYmd(tz));
  const [tab, setTab] = useState<Tab>('jobs');
  const [filter, setFilter] = useState<JobFilter>('all');
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [sendOpen, setSendOpen] = useState(false);
  const [focus, setFocus] = useState<MessageCentreJob | null>(null);
  const [busyId, setBusyId] = useState<number | null>(null);

  const fmtTime = (iso: string | null | undefined) => (iso ? tenantTime(iso, tz) : '');
  const fmtDateTime = (iso: string | null | undefined) => (iso ? tenantDateTime(iso, tz) : '');

  // Same client + region scope Print Manager sends: RVW_stpPrintJobsV2 needs it.
  const lookups = useRouteViewerLookups(runDate);
  const clientIds = useMemo(() => lookups.clients.map((c) => c.id).filter((id) => id > 0), [lookups.clients]);
  const regionIds = useMemo(() => lookups.regions.map((r) => r.id).filter((id) => id > 0), [lookups.regions]);
  const scope = { date: runDate, clientIds, regionIds };

  const caps = useQuery({ queryKey: ['mc-caps'], queryFn: messageCentreService.capabilities, staleTime: 60_000 });
  const templates = useQuery({ queryKey: ['mc-templates'], queryFn: messageCentreService.getTemplates, staleTime: Infinity });
  const jobs = useQuery({
    queryKey: ['mc-jobs', runDate, clientIds.length, regionIds.length],
    queryFn: () => messageCentreService.getJobs(scope),
    enabled: !!runDate && !lookups.isLoading,
    staleTime: 10_000,
  });
  const activity = useQuery({
    queryKey: ['mc-activity', runDate],
    queryFn: () => messageCentreService.getNotifications(runDate),
    enabled: tab === 'activity',
    staleTime: 10_000,
  });
  const timeline = useQuery({
    queryKey: ['mc-timeline', runDate, focus ? jobKey(focus) : null],
    queryFn: () => messageCentreService.getJobNotifications(focus!.jobId, focus!.bulkJobId, runDate),
    enabled: !!focus,
  });

  // Poll only while something is still waiting or going out; once every row is
  // in a final state there is nothing to wait for (Refresh fetches late replies).
  const polling =
    hasActiveJobs(jobs.data ?? []) ||
    (tab === 'activity' && (activity.data ?? []).some((n) => !isTerminalStatus(n.status))) ||
    (!!focus && (timeline.data ?? []).some((n) => !isTerminalStatus(n.status)));
  useAutoPoll(() => {
    jobs.refetch();
    if (tab === 'activity') activity.refetch();
    if (focus) timeline.refetch();
  }, 30, polling);

  const all = jobs.data ?? [];
  const visible = useMemo(
    () => all.filter((j) => matchesFilter(j, filter) && matchesSearch(j, search)),
    [all, filter, search],
  );
  const counts = useMemo(
    () => Object.fromEntries(JOB_FILTERS.map((f) => [f.key, all.filter((j) => matchesFilter(j, f.key)).length])),
    [all],
  ) as Record<JobFilter, number>;
  const selectedJobs = all.filter((j) => selected.has(jobKey(j)));
  const allVisibleSelected = visible.length > 0 && visible.every((j) => selected.has(jobKey(j)));

  const toggle = (j: MessageCentreJob) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(jobKey(j))) next.delete(jobKey(j)); else next.add(jobKey(j));
      return next;
    });
  const toggleAll = () =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (allVisibleSelected) visible.forEach((j) => next.delete(jobKey(j)));
      else visible.forEach((j) => next.add(jobKey(j)));
      return next;
    });

  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['mc-jobs'] });
    qc.invalidateQueries({ queryKey: ['mc-activity'] });
    qc.invalidateQueries({ queryKey: ['mc-timeline'] });
  };

  // The dialog shows the result and any error itself, so a failure is thrown back to it
  // (it stays open and a retry reuses the same clientRequestId).
  const send = async (req: Omit<SendNotificationsRequest, 'date' | 'clientIds' | 'regionIds' | 'includeOnDemand'>) => {
    let r;
    try {
      r = await messageCentreService.send({
        ...req,
        date: runDate,
        clientIds: messageCentreService.csv(clientIds),
        regionIds: messageCentreService.csv(regionIds),
      });
    } catch (e) {
      throw new Error(`Could not send: ${messageWithRef(e)}.`);
    }
    setSelected(new Set());
    refresh();
    return r;
  };

  const cancel = async (id: number) => {
    if (!(await confirm({ title: 'Cancel message', message: 'Stop this message from going? It cannot be restarted; send a new one instead.', danger: true }))) return;
    setBusyId(id);
    try {
      const r = await messageCentreService.cancel(id);
      toast.show(r.cancelled ? 'Cancelled.' : 'Too late to cancel: it has already gone.', r.cancelled ? 'success' : 'warning');
      refresh();
    } catch (e) {
      toast.show(`Could not cancel: ${messageWithRef(e)}`, 'error');
    } finally {
      setBusyId(null);
    }
  };

  const setOutcome = async (id: number, outcome: Outcome | null) => {
    setBusyId(id);
    try {
      await messageCentreService.setOutcome(id, outcome);
      refresh();
    } catch (e) {
      toast.show(`Could not save: ${messageWithRef(e)}`, 'error');
    } finally {
      setBusyId(null);
    }
  };

  const openActivityRow = (n: NotificationRow) => {
    const job = all.find((j) => j.bulkJobId === (n.bulkJobId ?? 0) && j.jobId === (n.jobId ?? 0));
    setFocus(job ?? {
      jobId: n.jobId ?? 0, bulkJobId: n.bulkJobId ?? 0, jobNumber: n.jobNumber, clientId: null, clientCode: n.clientCode,
      receiverName: n.receiverName, company: null, address: null, suburb: null, mobile: null, landline: false, email: null,
      readyTime: null, deliveryDate: null, sms: null, emailState: null, call: null, outcome: n.outcome,
      replyCount: n.replyCount, pending: false,
    });
  };

  return (
    <Stack gap={0} h="100%" className={classes.page}>
      <Group gap={8} bg="var(--dd-surface-container)" px="sm" py={8} className={classes.toolbar}>
        <h1 className={classes.title}>Message Centre</h1>
        <Group role="tablist" gap={0} align="stretch" wrap="nowrap" bdrs="sm" bg="var(--dd-surface)" p={2}>
          {(['jobs', 'activity'] as Tab[]).map((t) => (
            <button
              key={t}
              role="tab"
              aria-selected={tab === t}
              onClick={() => setTab(t)}
              className={tab === t ? classes.tabActive : classes.tab}
            >
              {t === 'jobs' ? 'Receivers' : 'Activity'}
            </button>
          ))}
        </Group>
        <label className={classes.dateLabel}>
          Delivery date
          <input
            type="date"
            className={classes.field}
            value={runDate}
            onChange={(e) => { setRunDate(e.target.value); setSelected(new Set()); setFocus(null); }}
          />
        </label>
        <input
          type="search"
          aria-label="Search jobs"
          placeholder="Search job, receiver, address, phone"
          className={`${classes.field} ${classes.search}`}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <Button variant="neutral" onClick={refresh}>Refresh</Button>
        <Button variant="primary" onClick={() => setSendOpen(true)} disabled={all.length === 0}>
          Send notification{selected.size > 0 ? ` (${selected.size})` : ''}
        </Button>
      </Group>

      {/* One summary line for screen readers, not an announcement per row. */}
      <Box role="status" aria-live="polite" className={classes.srOnly}>
        {jobs.isSuccess ? statusSummary(all) : ''}
      </Box>

      <Group gap={0} align="stretch" wrap="nowrap" mih={0} flex={1}>
        <Stack gap={0} miw={0} flex={1}>
          {tab === 'jobs' && (
            <>
              <Group gap={6} align="stretch" bg="var(--dd-surface)" px="sm" py={6} className={classes.filterBar}>
                {JOB_FILTERS.map((f) => (
                  <Button key={f.key} size="sm" variant="ghost" active={filter === f.key} onClick={() => setFilter(f.key)}>
                    {f.label} <Text component="span" c="dimmed">{counts[f.key] ?? 0}</Text>
                  </Button>
                ))}
              </Group>
              <Box mih={0} flex={1} className={classes.scrollArea}>
                {jobs.isError && <Text component="p" p="md" fz="sm" c="red">Could not load jobs: {messageWithRef(jobs.error)}</Text>}
                {(jobs.isLoading || lookups.isLoading) && <LoadingState>Loading jobs...</LoadingState>}
                {jobs.isSuccess && visible.length === 0 && (
                  <NoData
                    icon={<Icon lucide={MessageSquare} />}
                    title={filter === 'all' && !search ? 'No jobs for this day' : 'No jobs match'}
                    message={filter === 'all' && !search ? 'Pick another day to see its jobs.' : 'Try a different filter or search.'}
                  />
                )}
                {visible.length > 0 && (
                  <Table className={classes.table}>
                    <Table.Thead className={classes.tableHead}>
                      <Table.Tr>
                        <Table.Th className={classes.th}>
                          <Checkbox size="xs" aria-label="Select all in view" checked={allVisibleSelected} onChange={toggleAll} />
                        </Table.Th>
                        <Table.Th className={classes.th}>Job</Table.Th>
                        <Table.Th className={classes.th}>Receiver</Table.Th>
                        <Table.Th className={classes.th}>Address</Table.Th>
                        <Table.Th className={classes.th}>Mobile / email</Table.Th>
                        <Table.Th className={classes.th}>Text</Table.Th>
                        <Table.Th className={classes.th}>Email</Table.Th>
                        <Table.Th className={classes.th}>Call</Table.Th>
                        <Table.Th className={classes.th}>Replies</Table.Th>
                        <Table.Th className={classes.th}>Status</Table.Th>
                      </Table.Tr>
                    </Table.Thead>
                    <Table.Tbody>
                      {visible.map((j) => {
                        const state = jobState(j);
                        const isFocus = focus && jobKey(focus) === jobKey(j);
                        return (
                          <Table.Tr
                            key={jobKey(j)}
                            onClick={() => setFocus(j)}
                            className={isFocus ? classes.rowFocus : classes.row}
                          >
                            <Table.Td className={classes.td} onClick={(e) => e.stopPropagation()}>
                              <Checkbox
                                size="xs"
                                aria-label={`Select ${j.jobNumber ?? 'job'}`}
                                checked={selected.has(jobKey(j))}
                                onChange={() => toggle(j)}
                              />
                            </Table.Td>
                            <Table.Td className={`${classes.td} ${classes.jobNumber}`}>
                              {j.jobNumber}
                              <Text component="div" c="dimmed" fz="xs" ff="text">{j.clientCode}</Text>
                            </Table.Td>
                            <Table.Td className={classes.td}>
                              <Text component="div" maw="14rem" truncate>{j.receiverName || <Text component="span" c="dimmed">No name</Text>}</Text>
                              {j.company && <Text component="div" c="dimmed" fz="xs" maw="14rem" truncate>{j.company}</Text>}
                            </Table.Td>
                            <Table.Td className={classes.td}>
                              <Text component="div" maw="16rem" truncate>{j.address}</Text>
                              <Text component="div" c="dimmed" fz="xs">{j.suburb}</Text>
                            </Table.Td>
                            <Table.Td className={classes.td}>
                              <Text component="div" maw="12rem" truncate>{j.mobile || <Text component="span" c="dimmed">No mobile</Text>}</Text>
                              <Text component="div" c="dimmed" fz="xs" maw="12rem" truncate>{j.email || 'No email'}</Text>
                            </Table.Td>
                            <Table.Td className={classes.td}><ChannelCell state={j.sms} format={fmtTime} /></Table.Td>
                            <Table.Td className={classes.td}><ChannelCell state={j.emailState} format={fmtTime} /></Table.Td>
                            <Table.Td className={classes.td}><ChannelCell state={j.call} format={fmtTime} /></Table.Td>
                            <Table.Td className={`${classes.td} ${classes.center}`}>{j.replyCount > 0 ? j.replyCount : ''}</Table.Td>
                            <Table.Td className={classes.td}><StatusChip label={state.label} kind={state.kind} /></Table.Td>
                          </Table.Tr>
                        );
                      })}
                    </Table.Tbody>
                  </Table>
                )}
              </Box>
              <Group gap={0} justify="space-between" wrap="nowrap" bg="var(--dd-surface-container)" px="sm" py={6} fz="xs" c="dimmed" className={classes.footerBar}>
                <span>{visible.length} of {all.length} jobs{selected.size > 0 ? ` · ${selected.size} selected` : ''}</span>
                {selected.size > 0 && <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())}>Clear selection</Button>}
              </Group>
            </>
          )}

          {tab === 'activity' && (
            <Box mih={0} flex={1} className={classes.scrollArea}>
              {activity.isLoading && <LoadingState>Loading...</LoadingState>}
              {activity.isError && <Text component="p" p="md" fz="sm" c="red">Could not load: {messageWithRef(activity.error)}</Text>}
              {activity.isSuccess && activity.data.length === 0 && (
                <Text component="p" p="md" fz="sm" c="dimmed">Nothing has been sent for this delivery day.</Text>
              )}
              {activity.isSuccess && activity.data.length > 0 && (
                <Table className={classes.table}>
                  <Table.Thead className={classes.tableHead}>
                    <Table.Tr>
                      <Table.Th className={classes.th}>When</Table.Th>
                      <Table.Th className={classes.th}>Channel</Table.Th>
                      <Table.Th className={classes.th}>Job</Table.Th>
                      <Table.Th className={classes.th}>To</Table.Th>
                      <Table.Th className={classes.th}>Status</Table.Th>
                      <Table.Th className={classes.th}>Came back</Table.Th>
                      <Table.Th className={classes.th}>By</Table.Th>
                    </Table.Tr>
                  </Table.Thead>
                  <Table.Tbody>
                    {activity.data.map((n) => {
                      const chip = statusChip(n.status);
                      const outcome = outcomeChip(n.outcome);
                      return (
                        <Table.Tr key={n.id} onClick={() => openActivityRow(n)} className={classes.row}>
                          <Table.Td className={`${classes.td} ${classes.nowrap}`}>{fmtDateTime(n.sentAtUtc ?? n.scheduledForUtc)}</Table.Td>
                          <Table.Td className={classes.td}>{channelLabel(n.channel)}</Table.Td>
                          <Table.Td className={`${classes.td} ${classes.mono}`}>{n.jobNumber}</Table.Td>
                          <Table.Td className={classes.td}>
                            <Text component="div" maw="14rem" truncate>{n.receiverName}</Text>
                            <Text component="div" c="dimmed" fz="xs" maw="14rem" truncate>{n.recipient}</Text>
                          </Table.Td>
                          <Table.Td className={classes.td}>
                            <StatusChip label={chip.label} kind={chip.kind} />
                            {n.failureReason && <Text component="div" c="red" fz="xs" maw="16rem" truncate title={n.failureReason}>{n.failureReason}</Text>}
                          </Table.Td>
                          <Table.Td className={classes.td}>
                            <Group gap={4}>
                              {outcome && <StatusChip label={outcome.label} kind={outcome.kind} />}
                              {n.replyCount > 0 && <Text component="span" fz="xs">{n.replyCount} repl{n.replyCount === 1 ? 'y' : 'ies'}</Text>}
                              {n.channel === 'Call' && callResultLabel(n.callResult) && !outcome && (
                                <Text component="span" fz="xs">{callResultLabel(n.callResult)}</Text>
                              )}
                              {n.hasTranscript && <Text component="span" fz="xs" c="dimmed">transcript</Text>}
                            </Group>
                          </Table.Td>
                          <Table.Td className={`${classes.td} ${classes.muted}`}>{n.createdBy}</Table.Td>
                        </Table.Tr>
                      );
                    })}
                  </Table.Tbody>
                </Table>
              )}
            </Box>
          )}
        </Stack>

        {focus && (
          <aside className={classes.timelinePane} aria-label="Receiver timeline">
            <Group gap={8} align="flex-start" justify="space-between" wrap="nowrap" px="sm" py={8} className={classes.toolbar}>
              <Box miw={0}>
                <Text fz="sm" fw={600} ff="monospace">{focus.jobNumber}</Text>
                <Text fz="sm" truncate>{focus.receiverName}</Text>
                <Text fz="xs" c="dimmed" truncate>
                  {[focus.address, focus.suburb].filter(Boolean).join(', ')}
                </Text>
                <Text fz="xs" c="dimmed" truncate>{[focus.mobile, focus.email].filter(Boolean).join(' · ')}</Text>
              </Box>
              <Group gap={4} align="stretch" wrap="nowrap" flex="none">
                <Button
                  size="sm"
                  variant="primary"
                  onClick={() => { setSelected(new Set([jobKey(focus)])); setSendOpen(true); }}
                  disabled={!all.some((j) => jobKey(j) === jobKey(focus))}
                >
                  Message
                </Button>
                <Button size="sm" variant="ghost" aria-label="Close timeline" onClick={() => setFocus(null)}>Close</Button>
              </Group>
            </Group>
            <Box mih={0} flex={1} bg="var(--dd-surface)" className={classes.scrollArea}>
              {timeline.isLoading && <LoadingState>Loading...</LoadingState>}
              {timeline.isError && <Text component="p" p="md" fz="sm" c="red">Could not load: {messageWithRef(timeline.error)}</Text>}
              {timeline.data && (
                <JobTimeline items={timeline.data} formatTime={fmtDateTime} busyId={busyId} onCancel={cancel} onOutcome={setOutcome} />
              )}
            </Box>
          </aside>
        )}
      </Group>

      <SendNotificationsModal
        open={sendOpen}
        onClose={() => setSendOpen(false)}
        selected={selectedJobs}
        matching={visible}
        templates={templates.data ?? []}
        callsEnabled={caps.data?.callsEnabled ?? false}
        runDate={runDate}
        previousDay={addDaysYmd(runDate, -1)}
        nowLocal={wallClockNow(tz)}
        onSend={send}
      />
    </Stack>
  );
}
