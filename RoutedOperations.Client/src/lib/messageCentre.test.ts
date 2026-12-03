import { describe, expect, it } from 'vitest';
import type { MessageCentreJob } from '../services/messageCentreService';
import {
  jobState,
  matchesFilter,
  matchesSearch,
  needsAttention,
  previewTemplate,
  schedulePresets,
  smsLength,
  spokenDate,
  statusChip,
  wouldSkip,
} from './messageCentre';

const base: MessageCentreJob = {
  jobId: 11, bulkJobId: 22, jobNumber: 'E10683T', clientId: 5, clientCode: 'KIT',
  receiverName: 'JANE SMITH', company: null, address: '12 Queen St', suburb: 'Albany',
  mobile: '021555123', landline: false, email: 'jane@example.co.nz', readyTime: null, deliveryDate: null,
  sms: null, emailState: null, call: null, outcome: null, replyCount: 0, pending: false,
};
const job = (over: Partial<MessageCentreJob>): MessageCentreJob => ({ ...base, ...over });

describe('jobState', () => {
  it('reads Not contacted, Pending and the outcome in that priority', () => {
    expect(jobState(base).label).toBe('Not contacted');
    expect(jobState(job({ pending: true, sms: { status: 'Scheduled', at: null } })).label).toBe('Pending');
    expect(jobState(job({ outcome: 'Confirmed', pending: true })).label).toBe('Confirmed');
    expect(jobState(job({ outcome: 'Reschedule' })).label).toBe('Wants another time');
  });

  it('flags a failure and a call nobody answered', () => {
    expect(jobState(job({ sms: { status: 'Failed', at: null } })).kind).toBe('error');
    expect(jobState(job({ call: { status: 'NoAnswer', at: null } })).label).toBe('No answer');
    expect(jobState(job({ sms: { status: 'Sent', at: null } })).label).toBe('Not confirmed');
  });
});

describe('filters', () => {
  it('needs attention: declined, reschedule, failed or unanswered, never confirmed or pending', () => {
    expect(needsAttention(job({ outcome: 'Declined' }))).toBe(true);
    expect(needsAttention(job({ call: { status: 'NoAnswer', at: null } }))).toBe(true);
    expect(needsAttention(job({ outcome: 'Confirmed', call: { status: 'NoAnswer', at: null } }))).toBe(false);
    expect(needsAttention(job({ pending: true, sms: { status: 'Failed', at: null } }))).toBe(false);
  });

  it('each tab picks its jobs', () => {
    expect(matchesFilter(base, 'not-contacted')).toBe(true);
    expect(matchesFilter(job({ sms: { status: 'Sent', at: null } }), 'not-contacted')).toBe(false);
    expect(matchesFilter(job({ replyCount: 2 }), 'replied')).toBe(true);
    expect(matchesFilter(job({ outcome: 'Confirmed' }), 'confirmed')).toBe(true);
  });

  it('search covers job number, receiver, address and contact details', () => {
    expect(matchesSearch(base, 'albany')).toBe(true);
    expect(matchesSearch(base, 'e106')).toBe(true);
    expect(matchesSearch(base, 'jane@')).toBe(true);
    expect(matchesSearch(base, 'nowhere')).toBe(false);
  });

  it('skips confirmed and pending, like the server', () => {
    expect(wouldSkip(job({ outcome: 'Confirmed' }))).toBe(true);
    expect(wouldSkip(job({ pending: true }))).toBe(true);
    expect(wouldSkip(job({ outcome: 'Replied' }))).toBe(false);
  });
});

describe('smsLength', () => {
  it('counts one text up to 160 plain characters, then 153 per part', () => {
    expect(smsLength('a'.repeat(160))).toEqual({ chars: 160, segments: 1, unicode: false });
    expect(smsLength('a'.repeat(161)).segments).toBe(2);
    expect(smsLength('').segments).toBe(0);
  });

  it('counts extension characters twice and drops to 70 for unicode', () => {
    expect(smsLength('€').chars).toBe(2);
    const maori = 'Kia ora, ā tōna wā';
    expect(smsLength(maori).unicode).toBe(true);
    expect(smsLength('ā'.repeat(71)).segments).toBe(2);
  });
});

describe('previewTemplate', () => {
  it('fills the placeholders and tidies empty ones', () => {
    const text = previewTemplate('Hi [FirstName], coming [Date] [Window]. Ref [JobNumber]', base, {
      date: 'Tuesday 3 December',
      window: '',
    });
    expect(text).toBe('Hi Jane, coming Tuesday 3 December. Ref E10683T');
  });

  it('adds the suburb to the address once', () => {
    expect(previewTemplate('[Address]', base, { date: '', window: '' })).toBe('12 Queen St, Albany');
  });
});

describe('dates', () => {
  it('spokenDate reads the calendar date', () => {
    expect(spokenDate('2026-12-03')).toBe('Thursday 3 December');
  });

  it('presets drop times already past', () => {
    expect(schedulePresets('2026-12-03', '2026-12-02', '2026-12-02T19:00').map((p) => p.value))
      .toEqual(['2026-12-03T07:00', '2026-12-03T08:00']);
  });

  it('statusChip names a job with no message', () => {
    expect(statusChip(null).label).toBe('Not sent');
    expect(statusChip('Held').label).toBe('Held (pre-live)');
  });
});
