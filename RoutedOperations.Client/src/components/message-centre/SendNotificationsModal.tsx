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
import { channelCounts, confirmTitle, countsPhrase, newRequestId, retryableJobNumbers, whenText } from '../../lib/messageCentreSend';
import { Box, Group, Stack, Text } from '@mantine/core';
import classes from './SendNotificationsModal.module.css';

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
    requestId.current = newRequestId();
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
      requestId.current = newRequestId(); // anything sent next is a new send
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
    requestId.current = newRequestId(); // the content may change, so it is not the same send any more
    setError(null);
    setStep('edit');
  };

  const verb = when === 'later' ? 'Schedule' : 'Send';
  const counts = channelCounts(targets, picked, skip);
  const title = step === 'edit' ? 'Send receiver notifications'
    : step === 'confirm' ? confirmTitle(counts, when === 'later')
      : 'Send finished';

  const footer = step === 'edit' ? (
    <Group gap="sm" justify="space-between" wrap="nowrap" w="100%">
      <Text component="span" fz="xs" c="red">{problem}</Text>
      <Group gap={8} align="stretch" wrap="nowrap">
        <Button variant="neutral" onClick={close}>Cancel</Button>
        <Button variant="primary" onClick={() => setStep('confirm')} disabled={!!problem}>Review and send</Button>
      </Group>
    </Group>
  ) : step === 'confirm' ? (
    <Group gap={8} justify="flex-end" wrap="nowrap" w="100%">
      <Button variant="neutral" onClick={backToEdit} disabled={submitting}>Back</Button>
      <Button variant="primary" onClick={send} disabled={!!problem || submitting}>
        {error ? 'Try again' : when === 'later' ? 'Schedule' : 'Send now'}
      </Button>
    </Group>
  ) : (
    <Group gap={8} justify="flex-end" wrap="nowrap" w="100%">
      {retryable.length > 0 && (
        <Button variant="neutral" onClick={retrySkipped} disabled={submitting}>
          Try again for {retryable.length} job{retryable.length === 1 ? '' : 's'}
        </Button>
      )}
      <Button variant="primary" onClick={close}>Done</Button>
    </Group>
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
        <Stack gap="sm" fz="sm">
          <p>
            {verb === 'Send' ? 'Sending now' : `Scheduled for ${whenText(at)} (tenant time)`}: {countsPhrase(counts)}
            {willSkip > 0 ? `. ${willSkip} job${willSkip === 1 ? '' : 's'} left out (already confirmed or waiting).` : '.'}
            {' '}Anything that cannot be sent is listed afterwards.
          </p>
          {sample && (
            <Box bdrs="sm" bd="1px solid var(--dd-outline-variant)" bg="var(--dd-surface)" p="sm">
              <Box mb={4} fz="xs" fw={600} c="dimmed">
                This is what {sample.receiverName || sample.jobNumber} will get
              </Box>
              {channels.Sms && (
                <Text component="p" bdrs="sm" bg="var(--dd-surface-container)" px="sm" py={8} className={classes.previewBubble}>
                  {previewTemplate(smsBody, sample, { date, window: windowText })}
                </Text>
              )}
              {channels.Email && (
                <Box mt={8} bdrs="sm" bg="var(--dd-surface-container)" px="sm" py={8} className={classes.previewBubble}>
                  <Box fw={600}>{previewTemplate(subject, sample, { date, window: windowText })}</Box>
                  <Text component="p" mt={4} className={classes.preWrap}>{previewTemplate(emailBody, sample, { date, window: windowText })}</Text>
                </Box>
              )}
              {channels.Call && (
                <Text component="p" mt={8} bdrs="sm" bg="var(--dd-surface-container)" px="sm" py={8} className={classes.previewBubble}>
                  A DFRNT Voice call
                  {callScript.trim() ? `. Notes: ${previewTemplate(callScript, sample, { date, window: windowText })}` : '.'}
                </Text>
              )}
            </Box>
          )}
          {error && <Text role="alert" component="p" c="red">{error} Nothing is lost: try again, it will not send twice.</Text>}
        </Stack>
      )}

      {step === 'result' && result && (
        <Stack gap="sm" fz="sm" role="status">
          <Text component="p" fw={600}>
            {result.created} queued{result.held > 0 ? `, ${result.held} held until the tenant is live` : ''}
            {result.skipped.length > 0 ? `, ${result.skipped.length} skipped` : ''}.
          </Text>
          {result.skipped.length > 0 && (
            <ul className={classes.skippedList}>
              {result.skipped.map((s, i) => (
                <li key={`${s.jobNumber}-${i}`}>
                  <Text component="span" ff="monospace">{s.jobNumber ?? '?'}</Text>: {s.reason}
                </li>
              ))}
            </ul>
          )}
          {error && <Text role="alert" component="p" c="red">{error}</Text>}
        </Stack>
      )}

      <div className={step === 'edit' ? classes.editGrid : classes.editGridHidden}>
        <Stack gap="md">
          <fieldset>
            <legend className={classes.fieldLabel}>Send to</legend>
            <label className={classes.optionRow}>
              <input type="radio" checked={scope === 'selected'} disabled={selected.length === 0} onChange={() => setScope('selected')} />
              {selected.length} selected job{selected.length === 1 ? '' : 's'}
            </label>
            <label className={classes.optionRow}>
              <input type="radio" checked={scope === 'matching'} onChange={() => setScope('matching')} />
              All {matching.length} job{matching.length === 1 ? '' : 's'} in this view
            </label>
            <label className={classes.skipCallout}>
              <input type="checkbox" className={classes.calloutCheck} checked={skip} onChange={(e) => setSkip(e.target.checked)} />
              <span>
                Leave out jobs that have already confirmed or already have a message waiting to go
                {willSkip > 0 && <strong> ({willSkip} left out)</strong>}.
              </span>
            </label>
          </fieldset>

          <fieldset>
            <legend className={classes.fieldLabel}>Channels</legend>
            <Group gap="md" align="stretch">
              {(['Sms', 'Email', 'Call'] as Channel[]).map((c) => (
                <label key={c} className={c === 'Call' && !callsEnabled ? classes.optionRowDisabled : classes.optionRow}>
                  <input
                    type="checkbox"
                    checked={channels[c]}
                    disabled={c === 'Call' && !callsEnabled}
                    onChange={(e) => setChannels((p) => ({ ...p, [c]: e.target.checked }))}
                  />
                  {c === 'Sms' ? 'Text' : c === 'Email' ? 'Email' : 'Call (DFRNT Voice)'}
                </label>
              ))}
            </Group>
            {!callsEnabled && (
              <Text component="p" mt={4} fz="xs" c="dimmed">Calls need DFRNT Voice outbound calling set up for this tenant.</Text>
            )}
            {(noMobile > 0 || noEmail > 0) && (
              <Text component="p" mt={4} fz="xs" c="orange">
                {noMobile > 0 && `${noMobile} with no mobile. `}
                {noEmail > 0 && `${noEmail} with no email. `}
                Those are skipped for that channel.
              </Text>
            )}
          </fieldset>

          <div>
            <label className={classes.fieldLabel} htmlFor="mc-template">Message</label>
            <select id="mc-template" className={classes.control} value={templateKey} onChange={(e) => setTemplateKey(e.target.value)}>
              {templates.map((t) => <option key={t.key} value={t.key}>{t.name}</option>)}
            </select>
          </div>

          <div>
            <label className={classes.fieldLabel} htmlFor="mc-window">Delivery window to tell them (optional)</label>
            <input
              id="mc-window"
              className={classes.control}
              placeholder="e.g. between 9am and 1pm"
              value={windowText}
              onChange={(e) => setWindowText(e.target.value)}
            />
          </div>

          <fieldset>
            <legend className={classes.fieldLabel}>When</legend>
            <label className={classes.optionRow}>
              <input type="radio" checked={when === 'now'} onChange={() => setWhen('now')} /> Send now
            </label>
            <label className={classes.optionRow}>
              <input type="radio" checked={when === 'later'} onChange={() => setWhen('later')} /> Schedule for a time that suits
            </label>
            {when === 'later' && (
              <Stack gap={6} mt={6} pl={24}>
                <input
                  type="datetime-local"
                  aria-label="Send at"
                  className={classes.control}
                  value={at}
                  min={nowLocal}
                  onChange={(e) => setAt(e.target.value)}
                />
                <Group gap={6} align="stretch">
                  {presets.map((p) => (
                    <Button key={p.value} size="sm" variant="neutral" active={at === p.value} onClick={() => setAt(p.value)}>
                      {p.label}
                    </Button>
                  ))}
                </Group>
                <Text component="p" fz="xs" c="dimmed">Times are in the tenant's time zone.</Text>
              </Stack>
            )}
          </fieldset>
        </Stack>

        <Stack gap="md">
          {channels.Sms && (
            <div>
              <label className={classes.fieldLabel} htmlFor="mc-sms">Text message</label>
              <textarea id="mc-sms" rows={4} className={classes.control} value={smsBody} onChange={(e) => setSmsBody(e.target.value)} />
              <Text component="p" mt={2} fz="xs" c={sms.segments > 2 ? 'orange' : 'dimmed'}>
                {sms.chars} characters, {sms.segments} text{sms.segments === 1 ? '' : 's'} each{sms.unicode ? ' (special characters)' : ''}
              </Text>
            </div>
          )}
          {channels.Email && (
            <Stack gap={8}>
              <div>
                <label className={classes.fieldLabel} htmlFor="mc-subject">Email subject</label>
                <input id="mc-subject" className={classes.control} value={subject} onChange={(e) => setSubject(e.target.value)} />
              </div>
              <div>
                <label className={classes.fieldLabel} htmlFor="mc-email">Email message</label>
                <textarea id="mc-email" rows={6} className={classes.control} value={emailBody} onChange={(e) => setEmailBody(e.target.value)} />
              </div>
            </Stack>
          )}
          {channels.Call && (
            <div>
              <label className={classes.fieldLabel} htmlFor="mc-call">Notes for the call (optional)</label>
              <textarea
                id="mc-call"
                rows={3}
                className={classes.control}
                placeholder="e.g. Ask for a gate code if it's a rural address"
                value={callScript}
                onChange={(e) => setCallScript(e.target.value)}
              />
              <Text component="p" mt={2} fz="xs" c="dimmed">
                The DFRNT Voice agent says who's calling and when the delivery is coming, asks if that suits and takes
                down any instructions. It never changes the job: anything they ask for comes back here.
              </Text>
            </div>
          )}
          <Text component="p" fz="xs" c="dimmed">
            Fill-ins: [FirstName] [Name] [JobNumber] [Sender] [Address] [Date] [Window]
          </Text>

          {sample && (channels.Sms || channels.Email) && (
            <Box bdrs="sm" bd="1px solid var(--dd-outline-variant)" bg="var(--dd-surface)" p="sm">
              <Box mb={4} fz="xs" fw={600} c="dimmed">
                Preview for {sample.jobNumber}{sample.receiverName ? ` (${sample.receiverName})` : ''}
              </Box>
              {channels.Sms && (
                <Text component="p" bdrs="sm" bg="var(--dd-surface-container)" px="sm" py={8} fz="sm" className={classes.previewBubble}>
                  {previewTemplate(smsBody, sample, { date, window: windowText })}
                </Text>
              )}
              {channels.Email && (
                <Box mt={8} bdrs="sm" bg="var(--dd-surface-container)" px="sm" py={8} fz="sm" className={classes.previewBubble}>
                  <Box fw={600}>{previewTemplate(subject, sample, { date, window: windowText })}</Box>
                  <Text component="p" mt={4} className={classes.preWrap}>{previewTemplate(emailBody, sample, { date, window: windowText })}</Text>
                </Box>
              )}
              <Text component="p" mt={4} c="dimmed" fz={11}>[Sender] shows the client's name when it is sent.</Text>
            </Box>
          )}
        </Stack>
      </div>
    </Modal>
  );
}
