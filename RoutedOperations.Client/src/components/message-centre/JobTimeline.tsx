import { StatusChip } from './StatusChip';
import { Button } from '../common/Button';
import type { NotificationDetail, Outcome } from '../../services/messageCentreService';
import { callResultLabel, channelLabel, outcomeChip, statusChip } from '../../lib/messageCentre';
import { Accordion, Box, Group, Stack, Text } from '@mantine/core';
import classes from './JobTimeline.module.css';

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
    <Group justify={who === 'us' ? 'flex-start' : 'flex-end'}>
      <div className={who === 'us' ? classes.bubbleUs : classes.bubbleThem}>
        {children}
        {at && <Text mt={2} c="dimmed" fz="xs">{at}</Text>}
      </div>
    </Group>
  );
}

export function JobTimeline({ items, formatTime, busyId, onCancel, onOutcome }: Props) {
  if (items.length === 0) {
    return <Text component="p" p="md" fz="sm" c="dimmed">Nothing has been sent to this receiver yet.</Text>;
  }
  return (
    <ol className={classes.list}>
      {items.map((n) => {
        const chip = statusChip(n.status);
        const outcome = outcomeChip(n.outcome);
        const canCancel = n.status === 'Scheduled' || n.status === 'Held';
        return (
          <li key={n.id} className={classes.card}>
            <Group gap={8} bg="var(--dd-surface)" px="sm" py={6} className={classes.cardHeader}>
              <Text component="span" fz="sm" fw={600}>{channelLabel(n.channel)}</Text>
              <Text component="span" fz="xs" c="dimmed">to {n.recipient}</Text>
              <StatusChip label={chip.label} kind={chip.kind} />
              {outcome && <StatusChip label={outcome.label} kind={outcome.kind} />}
              <Text component="span" ml="auto" fz="xs" c="dimmed">
                {n.sentAtUtc ? `Sent ${formatTime(n.sentAtUtc)}` : n.scheduledForUtc ? `For ${formatTime(n.scheduledForUtc)}` : ''}
              </Text>
            </Group>
            <Stack gap={8} px="sm" py={8}>
              {n.failureReason && <Text component="p" fz="xs" c="red" className={classes.preWrap}>{n.failureReason}</Text>}

              {n.channel !== 'Call' && n.body && (
                <Bubble who="us">
                  {n.subject && <Box mb={4} fw={600}>{n.subject}</Box>}
                  {n.body}
                </Bubble>
              )}
              {n.replies.map((r) => (
                <Bubble key={r.id} who="them" at={formatTime(r.receivedUtc)}>{r.body}</Bubble>
              ))}
              {n.channel === 'Sms' && n.status === 'Sent' && n.replies.length === 0 && (
                <Text component="p" fz="xs" c="dimmed">No reply yet.</Text>
              )}

              {n.channel === 'Call' && (
                <Stack gap={8}>
                  {n.body && <Text component="p" fz="xs" c="dimmed" className={classes.preWrap}>Notes for the call: {n.body}</Text>}
                  {n.call && (n.call.result || n.call.summary) && (
                    <Box bdrs="sm" bg="var(--dd-surface)" px={8} py={6} fz="sm">
                      <strong>{callResultLabel(n.call.result) ?? 'Call'}</strong>
                      {n.call.durationSeconds ? ` · ${Math.round(n.call.durationSeconds)}s` : ''}
                      {n.call.reason && <Box fz="xs" className={classes.preWrap}>They said: {n.call.reason}</Box>}
                      {n.call.instructions && <Box fz="xs" className={classes.preWrap}>Delivery instructions: {n.call.instructions}</Box>}
                    </Box>
                  )}
                  {n.call && n.call.transcript.length > 0 && (
                    <Accordion defaultValue="transcript" variant="unstyled" chevronPosition="left">
                      <Accordion.Item value="transcript">
                        <Accordion.Control p={0}>Transcript</Accordion.Control>
                        <Accordion.Panel>
                          <Stack gap={6} mt={6}>
                            {n.call.transcript.map((t, i) => (
                              <Bubble key={i} who={t.speaker === 'Agent' ? 'us' : 'them'}>{t.text}</Bubble>
                            ))}
                          </Stack>
                        </Accordion.Panel>
                      </Accordion.Item>
                    </Accordion>
                  )}
                  {n.status === 'Answered' && n.call && n.call.transcript.length === 0 && (
                    <Text component="p" fz="xs" c="dimmed">The transcript isn't available yet.</Text>
                  )}
                </Stack>
              )}

              <Group gap={8} pt={4}>
                <label className={classes.outcomeLabel}>
                  Outcome
                  <select
                    aria-label={`Outcome for ${channelLabel(n.channel)} ${n.id}`}
                    className={classes.outcomeSelect}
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
                <Text component="span" ml="auto" c="dimmed" fz="xs">by {n.createdBy ?? 'unknown'}</Text>
              </Group>
            </Stack>
          </li>
        );
      })}
    </ol>
  );
}
