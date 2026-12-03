import { describe, expect, it } from 'vitest';
import type { MessageCentreJob } from '../services/messageCentreService';
import {
  channelCounts,
  confirmTitle,
  hasActiveJobs,
  isRetryableSkip,
  isTerminalStatus,
  newRequestId,
  retryableJobNumbers,
  statusSummary,
  whenText,
} from './messageCentreSend';

const job = (over: Partial<MessageCentreJob>): MessageCentreJob => ({
  jobId: 1, bulkJobId: 1, jobNumber: 'E1', clientId: 1, clientCode: 'K', receiverName: 'Jo', company: null,
  address: 'a', suburb: null, mobile: '021 1', landline: false, email: 'a@b.c', readyTime: null, deliveryDate: null,
  sms: null, emailState: null, call: null, outcome: null, replyCount: 0, pending: false, ...over,
});

describe('channelCounts and confirmTitle', () => {
  const jobs = [
    job({}),
    job({ jobId: 2, email: null }),
    job({ jobId: 3, mobile: null }),
    job({ jobId: 4, outcome: 'Confirmed' }),
  ];

  it('counts reachable receivers per channel and leaves out confirmed jobs', () => {
    expect(channelCounts(jobs, ['Sms', 'Email', 'Call'], true)).toEqual({ Sms: 2, Email: 2, Call: 2 });
    expect(channelCounts(jobs, ['Sms'], false)).toEqual({ Sms: 3, Email: 0, Call: 0 });
  });

  it('words the title with counts, singular and plural', () => {
    expect(confirmTitle({ Sms: 14, Email: 9, Call: 6 }, false)).toBe('Send 14 texts, 9 emails and 6 calls?');
    expect(confirmTitle({ Sms: 1, Email: 0, Call: 1 }, true)).toBe('Schedule 1 text and 1 call?');
    expect(confirmTitle({ Sms: 0, Email: 0, Call: 0 }, false)).toBe('Send nothing?');
  });
});

describe('retryable skips', () => {
  it('retries only "Try again" skips that have a job number', () => {
    expect(isRetryableSkip('The text could not be queued. Try again.')).toBe(true);
    expect(isRetryableSkip('Already confirmed.')).toBe(false);
    expect(retryableJobNumbers([
      { jobNumber: 'E1', reason: 'The text could not be queued. Try again.' },
      { jobNumber: 'E2', reason: 'Already confirmed.' },
      { jobNumber: null, reason: 'Could not be queued. Try again.' },
    ])).toEqual(['E1']);
  });
});

describe('polling and live-region summary', () => {
  it('treats scheduled, held and sending as not finished', () => {
    expect(isTerminalStatus('Sent')).toBe(true);
    expect(isTerminalStatus('Failed')).toBe(true);
    expect(isTerminalStatus('Scheduled')).toBe(false);
    expect(isTerminalStatus('Sending')).toBe(false);
  });

  it('keeps polling only while a notification is still active', () => {
    const done = job({ sms: { status: 'Sent', at: null }, call: { status: 'NoAnswer', at: null } });
    const waiting = job({ sms: { status: 'Scheduled', at: null } });
    expect(hasActiveJobs([done])).toBe(false);
    expect(hasActiveJobs([done, waiting])).toBe(true);
    expect(hasActiveJobs([])).toBe(false);
  });

  it('summarises counts in one line', () => {
    const jobs = [
      job({ sms: { status: 'Sent', at: null } }),
      job({ sms: { status: 'Sent', at: null }, call: { status: 'Failed', at: null } }),
      job({ sms: { status: 'Scheduled', at: null } }),
    ];
    expect(statusSummary(jobs)).toBe('2 delivered, 1 scheduled, 1 failed');
    expect(statusSummary([])).toBe('');
  });
});

describe('whenText', () => {
  it('reads the tenant wall clock as a day and 12-hour time', () => {
    expect(whenText('2026-12-03T18:00')).toBe('Thursday 3 December at 6:00 pm');
    expect(whenText('2026-12-03T00:05')).toBe('Thursday 3 December at 12:05 am');
  });
});

describe('newRequestId', () => {
  it('returns a guid-shaped id when crypto.randomUUID is unavailable', () => {
    const real = globalThis.crypto.randomUUID;
    Object.defineProperty(globalThis.crypto, 'randomUUID', { value: undefined, configurable: true });
    try {
      expect(newRequestId()).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-a[0-9a-f]{3}-[0-9a-f]{12}$/);
    } finally {
      Object.defineProperty(globalThis.crypto, 'randomUUID', { value: real, configurable: true });
    }
  });
});
