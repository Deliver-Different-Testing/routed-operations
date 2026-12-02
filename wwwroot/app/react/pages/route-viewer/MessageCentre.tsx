import { useMemo, useState } from 'react';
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
  if (!state) return <span className="text-xs text-text-secondary">-</span>;
  const chip = statusChip(state.status);
  return (
    <div className="flex flex-col items-start gap-0.5">
      <StatusChip label={chip.label} kind={chip.kind} />
      {state.at && <span className="text-[11px] text-text-secondary">{format(state.at)}</span>}
    </div>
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
      receiverName: n.receiverName, company: null, address: null, suburb: null, mobile: null, email: null,
      readyTime: null, deliveryDate: null, sms: null, emailState: null, call: null, outcome: n.outcome,
      replyCount: n.replyCount, pending: false,
    });
  };

  const th = 'px-2 py-1.5 text-left text-xs font-semibold text-text-secondary whitespace-nowrap';
  const td = 'px-2 py-1.5 align-top';

  return (
    <div className="flex h-full flex-col overflow-hidden">
      <div className="flex flex-wrap items-center gap-2 border-b border-border bg-surface-white px-3 py-2">
        <h1 className="mr-2 text-base font-semibold text-text-primary">Message Centre</h1>
        <div role="tablist" className="flex rounded-lg bg-surface-light p-0.5">
          {(['jobs', 'activity'] as Tab[]).map((t) => (
            <button
              key={t}
              role="tab"
              aria-selected={tab === t}
              onClick={() => setTab(t)}
              className={`rounded-md px-3 py-1 text-sm ${tab === t ? 'bg-white font-semibold shadow-sm' : 'text-text-secondary'}`}
            >
              {t === 'jobs' ? 'Receivers' : 'Activity'}
            </button>
          ))}
        </div>
        <label className="ml-2 flex items-center gap-1 text-xs text-text-secondary">
          Delivery date
          <input
            type="date"
            className="rounded border border-border px-2 py-1 text-sm"
            value={runDate}
            onChange={(e) => { setRunDate(e.target.value); setSelected(new Set()); setFocus(null); }}
          />
        </label>
        <input
          type="search"
          aria-label="Search jobs"
          placeholder="Search job, receiver, address, phone"
          className="min-w-[16rem] flex-1 rounded border border-border px-2 py-1 text-sm"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <Button variant="neutral" onClick={refresh}>Refresh</Button>
        <Button variant="primary" onClick={() => setSendOpen(true)} disabled={all.length === 0}>
          Send notification{selected.size > 0 ? ` (${selected.size})` : ''}
        </Button>
      </div>

      {/* One summary line for screen readers, not an announcement per row. */}
      <div role="status" aria-live="polite" className="sr-only">
        {jobs.isSuccess ? statusSummary(all) : ''}
      </div>

      <div className="flex min-h-0 flex-1">
        <div className="flex min-w-0 flex-1 flex-col">
          {tab === 'jobs' && (
            <>
              <div className="flex flex-wrap gap-1.5 border-b border-border-light bg-surface-cream px-3 py-1.5">
                {JOB_FILTERS.map((f) => (
                  <Button key={f.key} size="sm" variant="ghost" active={filter === f.key} onClick={() => setFilter(f.key)}>
                    {f.label} <span className="text-text-secondary">{counts[f.key] ?? 0}</span>
                  </Button>
                ))}
              </div>
              <div className="min-h-0 flex-1 overflow-auto">
                {jobs.isError && <p className="p-4 text-sm text-error">Could not load jobs: {messageWithRef(jobs.error)}</p>}
                {(jobs.isLoading || lookups.isLoading) && <p className="p-4 text-sm text-text-secondary">Loading jobs...</p>}
                {jobs.isSuccess && visible.length === 0 && (
                  <p className="p-4 text-sm text-text-secondary">No jobs {filter === 'all' && !search ? 'for this day' : 'match'}.</p>
                )}
                {visible.length > 0 && (
                  <table className="w-full border-collapse text-sm">
                    <thead className="sticky top-0 z-10 bg-surface-white shadow-[0_1px_0_theme(colors.border.DEFAULT)]">
                      <tr>
                        <th className={th}>
                          <input type="checkbox" aria-label="Select all in view" checked={allVisibleSelected} onChange={toggleAll} />
                        </th>
                        <th className={th}>Job</th>
                        <th className={th}>Receiver</th>
                        <th className={th}>Address</th>
                        <th className={th}>Mobile / email</th>
                        <th className={th}>Text</th>
                        <th className={th}>Email</th>
                        <th className={th}>Call</th>
                        <th className={th}>Replies</th>
                        <th className={th}>Status</th>
                      </tr>
                    </thead>
                    <tbody>
                      {visible.map((j) => {
                        const state = jobState(j);
                        const isFocus = focus && jobKey(focus) === jobKey(j);
                        return (
                          <tr
                            key={jobKey(j)}
                            onClick={() => setFocus(j)}
                            className={`cursor-pointer border-b border-border-light hover:bg-brand-cyan/5 ${isFocus ? 'bg-brand-cyan/10' : ''}`}
                          >
                            <td className={td} onClick={(e) => e.stopPropagation()}>
                              <input
                                type="checkbox"
                                aria-label={`Select ${j.jobNumber ?? 'job'}`}
                                checked={selected.has(jobKey(j))}
                                onChange={() => toggle(j)}
                              />
                            </td>
                            <td className={`${td} font-mono text-brand-dark`}>
                              {j.jobNumber}
                              <div className="font-sans text-[11px] text-text-secondary">{j.clientCode}</div>
                            </td>
                            <td className={td}>
                              <div className="max-w-[14rem] truncate">{j.receiverName || <span className="text-text-secondary">No name</span>}</div>
                              {j.company && <div className="max-w-[14rem] truncate text-[11px] text-text-secondary">{j.company}</div>}
                            </td>
                            <td className={td}>
                              <div className="max-w-[16rem] truncate">{j.address}</div>
                              <div className="text-[11px] text-text-secondary">{j.suburb}</div>
                            </td>
                            <td className={td}>
                              <div className="max-w-[12rem] truncate">{j.mobile || <span className="text-text-secondary">No mobile</span>}</div>
                              <div className="max-w-[12rem] truncate text-[11px] text-text-secondary">{j.email || 'No email'}</div>
                            </td>
                            <td className={td}><ChannelCell state={j.sms} format={fmtTime} /></td>
                            <td className={td}><ChannelCell state={j.emailState} format={fmtTime} /></td>
                            <td className={td}><ChannelCell state={j.call} format={fmtTime} /></td>
                            <td className={`${td} text-center`}>{j.replyCount > 0 ? j.replyCount : ''}</td>
                            <td className={td}><StatusChip label={state.label} kind={state.kind} /></td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                )}
              </div>
              <div className="flex items-center justify-between border-t border-border bg-surface-white px-3 py-1.5 text-xs text-text-secondary">
                <span>{visible.length} of {all.length} jobs{selected.size > 0 ? ` · ${selected.size} selected` : ''}</span>
                {selected.size > 0 && <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())}>Clear selection</Button>}
              </div>
            </>
          )}

          {tab === 'activity' && (
            <div className="min-h-0 flex-1 overflow-auto">
              {activity.isLoading && <p className="p-4 text-sm text-text-secondary">Loading...</p>}
              {activity.isError && <p className="p-4 text-sm text-error">Could not load: {messageWithRef(activity.error)}</p>}
              {activity.isSuccess && activity.data.length === 0 && (
                <p className="p-4 text-sm text-text-secondary">Nothing has been sent for this delivery day.</p>
              )}
              {activity.isSuccess && activity.data.length > 0 && (
                <table className="w-full border-collapse text-sm">
                  <thead className="sticky top-0 bg-surface-white shadow-[0_1px_0_theme(colors.border.DEFAULT)]">
                    <tr>
                      <th className={th}>When</th>
                      <th className={th}>Channel</th>
                      <th className={th}>Job</th>
                      <th className={th}>To</th>
                      <th className={th}>Status</th>
                      <th className={th}>Came back</th>
                      <th className={th}>By</th>
                    </tr>
                  </thead>
                  <tbody>
                    {activity.data.map((n) => {
                      const chip = statusChip(n.status);
                      const outcome = outcomeChip(n.outcome);
                      return (
                        <tr key={n.id} onClick={() => openActivityRow(n)} className="cursor-pointer border-b border-border-light hover:bg-brand-cyan/5">
                          <td className={`${td} whitespace-nowrap`}>{fmtDateTime(n.sentAtUtc ?? n.scheduledForUtc)}</td>
                          <td className={td}>{channelLabel(n.channel)}</td>
                          <td className={`${td} font-mono`}>{n.jobNumber}</td>
                          <td className={td}>
                            <div className="max-w-[14rem] truncate">{n.receiverName}</div>
                            <div className="max-w-[14rem] truncate text-[11px] text-text-secondary">{n.recipient}</div>
                          </td>
                          <td className={td}>
                            <StatusChip label={chip.label} kind={chip.kind} />
                            {n.failureReason && <div className="max-w-[16rem] truncate text-[11px] text-error" title={n.failureReason}>{n.failureReason}</div>}
                          </td>
                          <td className={td}>
                            <div className="flex flex-wrap items-center gap-1">
                              {outcome && <StatusChip label={outcome.label} kind={outcome.kind} />}
                              {n.replyCount > 0 && <span className="text-xs">{n.replyCount} repl{n.replyCount === 1 ? 'y' : 'ies'}</span>}
                              {n.channel === 'Call' && callResultLabel(n.callResult) && !outcome && (
                                <span className="text-xs">{callResultLabel(n.callResult)}</span>
                              )}
                              {n.hasTranscript && <span className="text-xs text-text-secondary">transcript</span>}
                            </div>
                          </td>
                          <td className={`${td} text-xs text-text-secondary`}>{n.createdBy}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </div>
          )}
        </div>

        {focus && (
          <aside className="flex w-[28rem] max-w-[45%] flex-none flex-col border-l border-border bg-surface-white" aria-label="Receiver timeline">
            <div className="flex items-start justify-between gap-2 border-b border-border px-3 py-2">
              <div className="min-w-0">
                <div className="font-mono text-sm font-semibold">{focus.jobNumber}</div>
                <div className="truncate text-sm">{focus.receiverName}</div>
                <div className="truncate text-xs text-text-secondary">
                  {[focus.address, focus.suburb].filter(Boolean).join(', ')}
                </div>
                <div className="truncate text-xs text-text-secondary">{[focus.mobile, focus.email].filter(Boolean).join(' · ')}</div>
              </div>
              <div className="flex flex-none gap-1">
                <Button
                  size="sm"
                  variant="primary"
                  onClick={() => { setSelected(new Set([jobKey(focus)])); setSendOpen(true); }}
                  disabled={!all.some((j) => jobKey(j) === jobKey(focus))}
                >
                  Message
                </Button>
                <Button size="sm" variant="ghost" aria-label="Close timeline" onClick={() => setFocus(null)}>Close</Button>
              </div>
            </div>
            <div className="min-h-0 flex-1 overflow-auto bg-surface-cream">
              {timeline.isLoading && <p className="p-4 text-sm text-text-secondary">Loading...</p>}
              {timeline.isError && <p className="p-4 text-sm text-error">Could not load: {messageWithRef(timeline.error)}</p>}
              {timeline.data && (
                <JobTimeline items={timeline.data} formatTime={fmtDateTime} busyId={busyId} onCancel={cancel} onOutcome={setOutcome} />
              )}
            </div>
          </aside>
        )}
      </div>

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
    </div>
  );
}
