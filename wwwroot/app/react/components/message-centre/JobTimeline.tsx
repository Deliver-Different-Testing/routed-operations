import { StatusChip } from './StatusChip';
import { Button } from '../common/Button';
import type { NotificationDetail, Outcome } from '../../services/messageCentreService';
import { callResultLabel, channelLabel, outcomeChip, statusChip } from '../../lib/messageCentre';

// Everything sent to one receiver, oldest first: each text / email / call,
// the replies under the text they answered, and each call's result and
// transcript. Dispatch can cancel what hasn't gone and record an outcome.

interface Props {
  items: NotificationDetail[];
  formatTime: (iso: string | null | undefined) => string;
  busyId: number | null;
  onCancel: (id: number) => void;
  onOutcome: (id: number, outcome: Outcome | null) => void;
}

const OUTCOMES: { value: Outcome; label: string }[] = [
  { value: 'Confirmed', label: 'Confirmed' },
  { value: 'Reschedule', label: 'Wants another time' },
  { value: 'Declined', label: 'Declined' },
  { value: 'Replied', label: 'Replied (no decision)' },
];

function Bubble({ who, children, at }: { who: 'us' | 'them'; children: React.ReactNode; at?: string }) {
  return (
    <div className={`flex ${who === 'us' ? 'justify-start' : 'justify-end'}`}>
      <div
        className={`max-w-[85%] whitespace-pre-wrap [overflow-wrap:anywhere] rounded-2xl px-3 py-1.5 text-sm ${
          who === 'us' ? 'rounded-bl-sm bg-surface-light text-text-primary' : 'rounded-br-sm bg-brand-cyan/25 text-text-primary'
        }`}
      >
        {children}
        {at && <div className="mt-0.5 text-[10px] text-text-secondary">{at}</div>}
      </div>
    </div>
  );
}

export function JobTimeline({ items, formatTime, busyId, onCancel, onOutcome }: Props) {
  if (items.length === 0) {
    return <p className="p-4 text-sm text-text-secondary">Nothing has been sent to this receiver yet.</p>;
  }
  return (
    <ol className="space-y-3 p-3">
      {items.map((n) => {
        const chip = statusChip(n.status);
        const outcome = outcomeChip(n.outcome);
        const canCancel = n.status === 'Scheduled' || n.status === 'Held';
        return (
          <li key={n.id} className="rounded border border-border bg-surface-white shadow-sm">
            <div className="flex flex-wrap items-center gap-2 border-b border-border-light bg-surface-cream px-3 py-1.5">
              <span className="text-sm font-semibold">{channelLabel(n.channel)}</span>
              <span className="text-xs text-text-secondary">to {n.recipient}</span>
              <StatusChip label={chip.label} kind={chip.kind} />
              {outcome && <StatusChip label={outcome.label} kind={outcome.kind} />}
              <span className="ml-auto text-xs text-text-secondary">
                {n.sentAtUtc ? `Sent ${formatTime(n.sentAtUtc)}` : n.scheduledForUtc ? `For ${formatTime(n.scheduledForUtc)}` : ''}
              </span>
            </div>
            <div className="space-y-2 px-3 py-2">
              {n.failureReason && <p className="whitespace-pre-wrap text-xs text-error">{n.failureReason}</p>}

              {n.channel !== 'Call' && n.body && (
                <Bubble who="us">
                  {n.subject && <div className="mb-1 font-semibold">{n.subject}</div>}
                  {n.body}
                </Bubble>
              )}
              {n.replies.map((r) => (
                <Bubble key={r.id} who="them" at={formatTime(r.receivedUtc)}>{r.body}</Bubble>
              ))}
              {n.channel === 'Sms' && n.status === 'Sent' && n.replies.length === 0 && (
                <p className="text-xs text-text-secondary">No reply yet.</p>
              )}

              {n.channel === 'Call' && (
                <div className="space-y-2">
                  {n.body && <p className="whitespace-pre-wrap text-xs text-text-secondary">Notes for the call: {n.body}</p>}
                  {n.call && (n.call.result || n.call.summary) && (
                    <div className="rounded bg-surface-light px-2 py-1.5 text-sm">
                      <strong>{callResultLabel(n.call.result) ?? 'Call'}</strong>
                      {n.call.durationSeconds ? ` · ${Math.round(n.call.durationSeconds)}s` : ''}
                      {n.call.reason && <div className="whitespace-pre-wrap text-xs">They said: {n.call.reason}</div>}
                      {n.call.instructions && <div className="whitespace-pre-wrap text-xs">Delivery instructions: {n.call.instructions}</div>}
                    </div>
                  )}
                  {n.call && n.call.transcript.length > 0 && (
                    <details open className="group">
                      <summary className="cursor-pointer text-xs font-semibold text-text-secondary">Transcript</summary>
                      <div className="mt-1.5 space-y-1.5">
                        {n.call.transcript.map((t, i) => (
                          <Bubble key={i} who={t.speaker === 'Agent' ? 'us' : 'them'}>{t.text}</Bubble>
                        ))}
                      </div>
                    </details>
                  )}
                  {n.status === 'Answered' && n.call && n.call.transcript.length === 0 && (
                    <p className="text-xs text-text-secondary">The transcript isn't available yet.</p>
                  )}
                </div>
              )}

              <div className="flex flex-wrap items-center gap-2 pt-1">
                <label className="flex items-center gap-1 text-xs text-text-secondary">
                  Outcome
                  <select
                    aria-label={`Outcome for ${channelLabel(n.channel)} ${n.id}`}
                    className="rounded border border-border px-1 py-0.5 text-xs"
                    value={n.outcome ?? ''}
                    disabled={busyId === n.id}
                    onChange={(e) => onOutcome(n.id, (e.target.value || null) as Outcome | null)}
                  >
                    <option value="">Not set</option>
                    {OUTCOMES.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                  </select>
                </label>
                {canCancel && (
                  <Button size="sm" variant="danger" disabled={busyId === n.id} onClick={() => onCancel(n.id)}>
                    Cancel {n.status === 'Held' ? 'draft' : 'scheduled'} {channelLabel(n.channel).toLowerCase()}
                  </Button>
                )}
                <span className="ml-auto text-[11px] text-text-secondary">by {n.createdBy ?? 'unknown'}</span>
              </div>
            </div>
          </li>
        );
      })}
    </ol>
  );
}
