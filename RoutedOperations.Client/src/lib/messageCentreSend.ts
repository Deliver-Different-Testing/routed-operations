// Message Centre send flow, pure parts: the confirm-step counts and title,
// which skips can be retried, what "finished" means for polling, and the
// one-line status summary read out by the live region.

import type {
  Channel,
  ChannelState,
  MessageCentreJob,
  NotificationStatus,
  SkippedJob,
} from '../services/messageCentreService';
import { spokenDate, wouldSkip } from './messageCentre';
import type { ChipKind } from './messageCentre';

/** How many receivers each picked channel will try to reach (jobs left out are not counted). */
export function channelCounts(
  targets: MessageCentreJob[],
  channels: Channel[],
  skipConfirmedOrPending: boolean,
): Record<Channel, number> {
  const out: Record<Channel, number> = { Sms: 0, Email: 0, Call: 0 };
  for (const j of targets) {
    if (skipConfirmedOrPending && wouldSkip(j)) continue;
    if (channels.includes('Sms') && j.mobile && !j.landline) out.Sms++;
    if (channels.includes('Call') && j.mobile) out.Call++;
    if (channels.includes('Email') && j.email) out.Email++;
  }
  return out;
}

const NOUN: Record<Channel, [string, string]> = { Sms: ['text', 'texts'], Email: ['email', 'emails'], Call: ['call', 'calls'] };

/** "14 texts, 9 emails and 6 calls"; channels with nothing to send are left out. */
export function countsPhrase(counts: Record<Channel, number>): string {
  const parts = (['Sms', 'Email', 'Call'] as Channel[])
    .filter((c) => counts[c] > 0)
    .map((c) => `${counts[c]} ${NOUN[c][counts[c] === 1 ? 0 : 1]}`);
  if (parts.length === 0) return 'nothing';
  return parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
}

export function confirmTitle(counts: Record<Channel, number>, scheduled: boolean): string {
  return `${scheduled ? 'Schedule' : 'Send'} ${countsPhrase(counts)}?`;
}

/** "Thursday 3 December at 6:00 pm" for a "yyyy-MM-ddTHH:mm" tenant wall clock. */
export function whenText(local: string): string {
  const [date, time] = local.split('T');
  const [h, m] = (time ?? '').split(':').map(Number);
  if (!date || Number.isNaN(h) || Number.isNaN(m)) return spokenDate(date ?? '');
  const hour12 = h % 12 === 0 ? 12 : h % 12;
  return `${spokenDate(date)} at ${hour12}:${String(m).padStart(2, '0')} ${h < 12 ? 'am' : 'pm'}`;
}

/** The server words a retryable skip as "... could not be queued. Try again." */
export function isRetryableSkip(reason: string): boolean {
  return /try again\.?\s*$/i.test(reason);
}

/** Job numbers of the skips worth another go. */
export function retryableJobNumbers(skipped: SkippedJob[]): string[] {
  return skipped.filter((s) => s.jobNumber && isRetryableSkip(s.reason)).map((s) => s.jobNumber as string);
}

/** Nothing more will happen to a notification in this state without a person acting. */
export function isTerminalStatus(status: NotificationStatus | null | undefined): boolean {
  return status != null && status !== 'Scheduled' && status !== 'Held' && status !== 'Sending';
}

const channelStates = (j: MessageCentreJob): (ChannelState | null)[] => [j.sms, j.emailState, j.call];

/** True while any notification is still waiting or going out: the page keeps polling only then. */
export function hasActiveJobs(jobs: MessageCentreJob[]): boolean {
  return jobs.some((j) => channelStates(j).some((s) => s != null && !isTerminalStatus(s.status)));
}

const SUMMARY_ORDER: { status: NotificationStatus; text: string }[] = [
  { status: 'Sent', text: 'delivered' },
  { status: 'Answered', text: 'answered' },
  { status: 'Sending', text: 'sending' },
  { status: 'Scheduled', text: 'scheduled' },
  { status: 'Held', text: 'held' },
  { status: 'NoAnswer', text: 'no answer' },
  { status: 'Failed', text: 'failed' },
  { status: 'Cancelled', text: 'cancelled' },
];

/** "3 delivered, 1 scheduled, 2 failed": one line for the live region, not one announcement per row. */
export function statusSummary(jobs: MessageCentreJob[]): string {
  const tally = new Map<NotificationStatus, number>();
  for (const j of jobs) for (const s of channelStates(j)) if (s) tally.set(s.status, (tally.get(s.status) ?? 0) + 1);
  return SUMMARY_ORDER.filter((o) => tally.has(o.status)).map((o) => `${tally.get(o.status)} ${o.text}`).join(', ');
}

/** Glyph shown beside a chip's text so state never rests on colour alone. */
export function kindIcon(kind: ChipKind): string {
  switch (kind) {
    case 'success': return '✓';
    case 'warning': return '!';
    case 'error': return '✕';
    case 'info': return 'i';
    default: return '-';
  }
}

export function newRequestId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const hex = () => Math.floor(Math.random() * 0x10000).toString(16).padStart(4, '0');
  return `${hex()}${hex()}-${hex()}-4${hex().slice(1)}-a${hex().slice(1)}-${hex()}${hex()}${hex()}`;
}
