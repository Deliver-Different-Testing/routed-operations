import { useEffect, useState } from 'react';
import { ActionIcon, Checkbox, NativeSelect, Textarea, TextInput, UnstyledButton, Stack, Box, Group, SimpleGrid, Text } from '@mantine/core';
import type { BulkJob, Speed } from '../../types';
import { useAuth } from '../../context/AuthContext';
import { postcodeLabel } from '../../lib/tenantLabels';
import { jobService } from '../../services/jobService';
import classes from './JobDetail.module.css';

interface Props {
  job: BulkJob | null;
  speeds: Speed[];
  onUpdateField: (jobId: number, field: string, value: string) => Promise<void>;
  onOpenGpsFix?: (job: BulkJob, leg?: 'ToAddress' | 'FromAddress') => void;
  onPrint?: (job: BulkJob) => void;
}

/**
 * Route Builder Detail pane: dark header w/ icons (Fix GPS / Print / Send)
 * + metric strip + blue/green Pickup + Delivery cards + notes + info
 * cards. Every field remains click-to-edit. The pane is narrow and
 * resizable, so every grid is capped at 2 columns regardless of window
 * width (2026-09-22 report: 4-7 columns overflowed), and fields that
 * appeared twice (Run, Speed, delivery Email, the duplicated notes slot)
 * are shown once.
 */
export function JobDetail(props: Props) {
  const { speeds, onUpdateField, onOpenGpsFix, onPrint } = props;
  let job = props.job;
  const { isUsTenant } = useAuth();
  const zipLabel = postcodeLabel(isUsTenant, true);

  const [extras, setExtras] = useState<{
    bulkJobId: number;
    notes: string | null;
    trackingEmail: string | null;
    trackingMobile: string | null;
    proofOfDeliveryEmail: string | null;
    proofOfDeliveryMobile: string | null;
  } | null>(null);
  useEffect(() => {
    if (!job) { setExtras(null); return; }
    let cancelled = false;
    jobService.getDetail(job.bulkJobId)
      .then((res) => { if (!cancelled) setExtras(res); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [job?.bulkJobId]);
  const effectiveJob: BulkJob | null = job && extras && extras.bulkJobId === job.bulkJobId
    ? {
        ...job,
        notes: extras.notes ?? job.notes,
        trackingEmail: extras.trackingEmail ?? job.trackingEmail,
        trackingMobile: extras.trackingMobile ?? job.trackingMobile,
        proofOfDeliveryEmail: extras.proofOfDeliveryEmail ?? job.proofOfDeliveryEmail,
        proofOfDeliveryMobile: extras.proofOfDeliveryMobile ?? job.proofOfDeliveryMobile,
      }
    : job;

  const [addrMenu, setAddrMenu] = useState<
    { x: number; y: number; leg: 'FromAddress' | 'ToAddress' } | null
  >(null);
  useEffect(() => {
    if (!addrMenu) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setAddrMenu(null); };
    const onClick = () => setAddrMenu(null);
    document.addEventListener('keydown', onKey);
    document.addEventListener('click', onClick);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('click', onClick);
    };
  }, [addrMenu]);

  if (!job) {
    return (
      <Stack gap={0} h="100%" bg="var(--dd-surface-container)">
        <Box c="white" px="sm" py={8} fz="sm" fw={500} className={classes.c1}>
          Detail for Job
        </Box>
        <Box p="md" fz="sm" className={classes.c2}>Select a job to see its details.</Box>
      </Stack>
    );
  }

  job = effectiveJob!;
  const save = (field: string, value: string) => onUpdateField(job.bulkJobId, field, value);
  const openAddrMenu = (e: React.MouseEvent, leg: 'FromAddress' | 'ToAddress') => {
    if (!onOpenGpsFix) return;
    e.preventDefault();
    e.stopPropagation();
    setAddrMenu({ x: e.clientX, y: e.clientY, leg });
  };

  return (
    <Stack gap={0} h="100%" bg="var(--dd-surface-container)" className={classes.c3}>
      {/* Dark header */}
      <Group gap={8} wrap="nowrap" c="white" px="sm" py={8} className={classes.c4}>
        <Box fz="sm" fw={500} flex={1} className={classes.c5}>
          Detail for Job {job.jobNumber ?? job.bulkJobId}
        </Box>
        {onOpenGpsFix && (
          <IconButton title="Fix GPS" onClick={() => onOpenGpsFix(job)}><MapPinIcon /></IconButton>
        )}
        <IconButton title="Print" onClick={onPrint ? () => onPrint(job) : undefined}><PrinterIcon /></IconButton>
        <IconButton title="Send"><SendIcon /></IconButton>
        <IconButton title="More"><KebabIcon /></IconButton>
      </Group>

      <Box flex={1} className={classes.c6}>
        {/* Metric tiles - a mix of editable values (Pricing, Ready) and
            readonly context values (Schedule / Cubic). Run lives in the
            Courier card beside Run Order. */}
        <SimpleGrid cols={2} spacing={0} className={classes.c7}>
          <MetricCell label="Pricing">
            <EditableCell value={job.amount != null ? String(job.amount) : ''} onSave={(v) => save('Amount', v)} />
          </MetricCell>
          <MetricCell label="Ready">
            <EditableCell
              value={job.bookTime ? formatTime(job.bookTime) : ''}
              onSave={(v) => save('BookTime', v)}
              placeholder="HH:MM"
            />
          </MetricCell>
          <MetricCell label="Pickup Window">
            {formatWindow(job.scheduleWindowStart, job.scheduleWindowEnd)}
          </MetricCell>
          <MetricCell label="Speed">
            <EditableSelect
              value={String(job.speed)}
              options={speeds.map((s) => ({ value: String(s.id), label: s.label }))}
              onSave={(v) => save('Speed', v)}
            />
          </MetricCell>
          <MetricCell label="Schedule">{job.scheduleName ?? '-'}</MetricCell>
          <MetricCell label="Cubic">
            {job.jobCubicM3 ? `${Number(job.jobCubicM3).toFixed(3)} m3` : '-'}
          </MetricCell>
        </SimpleGrid>

        {/* Pickup + Delivery cards */}
        <SimpleGrid cols={2} spacing={8} p={8}>
          <Box miw={0} onContextMenu={(e) => openAddrMenu(e, 'FromAddress')}>
            <AddressCard side="pickup" title="Pickup">
              <AddressBlock
                address={<EditableCell value={job.fromAddress ?? ''} onSave={(v) => save('FromAddress', v)} multiline />}
                addressSub={<EditableCell value={job.fromSuburb ?? ''} onSave={(v) => save('FromSuburb', v)} />}
              />
              <AddressRow label="Company"><EditableCell value={job.fromCompany ?? ''} onSave={(v) => save('FromCompany', v)} /></AddressRow>
              <AddressRow label="Contact" icon={<PersonIcon />}>
                <EditableCell value={job.contact ?? ''} onSave={(v) => save('Contact', v)} />
              </AddressRow>
              <AddressRow label={zipLabel}>
                <EditableCell value={job.fromPostCode?.toString() ?? ''} onSave={(v) => save('FromPostCode', v)} />
              </AddressRow>
              <AddressRow label="GPS">
                <span className={job.pickUpLatitude ? '' : classes.c8}>
                  {job.pickUpLatitude ? `${job.pickUpLatitude}, ${job.pickUpLongitude}` : 'missing'}
                </span>
              </AddressRow>
            </AddressCard>
          </Box>

          <Box miw={0} onContextMenu={(e) => openAddrMenu(e, 'ToAddress')}>
            <AddressCard side="delivery" title="Delivery">
              <AddressBlock
                address={<EditableCell value={job.toAddress ?? ''} onSave={(v) => save('ToAddress', v)} multiline />}
                addressSub={<EditableCell value={job.toSuburb ?? ''} onSave={(v) => save('ToSuburb', v)} />}
              />
              <AddressRow label="Company"><EditableCell value={job.toCompany ?? ''} onSave={(v) => save('ToCompany', v)} /></AddressRow>
              <AddressRow label="Recipient" icon={<PersonIcon />}>
                <EditableCell value={job.deliverToContact ?? ''} onSave={(v) => save('DeliverToContact', v)} />
              </AddressRow>
              <AddressRow label="Phone" icon={<PhoneIcon />}>
                <EditableCell value={job.deliverToPhone ?? ''} onSave={(v) => save('DeliverToPhone', v)} />
              </AddressRow>
              <AddressRow label={zipLabel}>
                <EditableCell value={job.toPostCode?.toString() ?? ''} onSave={(v) => save('ToPostCode', v)} />
              </AddressRow>
              <AddressRow label="GPS">
                <span className={job.deliveryLatitude ? '' : classes.c8}>
                  {job.deliveryLatitude ? `${job.deliveryLatitude}, ${job.deliveryLongitude}` : 'missing'}
                </span>
              </AddressRow>
            </AddressCard>
          </Box>
        </SimpleGrid>

        {/* Route Builder has one notes stream, so one full-width card
            (it used to be shown twice as Pickup + Delivery Notes). */}
        <Box px={8} pb={8}>
          <NotesCard title="Notes">
            <EditableCell value={job.notes ?? ''} onSave={(v) => save('Notes', v)} multiline />
          </NotesCard>
        </Box>

        {/* Info strip: Package / Job / Tracking + POD / Courier */}
        <SimpleGrid cols={2} spacing={8} px={8} pb={8}>
          <InfoCard title="Package">
            <InfoRow label="Size"><EditableCell value={String(job.size ?? '')} onSave={(v) => save('Size', v)} /></InfoRow>
            <InfoRow label="Items"><EditableCell value={String(job.qty ?? '')} onSave={(v) => save('Qty', v)} /></InfoRow>
            <InfoRow label="Weight"><EditableCell value={String(job.weight ?? '')} onSave={(v) => save('Weight', v)} /></InfoRow>
            <InfoRow label="Sig not req">
              <BooleanCheckbox
                value={job.okToLeave ?? false}
                onSave={(v) => save('OkToLeave', v ? 'true' : 'false')}
              />
            </InfoRow>
          </InfoCard>
          <InfoCard title="Job">
            <InfoRow label="Job #"><EditableCell value={job.jobNumber ?? ''} onSave={(v) => save('JobNumber', v)} /></InfoRow>
            <InfoRow label="Date">
              <EditableCell
                value={job.bookDate ? new Date(job.bookDate).toLocaleDateString('en-GB') : ''}
                onSave={(v) => save('BookDate', v)}
                placeholder="dd/mm/yyyy"
              />
            </InfoRow>
            <InfoRow label="Client">{job.clientCode ?? '-'}</InfoRow>
            <InfoRow label="Ref A"><EditableCell value={job.clientRefa ?? ''} onSave={(v) => save('ClientRefa', v)} /></InfoRow>
            <InfoRow label="Ref B"><EditableCell value={job.clientRefb ?? ''} onSave={(v) => save('ClientRefb', v)} /></InfoRow>
            <InfoRow label="Our Ref"><EditableCell value={job.ourRef ?? ''} onSave={(v) => save('OurRef', v)} /></InfoRow>
            <InfoRow label="Barcode"><EditableCell value={job.barcode ?? ''} onSave={(v) => save('Barcode', v)} /></InfoRow>
          </InfoCard>
          <InfoCard title="Tracking / POD">
            <InfoRow label="Track Email"><EditableCell value={job.trackingEmail ?? ''} onSave={(v) => save('TrackingEmail', v)} /></InfoRow>
            <InfoRow label="Track Mobile"><EditableCell value={job.trackingMobile ?? ''} onSave={(v) => save('TrackingMobile', v)} /></InfoRow>
            <InfoRow label="POD Email"><EditableCell value={job.proofOfDeliveryEmail ?? ''} onSave={(v) => save('ProofOfDeliveryEmail', v)} /></InfoRow>
            <InfoRow label="POD Mobile"><EditableCell value={job.proofOfDeliveryMobile ?? ''} onSave={(v) => save('ProofOfDeliveryMobile', v)} /></InfoRow>
          </InfoCard>
          <InfoCard title="Courier">
            <InfoRow label="Name">{job.courierName ?? '-'}</InfoRow>
            <InfoRow label="Run">{job.runName ?? '-'}</InfoRow>
            <InfoRow label="Run Order">{job.runOrder != null ? String(job.runOrder) : '-'}</InfoRow>
          </InfoCard>
        </SimpleGrid>
      </Box>

      {addrMenu && onOpenGpsFix && (
        <ul
          className={classes.c9}
          style={{ top: addrMenu.y, left: addrMenu.x }}
          onClick={(e) => e.stopPropagation()}
          onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); }}
        >
          <li className={classes.c10}>
            {addrMenu.leg === 'FromAddress' ? 'Pickup address' : 'Delivery address'}
          </li>
          <li>
            <UnstyledButton
              type="button"
              onClick={() => { onOpenGpsFix(job, addrMenu.leg); setAddrMenu(null); }}
              w="100%" ta="left" px="sm" py={6} className={classes.c11}
            >
              Update GPS...
            </UnstyledButton>
          </li>
        </ul>
      )}
    </Stack>
  );
}

// ---------- Icons (kept in-file so JobDetail is self-contained) --

function IconButton({ title, onClick, children }: { title: string; onClick?: () => void; children: React.ReactNode }) {
  return (
    <ActionIcon
      variant="subtle"
      color="gray"
      size="md"
      title={title}
      aria-label={title}
      onClick={onClick}
      c="white" className={classes.c12}
    >
      {children}
    </ActionIcon>
  );
}
function MapPinIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z" />
      <circle cx="12" cy="10" r="3" />
    </svg>
  );
}
function PrinterIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <polyline points="6 9 6 2 18 2 18 9" />
      <path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2" />
      <rect x="6" y="14" width="12" height="8" />
    </svg>
  );
}
function SendIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <polyline points="15 17 20 12 15 7" />
      <path d="M4 18v-2a4 4 0 0 1 4-4h12" />
    </svg>
  );
}
function KebabIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor">
      <circle cx="12" cy="5" r="2" /><circle cx="12" cy="12" r="2" /><circle cx="12" cy="19" r="2" />
    </svg>
  );
}
function PersonIcon() {
  return (
    <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor">
      <circle cx="12" cy="7" r="4" /><path d="M4 22c0-4.4 3.6-8 8-8s8 3.6 8 8" />
    </svg>
  );
}
function PhoneIcon() {
  return (
    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.13.9.37 1.78.72 2.6a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.48-1.48a2 2 0 0 1 2.11-.45c.82.35 1.7.59 2.6.72A2 2 0 0 1 22 16.92z" />
    </svg>
  );
}
function ArrowUpIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
      <line x1="12" y1="19" x2="12" y2="5" /><polyline points="5 12 12 5 19 12" />
    </svg>
  );
}
function ArrowDownIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
      <line x1="12" y1="5" x2="12" y2="19" /><polyline points="19 12 12 19 5 12" />
    </svg>
  );
}

// ---------- Layout primitives -----------------------------------

function MetricCell({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <Box miw={0} px="sm" py={8} ta="center" className={`${classes.c13} [&:nth-last-child(-n+2)]:border-b-0`}>
      <Box tt="uppercase" className={classes.c14}>{label}</Box>
      <Box fz="sm" mt={4} className={classes.c15}>{children}</Box>
    </Box>
  );
}

function AddressCard({ side, title, children }: { side: 'pickup' | 'delivery'; title: string; children: React.ReactNode }) {
  const headerBg = side === 'pickup' ? 'bg-blue-500' : 'bg-green-500';
  const Arrow = side === 'pickup' ? ArrowUpIcon : ArrowDownIcon;
  return (
    <Box miw={0} bd="1px solid var(--dd-outline-variant)" bdrs="sm" bg="var(--dd-surface-container)" className={classes.c16}>
      <div className={`${headerBg} ${classes.c17}`}>
        <Arrow /> {title}
      </div>
      {children}
    </Box>
  );
}
function AddressBlock({ address, addressSub }: { address: React.ReactNode; addressSub: React.ReactNode }) {
  return (
    <Box px="sm" py={8} className={classes.c7}>
      <Box fz="sm" className={classes.c18}>{address}</Box>
      <Box fz="xs" mt={2} className={classes.c19}>{addressSub}</Box>
    </Box>
  );
}
function AddressRow({ label, children, icon }: { label: string; children: React.ReactNode; icon?: React.ReactNode }) {
  return (
    <Box px="sm" py={8} className={classes.c20}>
      <Group gap={4} wrap="nowrap" tt="uppercase" className={classes.c14}>
        {icon}
        {label}
      </Group>
      <Box fz="sm" mt={2} className={classes.c18}>{children}</Box>
    </Box>
  );
}
function NotesCard({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <Box bd="1px solid var(--dd-outline-variant)" bdrs="sm" bg="var(--dd-surface-container)" className={classes.c21}>
      <Box px="sm" py={6} tt="uppercase" fw={500} className={classes.c22}>
        {title}
      </Box>
      <Box px="sm" py={8} fz="sm" className={classes.c18}>
        {children}
      </Box>
    </Box>
  );
}
function InfoCard({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <Box miw={0} bd="1px solid var(--dd-outline-variant)" bdrs="sm" bg="var(--dd-surface-container)" className={classes.c21}>
      <Box px="sm" py={6} fw={600} tt="uppercase" className={classes.c23}>
        {title}
      </Box>
      <Box className={classes.c24}>{children}</Box>
    </Box>
  );
}
function InfoRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <Group gap={8} justify="space-between" wrap="nowrap" px="sm" py={6} fz="sm">
      <Text component="span" tt="uppercase" className={classes.c25}>{label}</Text>
      <Text component="span" miw={0} ta="right" className={classes.c18}>{children}</Text>
    </Group>
  );
}

// ---------- Editors (unchanged behaviour) ----------------------

function formatWindow(start: string | null, end: string | null): string {
  if (!start || !end) return '-';
  const fmt = (iso: string) => {
    const d = new Date(iso);
    return String(d.getUTCHours()).padStart(2, '0') + ':' + String(d.getUTCMinutes()).padStart(2, '0');
  };
  return `${fmt(start)} - ${fmt(end)}`;
}
function formatTime(iso: string): string {
  try {
    const d = new Date(iso);
    return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
  } catch { return ''; }
}
function EditableCell({
  value, onSave, placeholder, multiline,
}: {
  value: string; onSave: (v: string) => Promise<void>; placeholder?: string; multiline?: boolean;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value);
  const commit = async () => {
    if (draft !== value) { try { await onSave(draft); } catch {} }
    setEditing(false);
  };
  if (!editing) {
    return (
      <Text
        onClick={() => { setDraft(value); setEditing(true); }}
        component="span" display="inline-block" maw="100%" className={classes.c26}
        title={value ? `${value} (click to edit)` : 'Click to edit'}
      >
        {value || <em className={classes.c2}>-</em>}
      </Text>
    );
  }
  if (multiline) {
    return (
      <Textarea autoFocus value={draft} placeholder={placeholder} size="xs"
        onChange={(e) => setDraft(e.currentTarget.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Escape') setEditing(false);
          if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) commit();
        }}
        rows={2}
        w="100%"
      />
    );
  }
  return (
    <TextInput autoFocus value={draft} placeholder={placeholder} size="xs"
      styles={{ input: { height: 22, minHeight: 22, paddingInline: 4 } }}
      onChange={(e) => setDraft(e.currentTarget.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') commit();
        if (e.key === 'Escape') setEditing(false);
      }}
      w="100%"
    />
  );
}
function BooleanCheckbox({ value, onSave }: { value: boolean; onSave: (v: boolean) => Promise<void> }) {
  const [saving, setSaving] = useState(false);
  return (
    <Checkbox size="xs" checked={value} disabled={saving}
      label={value ? 'Yes' : 'No'}
      onChange={async (e) => {
        const next = e.currentTarget.checked;
        setSaving(true);
        try { await onSave(next); } catch {} finally { setSaving(false); }
      }}
    />
  );
}
function EditableSelect({
  value, options, onSave,
}: {
  value: string; options: { value: string; label: string }[]; onSave: (v: string) => Promise<void>;
}) {
  return (
    <NativeSelect value={value} size="xs"
      onChange={async (e) => {
        const next = e.currentTarget.value;
        if (next !== value) { try { await onSave(next); } catch {} }
      }}
      data={options}
    />
  );
}
