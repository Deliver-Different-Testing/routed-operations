// Message Centre display rules: chip labels and colours, the filter tabs, the
// text-message length meter, schedule presets and the template preview. Pure,
// so lib/messageCentre.test.ts covers it without rendering the page.

import type {
  ChannelState,
  MessageCentreJob,
  NotificationStatus,
  Outcome,
} from '../services/messageCentreService';

export type ChipKind = 'default' | 'success' | 'warning' | 'error' | 'info';

const STATUS: Record<NotificationStatus, { label: string; kind: ChipKind }> = {
  Scheduled: { label: 'Scheduled', kind: 'info' },
  Held: { label: 'Held (pre-live)', kind: 'warning' },
  Sending: { label: 'Sending', kind: 'info' },
  Sent: { label: 'Sent', kind: 'success' },
  Answered: { label: 'Answered', kind: 'success' },
  NoAnswer: { label: 'No answer', kind: 'warning' },
  Failed: { label: 'Failed', kind: 'error' },
  Cancelled: { label: 'Cancelled', kind: 'default' },
};

export function statusChip(status: NotificationStatus | null | undefined): { label: string; kind: ChipKind } {
  return status ? STATUS[status] ?? { label: status, kind: 'default' } : { label: 'Not sent', kind: 'default' };
}

const OUTCOME: Record<Outcome, { label: string; kind: ChipKind }> = {
  Confirmed: { label: 'Confirmed', kind: 'success' },
  Declined: { label: 'Declined', kind: 'error' },
  Reschedule: { label: 'Wants another time', kind: 'warning' },
  Replied: { label: 'Replied', kind: 'info' },
};

export function outcomeChip(outcome: Outcome | null | undefined): { label: string; kind: ChipKind } | null {
  return outcome ? OUTCOME[outcome] ?? { label: outcome, kind: 'default' } : null;
}

/** What a call result means, in words for dispatch. */
export function callResultLabel(result: string | null | undefined): string | null {
  switch (result) {
    case 'confirmed': return 'Confirmed the time';
    case 'reschedule': return 'Wants another time';
    case 'declined': return 'Declined the delivery';
    case 'callback': return 'Asked for a call back';
    case 'voicemail': return 'Voicemail';
    case 'no_answer': return 'No answer';
    case 'busy': return 'Line busy';
    case 'no_decision': return 'Answered, no decision';
    case 'failed': return 'Call failed';
    default: return null;
  }
}

/** The job's overall state, like the Notification Status column in the brief. */
export function jobState(job: MessageCentreJob): { label: string; kind: ChipKind } {
  const outcome = outcomeChip(job.outcome);
  if (outcome && job.outcome !== 'Replied') return outcome;
  if (job.pending) return { label: 'Pending', kind: 'info' };
  if (job.outcome === 'Replied') return outcome!;
  const states = [job.sms, job.emailState, job.call].filter(Boolean) as ChannelState[];
  if (states.length === 0) return { label: 'Not contacted', kind: 'default' };
  if (states.some((s) => s.status === 'Failed')) return { label: 'Failed', kind: 'error' };
  if (states.every((s) => s.status === 'Cancelled')) return { label: 'Cancelled', kind: 'default' };
  if (states.some((s) => s.status === 'NoAnswer') && !states.some((s) => s.status === 'Sent'))
    return { label: 'No answer', kind: 'warning' };
  return { label: 'Not confirmed', kind: 'default' };
}

export type JobFilter = 'all' | 'not-contacted' | 'pending' | 'confirmed' | 'attention' | 'replied';

export const JOB_FILTERS: { key: JobFilter; label: string }[] = [
  { key: 'all', label: 'All' },
  { key: 'not-contacted', label: 'Not contacted' },
  { key: 'pending', label: 'Pending' },
  { key: 'replied', label: 'Replied' },
  { key: 'confirmed', label: 'Confirmed' },
  { key: 'attention', label: 'Needs attention' },
];

/** Needs a person: declined, wants another time, didn't answer, or something failed. */
export function needsAttention(job: MessageCentreJob): boolean {
  if (job.outcome === 'Declined' || job.outcome === 'Reschedule') return true;
  if (job.outcome === 'Confirmed' || job.pending) return false;
  return [job.sms, job.emailState, job.call].some((s) => s?.status === 'Failed' || s?.status === 'NoAnswer');
}

export function matchesFilter(job: MessageCentreJob, filter: JobFilter): boolean {
  switch (filter) {
    case 'all': return true;
    case 'not-contacted': return !job.sms && !job.emailState && !job.call;
    case 'pending': return job.pending;
    case 'confirmed': return job.outcome === 'Confirmed';
    case 'replied': return job.replyCount > 0 || job.outcome === 'Replied';
    case 'attention': return needsAttention(job);
  }
}

export function matchesSearch(job: MessageCentreJob, needle: string): boolean {
  const q = needle.trim().toLowerCase();
  if (!q) return true;
  return [job.jobNumber, job.receiverName, job.company, job.address, job.suburb, job.mobile, job.email, job.clientCode]
    .some((v) => v != null && v.toLowerCase().includes(q));
}

/** Skipped by "leave out confirmed and pending", as the server will do it. */
export function wouldSkip(job: MessageCentreJob): boolean {
  return job.outcome === 'Confirmed' || job.pending;
}

// GSM-7 basic set plus the extension characters that count double.
const GSM = '@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !"#¤%&\'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà';
const GSM_EXT = '^{}\\[~]|€';

/** Characters and how many texts a message will be sent as. */
export function smsLength(text: string): { chars: number; segments: number; unicode: boolean } {
  let units = 0;
  let unicode = false;
  for (const ch of text) {
    if (GSM.includes(ch)) units += 1;
    else if (GSM_EXT.includes(ch)) units += 2;
    else unicode = true;
  }
  const chars = unicode ? [...text].length : units;
  if (chars === 0) return { chars: 0, segments: 0, unicode };
  const single = unicode ? 70 : 160;
  const multi = unicode ? 67 : 153;
  return { chars, segments: chars <= single ? 1 : Math.ceil(chars / multi), unicode };
}

/** Preview of a template for one job. The server does the real fill; this
 *  mirrors MessageCentreRules.Render closely enough to show the operator. */
export function previewTemplate(
  template: string,
  job: Pick<MessageCentreJob, 'receiverName' | 'jobNumber' | 'clientCode' | 'address' | 'suburb'> | null,
  extra: { date: string; window: string; sender?: string | null },
): string {
  if (!template) return '';
  const first = (job?.receiverName ?? '').trim().split(/\s+/)[0] ?? '';
  const firstName = first.length > 1 && first === first.toUpperCase()
    ? first.charAt(0) + first.slice(1).toLowerCase()
    : first;
  const address = job?.suburb && !(job.address ?? '').toLowerCase().includes(job.suburb.toLowerCase())
    ? `${job.address ?? ''}, ${job.suburb}`
    : job?.address ?? '';
  const values: Record<string, string> = {
    firstname: firstName,
    name: (job?.receiverName ?? '').trim(),
    jobnumber: job?.jobNumber ?? '',
    sender: extra.sender ?? job?.clientCode ?? '',
    address,
    date: extra.date,
    window: extra.window.trim(),
  };
  return template
    .replace(/\[([A-Za-z]+)\]/g, (m, key: string) => (key.toLowerCase() in values ? values[key.toLowerCase()] : m))
    .split('\n')
    .map((line) => line.replace(/[ \t]{2,}/g, ' ').replace(/\s+([.,!?])/g, '$1').replace('Hi ,', 'Hi,').trimEnd())
    .join('\n')
    .trim();
}

/** "Tuesday 3 December" for a yyyy-MM-dd, read as a calendar date. */
export function spokenDate(ymd: string): string {
  const [y, m, d] = ymd.split('-').map(Number);
  if (!y || !m || !d) return '';
  // Built by hand: Intl puts a comma after the weekday on some ICU builds and not others,
  // and the server says "Tuesday 3 December" (MessageCentreRules.SpokenDate).
  const days = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const months = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  return `${days[new Date(Date.UTC(y, m - 1, d)).getUTCDay()]} ${d} ${months[m - 1]}`;
}

/** Quick picks for "Schedule for": the evening before and the morning of the
 *  delivery day, dropped when already past. `now` is tenant wall clock as
 *  "yyyy-MM-ddTHH:mm" (compared as text, which sorts like time). */
export function schedulePresets(runDate: string, previousDay: string, now: string): { label: string; value: string }[] {
  return [
    { label: 'Evening before, 6pm', value: `${previousDay}T18:00` },
    { label: 'Morning of, 7am', value: `${runDate}T07:00` },
    { label: 'Morning of, 8am', value: `${runDate}T08:00` },
  ].filter((p) => p.value > now);
}

export function channelLabel(channel: string): string {
  return channel === 'Sms' ? 'Text' : channel === 'Call' ? 'Call' : 'Email';
}
