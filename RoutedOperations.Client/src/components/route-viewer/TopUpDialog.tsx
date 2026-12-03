import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { NativeSelect, TextInput, Textarea, Group, Box, SimpleGrid } from '@mantine/core';
import { Modal } from '../common/Modal';
import { Button } from '../common/Button';
import { useAuth } from '../../context/AuthContext';
import { routeViewerService } from '../../services/routeViewerService';
import { request } from '../../services/api';
import classes from './TopUpDialog.module.css';

// Route Viewer Top Up dialog (master Section 7.16 + T.6). NZ tenant only
// today per T.6 tenant-decision (US TopUp SP not yet in place). The
// dialog still renders on US tenants to surface the friction to the
// operator + product; the Book button is disabled with a note when US.

interface Props {
  jobId: number;
  jobNumber?: string;
  onClose: () => void;
  onBooked: () => void;
}

type Charge = 'UCLTO' | 'UCLOC';

export function TopUpDialog({ jobId, jobNumber, onClose, onBooked }: Props) {
  const user = useAuth();
  const [charge, setCharge] = useState<Charge>('UCLTO');
  const [amount, setAmount] = useState<number>(1);
  const [serviceId, setServiceId] = useState<number | ''>('');
  const [courierId, setCourierId] = useState<number | null>(null);
  const [courierQuery, setCourierQuery] = useState('');
  const [yourName, setYourName] = useState(user.fullName ?? '');
  const [notes, setNotes] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const servicesQ = useQuery({
    queryKey: ['rv-topup-services'],
    queryFn: () => routeViewerService.getTopUpServices(),
    staleTime: 60_000,
  });

  const courierQ = useQuery({
    queryKey: ['rv-topup-couriers', courierQuery],
    queryFn: () => routeViewerService.searchCouriers(courierQuery),
    enabled: courierQuery.length >= 2,
    staleTime: 30_000,
  });

  const submit = async () => {
    setSubmitting(true);
    setError(null);
    try {
      await request('/runviewer/booking/top-up', {
        method: 'POST',
        body: JSON.stringify({
          BulkJobId: jobId,
          Charge: charge,
          Amount: amount,
          ServiceId: serviceId,
          CourierId: courierId,
          YourName: yourName,
          Notes: notes,
        }),
      });
      onBooked();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSubmitting(false);
    }
  };

  const inRange = amount >= 1 && amount <= 200;
  const disabled = !inRange || !serviceId || !courierId || !yourName || user.isUsTenant;

  return (
    <Modal
      open
      onClose={onClose}
      title="Top up"
      size="md"
      loading={submitting}
      loadingMessage="Booking top up..."
      footer={
        <Group gap={8} align="stretch" justify="flex-end" wrap="nowrap">
          <Button variant="neutral" onClick={onClose}>Cancel</Button>
          <Button variant="primary" onClick={submit} disabled={disabled}>
            {submitting ? 'Booking...' : 'Book Top Up'}
          </Button>
        </Group>
      }
    >
      {user.isUsTenant && (
        <Box mb={8} fz="xs" bd="1px solid var(--dd-outline-variant)" bdrs="sm" px={8} py={4} className={classes.c1}>
          Top Up is NZ-only today (per T.6). US booking path pending.
        </Box>
      )}

      <SimpleGrid cols={2} spacing={8} fz="sm">
        <div>
          <Box fz="xs" className={classes.c2}>Job number</Box>
          <div>{jobNumber ?? `#${jobId}`}</div>
        </div>

        <NativeSelect
          size="sm"
          label="Charge"
          value={charge}
          onChange={(e) => setCharge(e.currentTarget.value as Charge)}
          data={[
            { value: 'UCLTO', label: 'Top Up' },
            { value: 'UCLOC', label: 'On-Cost' },
          ]}
        />

        <TextInput
          size="sm"
          type="number"
          label="Amount ($)"
          min={1}
          max={200}
          step="0.5"
          value={amount}
          onChange={(e) => setAmount(Number(e.currentTarget.value))}
          error={inRange ? undefined : 'Must be between 1 and 200'}
        />

        <NativeSelect
          size="sm"
          label="Top up service"
          value={serviceId}
          onChange={(e) => setServiceId(e.currentTarget.value ? Number(e.currentTarget.value) : '')}
          data={[
            { value: '', label: '-- pick --' },
            ...(servicesQ.data ?? []).map((s) => ({ value: String(s.id), label: s.label })),
          ]}
        />

        <Box className={classes.c3}>
          <TextInput
            size="sm"
            label="Courier"
            placeholder="Type 2+ chars..."
            value={courierQuery}
            onChange={(e) => { setCourierQuery(e.currentTarget.value); setCourierId(null); }}
          />
          {courierQ.data && courierQ.data.length > 0 && (
            <Box mah={128} bd="1px solid var(--dd-outline-variant)" bdrs="sm" mt={4} className={classes.c4}>
              {courierQ.data.map((c) => (
                <button
                  key={c.courierId}
                  type="button"
                  onClick={() => { setCourierId(c.courierId); setCourierQuery(`${c.name} (${c.code})`); }}
                  className={`${classes.c7} ${
                    courierId === c.courierId ? classes.c5 : classes.c6
                  }`}
                >
                  {c.name} ({c.code})
                </button>
              ))}
            </Box>
          )}
        </Box>

        <TextInput
          className={classes.c3}
          size="sm"
          label="Your name"
          value={yourName}
          onChange={(e) => setYourName(e.currentTarget.value)}
        />

        <Textarea
          className={classes.c3}
          size="sm"
          label="Notes"
          value={notes}
          onChange={(e) => setNotes(e.currentTarget.value)}
          rows={2}
        />
      </SimpleGrid>

      {error && <Box mt={8} fz="xs" c="red">{error}</Box>}
    </Modal>
  );
}
