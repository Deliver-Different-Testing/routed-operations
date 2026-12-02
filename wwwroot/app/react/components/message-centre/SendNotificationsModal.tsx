import { useEffect, useMemo, useRef, useState } from 'react';
import { Modal } from '../common/Modal';
import { Button } from '../common/Button';
import type {
  Channel,
  MessageCentreJob,
  MessageTemplate,
  SendNotificationsRequest,
  SendNotificationsResult,
} from '../../services/messageCentreService';
import { previewTemplate, schedulePresets, smsLength, spokenDate, wouldSkip } from '../../lib/messageCentre';
import { channelCounts, confirmTitle, countsPhrase, retryableJobNumbers, whenText } from '../../lib/messageCentreSend';

// "Send notifications" dialog. Shape follows the brief's example: who it goes
// to (the selected jobs or every job in the current view), which channels,
// then what is said and when. The server fills each job's details in and
// skips what can't be sent; the result lists what was skipped and why.

interface Props {
  open: boolean;
  onClose: () => void;
  selected: MessageCentreJob[];
  matching: MessageCentreJob[];
  templates: MessageTemplate[];
  callsEnabled: boolean;
  runDate: string;
  previousDay: string;
  /** Tenant wall clock now, "yyyy-MM-ddTHH:mm". */
  nowLocal: string;
  /** Resolves with the server's result; rejects with an Error whose message is shown in the dialog. */
  onSend: (req: SendRequest) => Promise<SendNotificationsResult>;
}

type SendRequest = Omit<SendNotificationsRequest, 'date' | 'clientIds' | 'regionIds' | 'includeOnDemand'>;
type JobRef = { jobId: number; bulkJobId: number };
type When = 'now' | 'later';
type Step = 'edit' | 'confirm' | 'result';

const label = 'block text-xs font-medium text-text-secondary mb-1';
const input = 'w-full rounded border border-border px-2 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-brand-cyan/40';

export function SendNotificationsModal({
  open, onClose, selected, matching, templates, callsEnabled, runDate, previousDay, nowLocal, onSend,
}: Props) {
  const [scope, setScope] = useState<'selected' | 'matching'>('selected');
  const [channels, setChannels] = useState<Record<Channel, boolean>>({ Sms: true, Email: false, Call: false });
  const [templateKey, setTemplateKey] = useState('delivery-today');
  const [subject, setSubject] = useState('');
  const [smsBody, setSmsBody] = useState('');
  const [emailBody, setEmailBody] = useState('');
  const [callScript, setCallScript] = useState('');
  const [windowText, setWindowText] = useState('');
  const [when, setWhen] = useState<When>('now');
  const [at, setAt] = useState('');
  const [skip, setSkip] = useState(true);
  const [step, setStep] = useState<Step>('edit');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<SendNotificationsResult | null>(null);
  // The request behind `result` and its jobs by number, so a retry sends only what could not be queued.
  const [lastSent, setLastSent] = useState<{ req: SendRequest; numbers: Map<string, JobRef> } | null>(null);
  // One id per dialog open. A retry of the same submit reuses it (same send, never a second one);
  // it is replaced when the person goes back to edit or starts a new send.
  const requestId = useRef('');
  const inFlight = useRef(false);

  // Fresh dialog each time it opens: selected jobs if any, else the view.
  useEffect(() => {
    if (!open) return;
    requestId.current = crypto.randomUUID();
    setStep('edit');
    setError(null);
    setResult(null);
    setLastSent(null);
    setScope(selected.length > 0 ? 'selected' : 'matching');
    setWhen('now');
    setAt(schedulePresets(runDate, previousDay, nowLocal)[0]?.value ?? '');
  }, [open]); // only on open: later edits to the selection must not reset the dialog

  // Picking a template fills the message boxes (they stay editable).
  useEffect(() => {
    const t = templates.find((x) => x.key === templateKey);
    if (!t) return;
    setSubject(t.subject);
    setSmsBody(t.sms);
    setEmailBody(t.email);
    setCallScript(t.callScript);
  }, [templateKey, templates]);

  const targets = scope === 'selected' ? selected : matching;
  const willSkip = skip ? targets.filter(wouldSkip).length : 0;
  const sample = targets.find((j) => !skip || !wouldSkip(j)) ?? targets[0] ?? null;
  const picked = (Object.keys(channels) as Channel[]).filter((c) => channels[c]);
  const date = spokenDate(runDate);
  const sms = smsLength(previewTemplate(smsBody, sample, { date, window: windowText }));
  const presets = schedulePresets(runDate, previousDay, nowLocal);
  const noMobile = channels.Sms || channels.Call ? targets.filter((j) => !j.mobile).length : 0;
  const noEmail = channels.Email ? targets.filter((j) => !j.email).length : 0;

  const problem = useMemo(() => {
    if (targets.length === 0) return 'No jobs to send to.';
    if (picked.length === 0) return 'Pick at least one channel.';
    if (channels.Sms && !smsBody.trim()) return 'Write the text message.';
    if (channels.Email && (!subject.trim() || !emailBody.trim())) return 'Write the email subject and message.';
    if (when === 'later' && !at) return 'Pick when to send.';
    if (when === 'later' && at <= nowLocal) return 'That time has already passed.';
    return null;
  }, [targets.length, picked.length, channels, smsBody, subject, emailBody, when, at, nowLocal]);

  const submit = async (req: SendRequest, numbers: Map<string, JobRef>) => {
    if (inFlight.current) return; // double click: the first request is still out
    inFlight.current = true;
    setSubmitting(true);
    setError(null);
    try {
      const r = await onSend(req);
      setResult(r);
      setLastSent({ req, numbers });
      setStep('result');
      requestId.current = crypto.randomUUID(); // anything sent next is a new send
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not send.'); // stay open; the same id is reused on retry
    } finally {
      inFlight.current = false;
      setSubmitting(false);
    }
  };

  const send = () => {
    if (problem) return;
    const numbers = new Map<string, JobRef>();
    targets.forEach((j) => { if (j.jobNumber) numbers.set(j.jobNumber, { jobId: j.jobId, bulkJobId: j.bulkJobId }); });
    void submit({
      jobs: targets.map((j) => ({ jobId: j.jobId, bulkJobId: j.bulkJobId })),
      channels: picked,
      subject,
      smsBody,
      emailBody,
      callScript,
      window: windowText,
      scheduledForLocal: when === 'later' ? at : undefined,
      skipConfirmedOrPending: skip,
      clientRequestId: requestId.current,
    }, numbers);
  };

  const retryable = result && lastSent ? retryableJobNumbers(result.skipped).filter((n) => lastSent.numbers.has(n)) : [];
  const retrySkipped = () => {
    if (!lastSent || retryable.length === 0) return;
    void submit(
      { ...lastSent.req, jobs: retryable.map((n) => lastSent.numbers.get(n)!), skipConfirmedOrPending: true, clientRequestId: requestId.current },
      lastSent.numbers,
    );
  };

  const close = () => { if (!submitting) onClose(); };
  const backToEdit = () => {
    requestId.current = crypto.randomUUID(); // the content may change, so it is not the same send any more
    setError(null);
    setStep('edit');
  };

  const verb = when === 'later' ? 'Schedule' : 'Send';
  const counts = channelCounts(targets, picked, skip);
  const title = step === 'edit' ? 'Send receiver notifications'
    : step === 'confirm' ? confirmTitle(counts, when === 'later')
      : 'Send finished';

  const footer = step === 'edit' ? (
    <div className="flex w-full items-center justify-between gap-3">
      <span className="text-xs text-error">{problem}</span>
      <div className="flex gap-2">
        <Button variant="neutral" onClick={close}>Cancel</Button>
        <Button variant="primary" onClick={() => setStep('confirm')} disabled={!!problem}>Review and send</Button>
      </div>
    </div>
  ) : step === 'confirm' ? (
    <div className="flex w-full items-center justify-end gap-2">
      <Button variant="neutral" onClick={backToEdit} disabled={submitting}>Back</Button>
      <Button variant="primary" onClick={send} disabled={!!problem || submitting}>
        {error ? 'Try again' : when === 'later' ? 'Schedule' : 'Send now'}
      </Button>
    </div>
  ) : (
    <div className="flex w-full items-center justify-end gap-2">
      {retryable.length > 0 && (
        <Button variant="neutral" onClick={retrySkipped} disabled={submitting}>
          Try again for {retryable.length} job{retryable.length === 1 ? '' : 's'}
        </Button>
      )}
      <Button variant="primary" onClick={close}>Done</Button>
    </div>
  );

  return (
    <Modal
      open={open}
      onClose={close}
      title={title}
      size="3xl"
      loading={submitting}
      loadingMessage="Queuing messages..."
      footer={footer}
    >
      {step === 'confirm' && (
        <div className="space-y-3 text-sm">
          <p>
            {verb === 'Send' ? 'Sending now' : `Scheduled for ${whenText(at)} (tenant time)`}: {countsPhrase(counts)}
            {willSkip > 0 ? `. ${willSkip} job${willSkip === 1 ? '' : 's'} left out (already confirmed or waiting).` : '.'}
            {' '}Anything that cannot be sent is listed afterwards.
          </p>
          {sample && (
            <div className="rounded border border-border-light bg-surface-cream p-3">
              <div className="mb-1 text-xs font-semibold text-text-secondary">
                This is what {sample.receiverName || sample.jobNumber} will get
              </div>
              {channels.Sms && (
                <p className="whitespace-pre-wrap rounded-lg bg-white px-3 py-2 shadow-sm">
                  {previewTemplate(smsBody, sample, { date, window: windowText })}
                </p>
              )}
              {channels.Email && (
                <div className="mt-2 rounded-lg bg-white px-3 py-2 shadow-sm">
                  <div className="font-semibold">{previewTemplate(subject, sample, { date, window: windowText })}</div>
                  <p className="mt-1 whitespace-pre-wrap">{previewTemplate(emailBody, sample, { date, window: windowText })}</p>
                </div>
              )}
              {channels.Call && (
                <p className="mt-2 whitespace-pre-wrap rounded-lg bg-white px-3 py-2 shadow-sm">
                  A DFRNT Voice call
                  {callScript.trim() ? `. Notes: ${previewTemplate(callScript, sample, { date, window: windowText })}` : '.'}
                </p>
              )}
            </div>
          )}
          {error && <p role="alert" className="text-error">{error} Nothing is lost: try again, it will not send twice.</p>}
        </div>
      )}

      {step === 'result' && result && (
        <div className="space-y-3 text-sm" role="status">
          <p className="font-semibold">
            {result.created} queued{result.held > 0 ? `, ${result.held} held until the tenant is live` : ''}
            {result.skipped.length > 0 ? `, ${result.skipped.length} skipped` : ''}.
          </p>
          {result.skipped.length > 0 && (
            <ul className="max-h-64 space-y-1 overflow-auto rounded border border-border-light bg-surface-cream p-3">
              {result.skipped.map((s, i) => (
                <li key={`${s.jobNumber}-${i}`}>
                  <span className="font-mono">{s.jobNumber ?? '?'}</span>: {s.reason}
                </li>
              ))}
            </ul>
          )}
          {error && <p role="alert" className="text-error">{error}</p>}
        </div>
      )}

      <div className={`grid gap-5 md:grid-cols-[1fr_1fr] ${step === 'edit' ? '' : 'hidden'}`}>
        <div className="space-y-4">
          <fieldset>
            <legend className={label}>Send to</legend>
            <label className="flex items-center gap-2 text-sm py-0.5">
              <input type="radio" checked={scope === 'selected'} disabled={selected.length === 0} onChange={() => setScope('selected')} />
              {selected.length} selected job{selected.length === 1 ? '' : 's'}
            </label>
            <label className="flex items-center gap-2 text-sm py-0.5">
              <input type="radio" checked={scope === 'matching'} onChange={() => setScope('matching')} />
              All {matching.length} job{matching.length === 1 ? '' : 's'} in this view
            </label>
            <label className="mt-2 flex items-start gap-2 rounded bg-brand-cyan/10 px-2 py-1.5 text-xs text-text-primary">
              <input type="checkbox" className="mt-0.5" checked={skip} onChange={(e) => setSkip(e.target.checked)} />
              <span>
                Leave out jobs that have already confirmed or already have a message waiting to go
                {willSkip > 0 && <strong> ({willSkip} left out)</strong>}.
              </span>
            </label>
          </fieldset>

          <fieldset>
            <legend className={label}>Channels</legend>
            <div className="flex flex-wrap gap-4">
              {(['Sms', 'Email', 'Call'] as Channel[]).map((c) => (
                <label key={c} className={`flex items-center gap-2 text-sm ${c === 'Call' && !callsEnabled ? 'opacity-50' : ''}`}>
                  <input
                    type="checkbox"
                    checked={channels[c]}
                    disabled={c === 'Call' && !callsEnabled}
                    onChange={(e) => setChannels((p) => ({ ...p, [c]: e.target.checked }))}
                  />
                  {c === 'Sms' ? 'Text' : c === 'Email' ? 'Email' : 'Call (DFRNT Voice)'}
                </label>
              ))}
            </div>
            {!callsEnabled && (
              <p className="mt-1 text-xs text-text-secondary">Calls need DFRNT Voice outbound calling set up for this tenant.</p>
            )}
            {(noMobile > 0 || noEmail > 0) && (
              <p className="mt-1 text-xs text-warning">
                {noMobile > 0 && `${noMobile} with no mobile. `}
                {noEmail > 0 && `${noEmail} with no email. `}
                Those are skipped for that channel.
              </p>
            )}
          </fieldset>

          <div>
            <label className={label} htmlFor="mc-template">Message</label>
            <select id="mc-template" className={input} value={templateKey} onChange={(e) => setTemplateKey(e.target.value)}>
              {templates.map((t) => <option key={t.key} value={t.key}>{t.name}</option>)}
            </select>
          </div>

          <div>
            <label className={label} htmlFor="mc-window">Delivery window to tell them (optional)</label>
            <input
              id="mc-window"
              className={input}
              placeholder="e.g. between 9am and 1pm"
              value={windowText}
              onChange={(e) => setWindowText(e.target.value)}
            />
          </div>

          <fieldset>
            <legend className={label}>When</legend>
            <label className="flex items-center gap-2 text-sm py-0.5">
              <input type="radio" checked={when === 'now'} onChange={() => setWhen('now')} /> Send now
            </label>
            <label className="flex items-center gap-2 text-sm py-0.5">
              <input type="radio" checked={when === 'later'} onChange={() => setWhen('later')} /> Schedule for a time that suits
            </label>
            {when === 'later' && (
              <div className="mt-1.5 space-y-1.5 pl-6">
                <input
                  type="datetime-local"
                  aria-label="Send at"
                  className={input}
                  value={at}
                  min={nowLocal}
                  onChange={(e) => setAt(e.target.value)}
                />
                <div className="flex flex-wrap gap-1.5">
                  {presets.map((p) => (
                    <Button key={p.value} size="sm" variant="neutral" active={at === p.value} onClick={() => setAt(p.value)}>
                      {p.label}
                    </Button>
                  ))}
                </div>
                <p className="text-xs text-text-secondary">Times are in the tenant's time zone.</p>
              </div>
            )}
          </fieldset>
        </div>

        <div className="space-y-4">
          {channels.Sms && (
            <div>
              <label className={label} htmlFor="mc-sms">Text message</label>
              <textarea id="mc-sms" rows={4} className={input} value={smsBody} onChange={(e) => setSmsBody(e.target.value)} />
              <p className={`mt-0.5 text-xs ${sms.segments > 2 ? 'text-warning' : 'text-text-secondary'}`}>
                {sms.chars} characters, {sms.segments} text{sms.segments === 1 ? '' : 's'} each{sms.unicode ? ' (special characters)' : ''}
              </p>
            </div>
          )}
          {channels.Email && (
            <div className="space-y-2">
              <div>
                <label className={label} htmlFor="mc-subject">Email subject</label>
                <input id="mc-subject" className={input} value={subject} onChange={(e) => setSubject(e.target.value)} />
              </div>
              <div>
                <label className={label} htmlFor="mc-email">Email message</label>
                <textarea id="mc-email" rows={6} className={input} value={emailBody} onChange={(e) => setEmailBody(e.target.value)} />
              </div>
            </div>
          )}
          {channels.Call && (
            <div>
              <label className={label} htmlFor="mc-call">Notes for the call (optional)</label>
              <textarea
                id="mc-call"
                rows={3}
                className={input}
                placeholder="e.g. Ask for a gate code if it's a rural address"
                value={callScript}
                onChange={(e) => setCallScript(e.target.value)}
              />
              <p className="mt-0.5 text-xs text-text-secondary">
                The DFRNT Voice agent says who's calling and when the delivery is coming, asks if that suits and takes
                down any instructions. It never changes the job: anything they ask for comes back here.
              </p>
            </div>
          )}
          <p className="text-xs text-text-secondary">
            Fill-ins: [FirstName] [Name] [JobNumber] [Sender] [Address] [Date] [Window]
          </p>

          {sample && (channels.Sms || channels.Email) && (
            <div className="rounded border border-border-light bg-surface-cream p-3">
              <div className="mb-1 text-xs font-semibold text-text-secondary">
                Preview for {sample.jobNumber}{sample.receiverName ? ` (${sample.receiverName})` : ''}
              </div>
              {channels.Sms && (
                <p className="whitespace-pre-wrap rounded-lg bg-white px-3 py-2 text-sm shadow-sm">
                  {previewTemplate(smsBody, sample, { date, window: windowText })}
                </p>
              )}
              {channels.Email && (
                <div className="mt-2 rounded-lg bg-white px-3 py-2 text-sm shadow-sm">
                  <div className="font-semibold">{previewTemplate(subject, sample, { date, window: windowText })}</div>
                  <p className="mt-1 whitespace-pre-wrap">{previewTemplate(emailBody, sample, { date, window: windowText })}</p>
                </div>
              )}
              <p className="mt-1 text-[11px] text-text-secondary">[Sender] shows the client's name when it is sent.</p>
            </div>
          )}
        </div>
      </div>
    </Modal>
  );
}
