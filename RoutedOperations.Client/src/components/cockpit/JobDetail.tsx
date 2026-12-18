import { CornerUpRight, MapPin, MousePointerClick, Phone, Printer, User } from 'lucide-react';
import { Icon } from '../common/icon/Icon';
import { useEffect, useState } from 'react';
import { Checkbox, NativeSelect, Textarea, TextInput, UnstyledButton, Box, Group, SimpleGrid, Text } from '@mantine/core';
import type { BulkJob, Speed } from '../../types';
import { useAuth } from '../../context/AuthContext';
import { postcodeLabel } from '../../lib/tenantLabels';
import { jobService, type JobDetailExtras } from '../../services/jobService';
import classes from './JobDetail.module.css';
import { NoData } from '../../components/common/no-data';
import { jobDockStatus, jobDockStateDetail } from '../../lib/jobDockState';
import { JobDockDot } from '../common/jobs-table/JobDockDot';
import { etaSummaryText } from '../../lib/estWindow';
import {
  DetailAddressBlock, DetailAddressCard, DetailAddressRow, DetailBody, DetailHeader, DetailHeaderIcon,
  DetailInfoCard, DetailMetricCell, DetailMetricGrid, DetailPane, EditableNotesCard,
} from '../common/job-detail/DetailParts';
import { EditableInfoRow, InfoNodeRow, InfoRow } from '../route-viewer/EditableInfoRow';

interface Props {
  job: BulkJob | null;
  speeds: Speed[];
  onUpdateField: (jobId: number, field: string, value: string) => Promise<void>;
  onOpenGpsFix?: (job: BulkJob, leg?: 'ToAddress' | 'FromAddress') => void;
  onPrint?: (job: BulkJob) => void;
  /** Send this job to Live (the Send Selected courier picker for one job).
   *  The header Send icon is hidden when omitted. */
  onSend?: (job: BulkJob) => void;
  /** Part 5: the planned date (cockpit date filter). With the two handlers
   *  below it shows the Dock and Confirmed rows. */
  viewDate?: string;
  onSetDocked?: (job: BulkJob, docked: boolean) => void;
  onSetConfirmed?: (job: BulkJob, date: string | null) => void;
}

/**
 * Route Builder Detail pane. Part 6 R2: same look as Route Viewer's
 * RvJobDetail (shared common/job-detail parts + EditableInfoRow): dark
 * header with the action icons (Fix GPS / Print / Send), metric tiles,
 * blue/green Pickup + Delivery cards, notes, info cards. Every tblBulkJob
 * field stays click-to-edit. The pane is narrow and resizable, so every
 * grid is capped at 2 columns regardless of window width (2026-09-22
 * report: 4-7 columns overflowed), and fields that appeared twice (Run,
 * Speed, delivery Email, the duplicated notes slot) are shown once.
 */
export function JobDetail(props: Props) {
  const { speeds, onUpdateField, onOpenGpsFix, onPrint, onSend, viewDate, onSetDocked, onSetConfirmed } = props;
  let job = props.job;
  const { isUsTenant } = useAuth();
  const zipLabel = postcodeLabel(isUsTenant, true);

  const [extras, setExtras] = useState<JobDetailExtras | null>(null);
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
      <DetailPane>
        <DetailHeader title="Detail for Job" />
        <NoData compact icon={<Icon lucide={MousePointerClick} />} title="No job selected" message="Select a job to see its details." />
      </DetailPane>
    );
  }

  job = effectiveJob!;
  const save = (field: string, value: string) => onUpdateField(job.bulkJobId, field, value);
  // EditableInfoRow does not await or catch; the cockpit handler toasts its
  // own errors, so swallow here to avoid an unhandled rejection.
  const saveRow = (field: string) => (value: string) => { save(field, value).catch(() => {}); };
  const openAddrMenu = (e: React.MouseEvent, leg: 'FromAddress' | 'ToAddress') => {
    if (!onOpenGpsFix) return;
    e.preventDefault();
    e.stopPropagation();
    setAddrMenu({ x: e.clientX, y: e.clientY, leg });
  };

  return (
    <DetailPane>
      <DetailHeader title={<>Detail for Job {job.jobNumber ?? job.bulkJobId}</>}>
        {onOpenGpsFix && (
          <DetailHeaderIcon title="Fix GPS" onClick={() => onOpenGpsFix(job)}>
            <Icon lucide={MapPin} size={16} />
          </DetailHeaderIcon>
        )}
        <DetailHeaderIcon title="Print" onClick={onPrint ? () => onPrint(job) : undefined}>
          <Icon lucide={Printer} size={16} />
        </DetailHeaderIcon>
        {onSend && (
          <DetailHeaderIcon title="Send" onClick={() => onSend(job)}>
            <Icon lucide={CornerUpRight} size={16} />
          </DetailHeaderIcon>
        )}
      </DetailHeader>

      <DetailBody>
        {/* Metric tiles - a mix of editable values (Pricing, Ready) and
            readonly context values (Schedule / Cubic). Run lives in the
            Courier card beside Run Order. */}
        <DetailMetricGrid twoColumn>
          <DetailMetricCell label="Pricing">
            <EditableCell value={job.amount != null ? String(job.amount) : ''} onSave={(v) => save('Amount', v)} />
          </DetailMetricCell>
          <DetailMetricCell label="Ready">
            <EditableCell
              value={job.bookTime ? formatTime(job.bookTime) : ''}
              onSave={(v) => save('BookTime', v)}
              placeholder="HH:MM"
            />
          </DetailMetricCell>
          <DetailMetricCell label="Pickup Window">
            {formatWindow(job.scheduleWindowStart, job.scheduleWindowEnd)}
          </DetailMetricCell>
          <DetailMetricCell label="Speed">
            <EditableSelect
              value={String(job.speed)}
              options={speeds.map((s) => ({ value: String(s.id), label: s.label }))}
              onSave={(v) => save('Speed', v)}
            />
          </DetailMetricCell>
          <DetailMetricCell label="Schedule">{job.scheduleName ?? '-'}</DetailMetricCell>
          <DetailMetricCell label="Cubic">
            {job.jobCubicM3 ? `${Number(job.jobCubicM3).toFixed(3)} m3` : '-'}
          </DetailMetricCell>
          {/* Part 3: saved run estimate + the stop minutes behind it. */}
          <DetailMetricCell label="Est. delivery window">
            <Box component="span" data-testid="job-detail-est-window">
              {etaSummaryText(job, isUsTenant) || '-'}
            </Box>
          </DetailMetricCell>
          <DetailMetricCell label="Stop time">
            <Box component="span" data-testid="job-detail-stop-minutes">
              {stopMinutesText(extras && extras.bulkJobId === job.bulkJobId ? extras : null)}
            </Box>
          </DetailMetricCell>
        </DetailMetricGrid>

        {/* Pickup + Delivery cards. Right-click either for Update GPS. */}
        <SimpleGrid cols={2} spacing={8} p={8}>
          <Box miw={0} onContextMenu={(e) => openAddrMenu(e, 'FromAddress')}>
            <DetailAddressCard side="pickup" title="Pickup" missingCoord={!job.pickUpLatitude || !job.pickUpLongitude}>
              <DetailAddressBlock
                address={<EditableCell value={job.fromAddress ?? ''} onSave={(v) => save('FromAddress', v)} multiline />}
                addressSub={<EditableCell value={job.fromSuburb ?? ''} onSave={(v) => save('FromSuburb', v)} />}
              />
              <DetailAddressRow label="Company"><EditableCell value={job.fromCompany ?? ''} onSave={(v) => save('FromCompany', v)} /></DetailAddressRow>
              <DetailAddressRow label="Contact" icon={<Icon lucide={User} size={12} />}>
                <EditableCell value={job.contact ?? ''} onSave={(v) => save('Contact', v)} />
              </DetailAddressRow>
              <DetailAddressRow label={zipLabel}>
                <EditableCell value={job.fromPostCode?.toString() ?? ''} onSave={(v) => save('FromPostCode', v)} />
              </DetailAddressRow>
              <DetailAddressRow label="GPS">
                <span className={job.pickUpLatitude ? '' : classes.c8}>
                  {job.pickUpLatitude ? `${job.pickUpLatitude}, ${job.pickUpLongitude}` : 'missing'}
                </span>
              </DetailAddressRow>
            </DetailAddressCard>
          </Box>

          <Box miw={0} onContextMenu={(e) => openAddrMenu(e, 'ToAddress')}>
            <DetailAddressCard side="delivery" title="Delivery" missingCoord={!job.deliveryLatitude || !job.deliveryLongitude}>
              <DetailAddressBlock
                address={<EditableCell value={job.toAddress ?? ''} onSave={(v) => save('ToAddress', v)} multiline />}
                addressSub={<EditableCell value={job.toSuburb ?? ''} onSave={(v) => save('ToSuburb', v)} />}
              />
              <DetailAddressRow label="Company"><EditableCell value={job.toCompany ?? ''} onSave={(v) => save('ToCompany', v)} /></DetailAddressRow>
              <DetailAddressRow label="Recipient" icon={<Icon lucide={User} size={12} />}>
                <EditableCell value={job.deliverToContact ?? ''} onSave={(v) => save('DeliverToContact', v)} />
              </DetailAddressRow>
              <DetailAddressRow label="Phone" icon={<Icon lucide={Phone} size={14} />}>
                <EditableCell value={job.deliverToPhone ?? ''} onSave={(v) => save('DeliverToPhone', v)} />
              </DetailAddressRow>
              <DetailAddressRow label={zipLabel}>
                <EditableCell value={job.toPostCode?.toString() ?? ''} onSave={(v) => save('ToPostCode', v)} />
              </DetailAddressRow>
              <DetailAddressRow label="GPS">
                <span className={job.deliveryLatitude ? '' : classes.c8}>
                  {job.deliveryLatitude ? `${job.deliveryLatitude}, ${job.deliveryLongitude}` : 'missing'}
                </span>
              </DetailAddressRow>
            </DetailAddressCard>
          </Box>
        </SimpleGrid>

        {/* Route Builder has one notes stream, so one full-width card
            (it used to be shown twice as Pickup + Delivery Notes). */}
        <Box px={8} pb={8}>
          <EditableNotesCard title="Notes" text={job.notes} onSave={saveRow('Notes')} />
        </Box>

        {/* Info strip: Package / Job / Tracking + POD / Courier */}
        <SimpleGrid cols={2} spacing={8} px={8} pb={8}>
          <DetailInfoCard title="Package">
            <EditableInfoRow label="Size" value={job.size != null ? String(job.size) : null} onSave={saveRow('Size')} />
            <EditableInfoRow label="Items" value={job.qty != null ? String(job.qty) : null} onSave={saveRow('Qty')} />
            <EditableInfoRow label="Weight" value={job.weight != null ? String(job.weight) : null} onSave={saveRow('Weight')} />
            <InfoNodeRow label="Sig not req">
              <BooleanCheckbox
                value={job.okToLeave ?? false}
                onSave={(v) => save('OkToLeave', v ? 'true' : 'false')}
              />
            </InfoNodeRow>
            {viewDate && onSetDocked && onSetConfirmed && (
              <DockRows job={job} viewDate={viewDate} onSetDocked={onSetDocked} onSetConfirmed={onSetConfirmed} />
            )}
          </DetailInfoCard>
          <DetailInfoCard title="Job">
            <EditableInfoRow label="Job #" value={job.jobNumber} onSave={saveRow('JobNumber')} />
            <EditableInfoRow
              label="Date"
              value={job.bookDate ? new Date(job.bookDate).toLocaleDateString('en-GB') : null}
              onSave={saveRow('BookDate')}
            />
            <InfoRow label="Client" value={job.clientCode} />
            <EditableInfoRow label="Ref A" value={job.clientRefa} onSave={saveRow('ClientRefa')} />
            <EditableInfoRow label="Ref B" value={job.clientRefb} onSave={saveRow('ClientRefb')} />
            <EditableInfoRow label="Our Ref" value={job.ourRef} onSave={saveRow('OurRef')} />
            <EditableInfoRow label="Barcode" value={job.barcode} onSave={saveRow('Barcode')} />
          </DetailInfoCard>
          <DetailInfoCard title="Tracking / POD">
            <EditableInfoRow label="Track Email" value={job.trackingEmail} onSave={saveRow('TrackingEmail')} />
            <EditableInfoRow label="Track Mobile" value={job.trackingMobile} onSave={saveRow('TrackingMobile')} />
            <EditableInfoRow label="POD Email" value={job.proofOfDeliveryEmail} onSave={saveRow('ProofOfDeliveryEmail')} />
            <EditableInfoRow label="POD Mobile" value={job.proofOfDeliveryMobile} onSave={saveRow('ProofOfDeliveryMobile')} />
          </DetailInfoCard>
          <DetailInfoCard title="Courier">
            <InfoRow label="Name" value={job.courierName} />
            <InfoRow label="Run" value={job.runName} />
            <InfoRow label="Run Order" value={job.runOrder != null ? String(job.runOrder) : null} />
          </DetailInfoCard>
        </SimpleGrid>
      </DetailBody>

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
    </DetailPane>
  );
}

/**
 * Part 5 R4: "x of y pieces on dock" (or the manual mark) and the
 * confirmed-with-customer date. The pieces count comes from the in-depot
 * scans of the job's items (RO_stpBulkJobDockState).
 */
function DockRows({
  job, viewDate, onSetDocked, onSetConfirmed,
}: {
  job: BulkJob;
  viewDate: string;
  onSetDocked: (job: BulkJob, docked: boolean) => void;
  onSetConfirmed: (job: BulkJob, date: string | null) => void;
}) {
  const status = jobDockStatus(job, viewDate);
  const total = job.piecesTotal ?? 0;
  const docked = job.piecesDocked ?? 0;
  const piecesText = total > 0 ? `${docked} of ${total} pieces on dock` : 'No pieces scanned';
  const confirmed = job.customerConfirmedDate ? job.customerConfirmedDate.slice(0, 10) : null;
  const day = viewDate.slice(0, 10);
  return (
    <>
      <InfoNodeRow label="Dock">
        <Group component="span" gap={6} wrap="nowrap" justify="flex-end">
          <JobDockDot status={status} title={jobDockStateDetail(job, status)} />
          <span>{job.dockedManualAt ? 'Marked on dock' : piecesText}</span>
          <UnstyledButton fz="xs" td="underline" onClick={() => onSetDocked(job, !job.dockedManualAt)}>
            {job.dockedManualAt ? 'Unmark' : 'Mark'}
          </UnstyledButton>
        </Group>
      </InfoNodeRow>
      <InfoNodeRow label="Confirmed">
        <Group component="span" gap={6} wrap="nowrap" justify="flex-end">
          <span>{confirmed ?? 'No'}</span>
          {confirmed !== day && (
            <UnstyledButton fz="xs" td="underline" onClick={() => onSetConfirmed(job, day)}>
              {`Confirm for ${day}`}
            </UnstyledButton>
          )}
          {confirmed && (
            <UnstyledButton fz="xs" td="underline" onClick={() => onSetConfirmed(job, null)}>
              Clear
            </UnstyledButton>
          )}
        </Group>
      </InfoNodeRow>
    </>
  );
}

// ---------- Editors (unchanged behaviour) ----------------------

// Part 3: "5 min (tenant default)" or "12 min (rate)". Pickup and delivery
// share one WaitTimeIncluded column today, so one number usually shows. From
// the per-job detail call (M19); "-" until it arrives.
function stopMinutesText(extras: JobDetailExtras | null): string {
  const p = extras?.pickupStopMinutes;
  const d = extras?.deliveryStopMinutes;
  if (p == null && d == null) return '-';
  const mins = p != null && d != null && p !== d ? `${p} / ${d} min` : `${d ?? p} min`;
  return `${mins} (${extras?.stopMinutesSource === 'rate' ? 'rate' : 'tenant default'})`;
}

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
