// Message Centre: outbound notifications to receivers (text, email and a
// DFRNT Voice call), sent now or at a time that suits, with the replies and
// call transcripts that come back. Backed by /api/message-centre
// (API/Controllers/MessageCentreController.cs).

import { request, buildQuery } from './api';

export type Channel = 'Sms' | 'Email' | 'Call';

/** One state per notification, whatever the channel. */
export type NotificationStatus =
  | 'Scheduled'   // waiting for its send time
  | 'Held'        // tenant is not Live yet: an Outbox draft a person releases
  | 'Sending'
  | 'Sent'        // text / email handed to the provider
  | 'Answered'    // call connected
  | 'NoAnswer'    // call rang out, was busy or went to voicemail
  | 'Failed'
  | 'Cancelled';

/** What the receiver told us, from a reply, the call, or dispatch. */
export type Outcome = 'Confirmed' | 'Declined' | 'Reschedule' | 'Replied';

export interface ChannelState {
  status: NotificationStatus;
  at: string | null; // ISO UTC: sent, or scheduled for
}

export interface MessageCentreJob {
  jobId: number;
  bulkJobId: number;
  jobNumber: string | null;
  clientId: number | null;
  clientCode: string | null;
  receiverName: string | null;
  company: string | null;
  address: string | null;
  suburb: string | null;
  mobile: string | null;
  landline: boolean;
  email: string | null;
  readyTime: string | null;
  deliveryDate: string | null;
  sms: ChannelState | null;
  emailState: ChannelState | null;
  call: ChannelState | null;
  outcome: Outcome | null;
  replyCount: number;
  pending: boolean;
}

export interface NotificationRow {
  id: number;
  batchId: string;
  jobId: number | null;
  bulkJobId: number | null;
  jobNumber: string | null;
  clientCode: string | null;
  receiverName: string | null;
  recipient: string;
  channel: Channel;
  status: NotificationStatus;
  outcome: Outcome | null;
  scheduledForUtc: string | null;
  sentAtUtc: string | null;
  failureReason: string | null;
  replyCount: number;
  lastReplyAtUtc: string | null;
  hasTranscript: boolean;
  createdBy: string | null;
  createdUtc: string;
  callResult: string | null;
  callInstructions: string | null;
}

export interface NotificationReply {
  id: number;
  receivedUtc: string;
  channel: Channel;
  from: string | null;
  body: string;
}

export interface TranscriptTurn {
  speaker: 'Agent' | 'Receiver';
  text: string;
}

export interface CallDetail {
  callId: string | null;
  durationSeconds: number | null;
  summary: string | null;
  result: string | null;
  reason: string | null;
  instructions: string | null;
  transcript: TranscriptTurn[];
}

export interface NotificationDetail extends NotificationRow {
  subject: string | null;
  body: string | null;
  replies: NotificationReply[];
  call: CallDetail | null;
}

export interface MessageTemplate {
  key: string;
  name: string;
  subject: string;
  sms: string;
  email: string;
  callScript: string;
}

/** The day's job filter, the same one Print Manager sends. */
export interface JobsScope {
  date: string; // yyyy-MM-dd
  clientIds?: number[];
  regionIds?: number[];
  includeOnDemand?: boolean;
}

export interface SendNotificationsRequest {
  date: string;
  clientIds?: string;
  regionIds?: string;
  includeOnDemand?: boolean;
  jobs: { jobId: number; bulkJobId: number }[];
  channels: Channel[];
  subject: string;
  smsBody: string;
  emailBody: string;
  callScript: string;
  window: string;
  /** Tenant wall clock "yyyy-MM-ddTHH:mm"; omitted = send now. */
  scheduledForLocal?: string;
  skipConfirmedOrPending: boolean;
  /** One per dialog open (new again after Back or a result): a retry of the same submit reuses it, so it is the same send, never a second one. */
  clientRequestId?: string;
}

export interface SkippedJob {
  jobNumber: string | null;
  reason: string;
}

export interface SendNotificationsResult {
  created: number;
  held: number;
  skipped: SkippedJob[];
  batchId: string | null;
}

const csv = (ids?: number[]) => (ids && ids.length > 0 ? ids.join(',') : undefined);

async function unwrap<T>(url: string, init?: RequestInit): Promise<T> {
  const r = await request<{ response: T }>(url, init);
  return r.response;
}

const post = (body: unknown): RequestInit => ({
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

export const messageCentreService = {
  capabilities: () => unwrap<{ callsEnabled: boolean }>('/message-centre/capabilities'),

  getTemplates: () => unwrap<MessageTemplate[]>('/message-centre/templates'),

  getJobs: (s: JobsScope) =>
    unwrap<MessageCentreJob[]>(`/message-centre/jobs${buildQuery({
      date: s.date,
      clientIds: csv(s.clientIds),
      regionIds: csv(s.regionIds),
      includeOnDemand: s.includeOnDemand ? 'true' : undefined,
    })}`),

  getNotifications: (date: string) =>
    unwrap<NotificationRow[]>(`/message-centre/notifications${buildQuery({ date })}`),

  getNotification: (id: number) => unwrap<NotificationDetail>(`/message-centre/notifications/${id}`),

  getJobNotifications: (jobId: number, bulkJobId: number, date: string) =>
    unwrap<NotificationDetail[]>(`/message-centre/jobs/notifications${buildQuery({ jobId, bulkJobId, date })}`),

  send: (req: SendNotificationsRequest) => unwrap<SendNotificationsResult>('/message-centre/notifications', post(req)),

  cancel: (id: number) => unwrap<{ cancelled: boolean }>(`/message-centre/notifications/${id}/cancel`, post({})),

  setOutcome: (id: number, outcome: Outcome | null) =>
    unwrap<string>(`/message-centre/notifications/${id}/outcome`, post({ outcome })),

  csv,
};
