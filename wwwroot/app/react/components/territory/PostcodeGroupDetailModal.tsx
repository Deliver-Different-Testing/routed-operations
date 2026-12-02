import { Fragment, useCallback, useEffect, useRef, useState } from 'react';
import { Modal } from '../common/Modal';
import { Button } from '../common/Button';
import { StatusBadge } from '../common/StatusBadge';
import { useToast } from '../../context/ToastContext';
import { useAuth } from '../../context/AuthContext';
import { useConfirm } from '../../context/ConfirmContext';
import { depotLabel, postcodeGroupLabel } from '../../lib/tenantLabels';
import { downloadCsv } from '../../lib/csvExport';
import { decodeCsvBytes, zoneGroupCsvFileName, zoneGroupCsvRows } from '../../lib/zoneGroupExport';
import { ZoneGroupMapPanel } from './ZoneGroupMapPanel';
import { ZoneGroupImportPanel } from './ZoneGroupImportPanel';
import {
  territoryService,
  postcodeGroupScope,
  type PostcodeGroupDetail,
  type NzPostcodePasteResult,
  type ZoneGroupImportPreview,
} from '../../services/territoryService';
import { messageWithRef } from '../../services/api';
import { Anchor, Checkbox, NativeSelect, Textarea, UnstyledButton } from '@mantine/core';
/** One bucket of a paste result. Renders nothing when the bucket is empty, so
 *  the breakdown only ever shows what actually happened. */
function PasteLine({ label, items, tone }: {
  label: string;
  items: string[];
  tone: 'ok' | 'muted' | 'warn';
}) {
  if (items.length === 0) return null;
  const colour = tone === 'ok' ? 'text-green-700'
    : tone === 'warn' ? 'text-amber-700'
    : 'text-[color:var(--mantine-color-dimmed)]';
  return (
    <p className={colour}>
      <span className="font-semibold">{label} ({items.length}):</span>{' '}
      <span className="font-mono">{items.join(', ')}</span>
    </p>
  );
}

/** Which side of a schedule's coverage the list is showing. */
export type ScheduleSide = 'all' | 'delivery' | 'pickup';

interface Props {
  groupId: number;
  onClose: () => void;
  /** Open the small identity editor (name / depot / client code). */
  onEdit: () => void;
  /** Open the polygon binding modal for this group. */
  onBindPolygons: () => void;
  /** Which side to show on open. Set when the operator clicked the
   *  Delivery or Pickup count on the list, so the list they land on is
   *  the one whose number they clicked (Steve, 22 Oct). */
  initialSide?: ScheduleSide;
  /** Z7: open a listed schedule in Schedules NEW. Omitted by hosts that
   *  have no schedule editor, in which case the rows stay plain text. */
  onOpenSchedule?: (scheduleId: number) => void;
}

/**
 * Postcode / zip group detail.
 *
 * Reads as "what points at this group", because nothing on the group row
 * itself gives it force: no stored procedure reads its ClientId or
 * DepotId, and the scoping those two columns imply is applied in the
 * service layer. What makes a group matter is its members, the schedules
 * that reference it, and the polygons bound to it.
 *
 * The member list is tenant-dependent (BulkZonePostcode on NZ, ZoneZip on
 * US) but the server hands back one shape, so nothing here branches.
 */
export function PostcodeGroupDetailModal({
  groupId, onClose, onEdit, onBindPolygons, initialSide = 'all', onOpenSchedule,
}: Props) {
  const toast = useToast();
  const askConfirm = useConfirm();
  const user = useAuth();
  const groupSingular = postcodeGroupLabel(user.isUsTenant, false);
  const depotSingular = depotLabel(user.isUsTenant, false);
  const memberWord = user.isUsTenant ? 'zip' : 'postcode';

  const [detail, setDetail] = useState<PostcodeGroupDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [side, setSide] = useState<ScheduleSide>(initialSide);

  // Zone drawer state. A zone's codes are collapsed by default: a regional
  // group runs to hundreds and the point of the list is still "which zones".
  const [expanded, setExpanded] = useState<Set<number>>(new Set());
  const [showSuburbs, setShowSuburbs] = useState(true);
  const [pasteZone, setPasteZone] = useState<number | null>(null);
  const [pasteText, setPasteText] = useState('');
  const [pasting, setPasting] = useState(false);
  const [pasteResult, setPasteResult] = useState<NzPostcodePasteResult | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await territoryService.postcodeGroupDetail(groupId);
      setDetail(res.response);
    } catch (e) {
      toast.show((e as Error).message, 'error');
    } finally {
      setLoading(false);
    }
  }, [groupId]);

  useEffect(() => {
    let alive = true;
    (async () => {
      setLoading(true);
      try {
        const res = await territoryService.postcodeGroupDetail(groupId);
        if (alive) setDetail(res.response);
      } catch (e) {
        if (alive) toast.show((e as Error).message, 'error');
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => { alive = false; };
  }, [groupId]);

  // Hovering a zone row brings that zone forward on the map (spec 11.8).
  const [hoverZone, setHoverZone] = useState<number | null>(null);

  const toggleZone = (zone: number) => setExpanded((prev) => {
    const next = new Set(prev);
    if (next.has(zone)) next.delete(zone); else next.add(zone);
    return next;
  });

  const openPaste = (zone: number) => {
    setPasteZone(zone);
    setPasteText('');
    setPasteResult(null);
    setExpanded((prev) => new Set(prev).add(zone));
  };

  const submitPaste = async () => {
    if (pasteZone == null || !pasteText.trim()) return;
    setPasting(true);
    try {
      const res = await territoryService.pasteNzPostcodes(groupId, pasteZone, {
        postcodes: [pasteText],
      });
      setPasteResult(res.response);
      setPasteText('');
      // Every outcome is shown in the breakdown below, so the toast only
      // carries the headline. A paste that added nothing is still a
      // successful call and must not read as a failure.
      const r = res.response;
      toast.show(
        r.added.length > 0
          ? `Added ${r.added.length} ${memberWord}${r.added.length === 1 ? '' : 's'} to zone ${pasteZone}.`
          : 'Nothing to add. See the breakdown.',
        r.added.length > 0 ? 'success' : 'info');
      await load();
    } catch (e) {
      toast.show((e as Error).message, 'error');
    } finally {
      setPasting(false);
    }
  };

  // Z4: move one NZ postcode to another zone of this group. The PUT on
  // /territory/nz/postcodes/{id} overwrites the whole row
  // (TerritoryService.UpdateNzPostcodeAsync), so the current row is read
  // fresh from the server and sent back with only Zone changed. A move
  // changes the rate on every schedule that ticks either zone, which is why
  // the paste path refuses to do it silently; here it is asked for, so it
  // is confirmed instead.
  const [movingId, setMovingId] = useState<number | null>(null);
  const movePostcode = async (memberId: number, code: string, fromZone: number, toZone: number) => {
    if (toZone === fromZone) return;
    const ok = await askConfirm({
      title: `Move ${memberWord} ${code}`,
      message: `Move ${code} from zone ${fromZone} to zone ${toZone}? Every schedule that uses this ${groupSingular.toLowerCase()} rates ${code} by its zone, so the price for ${code} changes on all of them.`,
      confirmLabel: 'Move',
    });
    if (!ok) return;
    setMovingId(memberId);
    try {
      const all = await territoryService.nzPostcodes();
      const row = all.response.find((p) => p.id === memberId);
      if (!row) throw new Error(`${code} was not found. Reload and try again.`);
      await territoryService.updateNzPostcode(memberId, {
        postCode: row.postCode,
        zone: toZone,
        depotId: row.depotId,
        postcodeGroupId: row.postcodeGroupId,
        fromSiteId: row.fromSiteId,
        name: row.name,
        fromLatLng: row.fromLatLng,
      });
      toast.show(`${code} moved to zone ${toZone}.`, 'success');
      await load();
    } catch (e) {
      toast.show((e as Error).message, 'error');
    } finally {
      setMovingId(null);
    }
  };

  const exportCsv = () => {
    if (!detail) return;
    downloadCsv(
      zoneGroupCsvRows(detail.zones),
      zoneGroupCsvFileName(detail.group.name, detail.group.id),
    );
  };

  // F4 (ZG3): re-upload the exported file. The preview writes nothing; the
  // panel applies. The map refetches only on a new key, so it is bumped on
  // apply to keep the list and the map agreeing.
  // upload counts the files picked: the preview token names the group's
  // state, not the file, so two files on an unchanged group share a token.
  const [importing, setImporting] = useState<{ csv: string; fileName: string; preview: ZoneGroupImportPreview; upload: number } | null>(null);
  const uploads = useRef(0);
  const [mapVersion, setMapVersion] = useState(0);
  const uploadCsv = async (file: File | undefined) => {
    if (!file) return;
    try {
      const csv = decodeCsvBytes(await file.arrayBuffer());
      const res = await territoryService.previewZoneGroupImport(groupId, { csv });
      uploads.current += 1;
      setImporting({ csv, fileName: file.name, preview: res.response, upload: uploads.current });
    } catch (e) {
      toast.show(messageWithRef(e), 'error');
    }
  };
  // A refused apply (stale preview) re-runs the preview on the same file, so
  // what the panel shows is the group as it is now.
  const refreshImport = async () => {
    if (!importing) return;
    const res = await territoryService.previewZoneGroupImport(groupId, { csv: importing.csv });
    setImporting({ ...importing, preview: res.response });
  };
  // Upload CSV is a real button (keyboard reachable) that opens this input.
  const uploadInputRef = useRef<HTMLInputElement>(null);
  const importApplied = async () => {
    setImporting(null);
    await load();
    setMapVersion((v) => v + 1);
  };

  const g = detail?.group ?? null;
  const scope = postcodeGroupScope(g);
  const totalSchedules = detail?.schedules.length ?? 0;
  const hasMembers = (detail?.zones ?? []).some((z) => z.members.length > 0);
  const orphaned = !loading && detail != null
    && totalSchedules === 0 && detail.polygons.length === 0;

  // The list has to agree with the number that was clicked, so the filter
  // is on the same flags the counts are derived from rather than on a
  // separate query.
  const shownSchedules = (detail?.schedules ?? []).filter((s) =>
    side === 'all' || (side === 'delivery' ? s.usedForDelivery : s.usedForPickup));

  return (
    <Modal
      open={true}
      onClose={onClose}
      title={g?.name ? `${groupSingular}: ${g.name}` : groupSingular}
      size="4xl"
      loading={loading}
      loadingMessage="Loading group..."
      footer={
        <div className="flex justify-between gap-2">
          <div className="flex gap-2">
            <Button variant="neutral" onClick={onEdit}>Edit details</Button>
            <Button variant="neutral" onClick={onBindPolygons}>Bind polygons</Button>
          </div>
          <Button variant="secondary" data-primary="true" onClick={onClose}>Close</Button>
        </div>
      }
    >
      {g && (
        <div className="space-y-5">
          {/* Identity strip. Scope first, because it is the thing an
              operator most often gets wrong about a group. */}
          <div className="flex flex-wrap items-center gap-2 text-xs">
            {scope === 'client' ? (
              <StatusBadge label={`Client: ${g.clientCode ?? `#${g.clientId}`}`} kind="info" />
            ) : (
              <StatusBadge label="Default (every client)" kind="default" />
            )}
            <span className="text-[color:var(--mantine-color-dimmed)]">
              {depotSingular}: <span className="text-[color:var(--mantine-color-text)]">{g.depotName ?? 'any'}</span>
            </span>
            <span className="text-[color:var(--mantine-color-dimmed)]">·</span>
            <span className="text-[color:var(--mantine-color-dimmed)]">Group #{g.id}</span>
          </div>

          <p className="text-[11px] text-[color:var(--mantine-color-dimmed)]">
            {scope === 'client'
              ? `Only ${g.clientCode ?? 'this client'} is offered schedules through this group. The restriction is applied by the application, not by the database.`
              : 'Every client may be offered schedules through this group.'}
            {g.depotName == null
              && ` No ${depotSingular.toLowerCase()} is set, so the group applies to every ${depotSingular.toLowerCase()}.`}
          </p>

          {orphaned && (
            <div className="rounded border border-warning/40 bg-warning-bg/30 px-3 py-2 text-xs text-[color:var(--mantine-color-text)]">
              No schedule references this group and no polygon is bound to it.
              It holds {g.postcodeCount} {memberWord}{g.postcodeCount === 1 ? '' : 's'} that
              currently {g.postcodeCount === 1 ? 'affects' : 'affect'} nothing.
            </div>
          )}

          {/* Counts. Delivery and pickup are deliberately separate: a
              pickup-only group reads as unused when they are summed.
              Each of the two is a button that filters the list below to
              that side, so the number and the list always agree. */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <Stat label={`${memberWord[0].toUpperCase()}${memberWord.slice(1)}s`} value={g.postcodeCount} />
            <Stat label="Zones" value={g.zoneCount} />
            <Stat
              label="Delivery schedules"
              value={g.deliveryScheduleCount}
              active={side === 'delivery'}
              onClick={() => setSide(side === 'delivery' ? 'all' : 'delivery')}
            />
            <Stat
              label="Pickup schedules"
              value={g.pickupScheduleCount}
              active={side === 'pickup'}
              onClick={() => setSide(side === 'pickup' ? 'all' : 'pickup')}
            />
          </div>

          {/* Zones. A zone row opens to show its codes (spec 3.2) and, on NZ,
              to paste more into it (spec 11.8). */}
          <section>
            <div className="flex items-center justify-between gap-2 mb-1">
              <h4 className="text-sm font-semibold text-[color:var(--mantine-color-text)]">
                Zones <span className="font-normal text-[color:var(--mantine-color-dimmed)]">- {detail.zones.length}</span>
              </h4>
              {/* n-d: Upload CSV also shows on an empty group, the one an
                  operator fills from a sheet. Export and the suburb toggle
                  need members to show. */}
              <div className="flex items-center gap-3">
                {hasMembers && (
                <Anchor
                  component="button"
                  size="xs"
                  type="button"
                  data-testid="pg-export-csv"
                  onClick={exportCsv}
                >
                  Export CSV
                </Anchor>
                )}
                <Anchor
                  component="button"
                  size="xs"
                  type="button"
                  title="Upload an edited export of this group. You see what changes before anything is saved."
                  onClick={() => uploadInputRef.current?.click()}
                >
                  Upload CSV
                </Anchor>
                <input
                  ref={uploadInputRef}
                  type="file"
                  accept=".csv,text/csv"
                  data-testid="pg-upload-csv"
                  className="hidden"
                  onChange={(e) => { void uploadCsv(e.target.files?.[0]); e.target.value = ''; }}
                />
                {hasMembers && (
                <label className="flex items-center gap-1.5 text-xs text-[color:var(--mantine-color-dimmed)] cursor-pointer">
                  <Checkbox data-testid="pg-show-suburbs" checked={showSuburbs} onChange={(e) => setShowSuburbs(e.target.checked)} size="xs" />
                  Show suburb names
                </label>
                )}
              </div>
            </div>
            {importing && (
              // r3-3: a new key per uploaded file, so it starts with "Also
              // remove" unticked rather than carrying the last file's tick.
              <ZoneGroupImportPanel
                key={importing.upload}
                groupId={groupId}
                memberWord={memberWord}
                csv={importing.csv}
                fileName={importing.fileName}
                preview={importing.preview}
                onApplied={() => { void importApplied(); }}
                onCancel={() => setImporting(null)}
                onRefresh={refreshImport}
              />
            )}
            {detail.zones.length === 0 ? (
              <p className="text-xs text-[color:var(--mantine-color-dimmed)] italic">
                No {memberWord}s in this group yet. Add them on the Zones tab.
              </p>
            ) : (
              <div className="max-h-72 overflow-y-auto border border-[color:var(--dd-outline-variant)] rounded">
                <table className="w-full text-xs">
                  <thead className="bg-[color:var(--dd-surface)] sticky top-0">
                    <tr className="text-left text-[color:var(--mantine-color-dimmed)]">
                      <th className="px-3 py-1.5 font-semibold">Zone</th>
                      <th className="px-3 py-1.5 font-semibold">Label</th>
                      <th className="px-3 py-1.5 font-semibold text-right">{memberWord}s</th>
                      <th className="px-3 py-1.5" />
                    </tr>
                  </thead>
                  <tbody>
                    {detail.zones.map((z) => {
                      const open = expanded.has(z.zone);
                      return (
                        <Fragment key={z.zone}>
                          <tr
                            className="border-t border-[color:var(--dd-outline-variant)]"
                            onMouseEnter={() => setHoverZone(z.zone)}
                            onMouseLeave={() => setHoverZone((cur) => cur === z.zone ? null : cur)}
                          >
                            <td className="px-3 py-1.5 font-medium text-[color:var(--mantine-color-text)]">
                              <UnstyledButton
                                type="button"
                                data-testid={`pg-zone-toggle-${z.zone}`}
                                className="flex items-center gap-1 hover:underline"
                                onClick={() => toggleZone(z.zone)}
                                aria-expanded={open}
                              >
                                <span aria-hidden className="text-[color:var(--mantine-color-dimmed)]">{open ? '-' : '+'}</span>
                                {z.zone}
                              </UnstyledButton>
                            </td>
                            <td className="px-3 py-1.5 text-[color:var(--mantine-color-text)]">
                              {z.label ?? <span className="italic text-[color:var(--mantine-color-dimmed)]">unnamed</span>}
                            </td>
                            <td className="px-3 py-1.5 text-right text-[color:var(--mantine-color-text)]">{z.memberCount}</td>
                            <td className="px-3 py-1.5 text-right">
                              {!user.isUsTenant && (
                                <Anchor
                                  component="button"
                                  size="xs"
                                  type="button"
                                  data-testid={`pg-paste-open-${z.zone}`}
                                  onClick={() => openPaste(z.zone)}
                                >
                                  + {memberWord}s
                                </Anchor>
                              )}
                            </td>
                          </tr>

                          {open && (
                            <tr className="border-t border-[color:var(--dd-outline-variant)] bg-[color:color-mix(in_srgb,var(--dd-surface)_40%,transparent)]">
                              <td colSpan={4} className="px-3 py-2">
                                {z.members.length === 0 ? (
                                  <p className="text-xs text-[color:var(--mantine-color-dimmed)] italic">
                                    No {memberWord}s in this zone.
                                  </p>
                                ) : (
                                  <div
                                    className="flex flex-wrap gap-1"
                                    data-testid={`pg-zone-members-${z.zone}`}
                                  >
                                    {z.members.map((m) => (
                                      <span
                                        key={m.id}
                                        className="inline-flex items-baseline gap-1 rounded border border-[color:var(--dd-outline-variant)] bg-[color:var(--dd-surface)] px-1.5 py-0.5"
                                      >
                                        <span className="font-mono text-[color:var(--mantine-color-text)]">{m.code}</span>
                                        {showSuburbs && m.suburb && (
                                          <span className="text-[color:var(--mantine-color-dimmed)]">{m.suburb}</span>
                                        )}
                                        {/* Z4: NZ only. US zips live in ZoneZip and keep their own editor. */}
                                        {!user.isUsTenant && detail.zones.length > 1 && (
                                          <NativeSelect data-testid={`pg-move-${m.id}`} aria-label={`Zone for ${m.code}`} value={z.zone} disabled={movingId != null} onChange={(e) => movePostcode(m.id, m.code, z.zone, Number(e.target.value))} size="sm" className="ml-1">
                                            {detail.zones.map((o) => (
                                              <option key={o.zone} value={o.zone}>Zone {o.zone}</option>
                                            ))}
                                          </NativeSelect>
                                        )}
                                      </span>
                                    ))}
                                  </div>
                                )}

                                {pasteZone === z.zone && (
                                  <div className="mt-2 space-y-2" data-testid={`pg-paste-box-${z.zone}`}>
                                    <Textarea rows={3} value={pasteText} onChange={(e) => setPasteText(e.target.value)} placeholder={`Paste ${memberWord}s, separated by commas, spaces or new lines`} aria-label={`Paste ${memberWord}s into zone ${z.zone}`} size="xs" className="w-full" />
                                    <div className="flex items-center gap-2">
                                      <Button
                                        size="sm"
                                        variant="primary"
                                        data-testid={`pg-paste-submit-${z.zone}`}
                                        disabled={pasting || !pasteText.trim()}
                                        onClick={submitPaste}
                                      >
                                        {pasting ? 'Adding...' : `Add to zone ${z.zone}`}
                                      </Button>
                                      <Button
                                        size="sm"
                                        variant="neutral"
                                        onClick={() => { setPasteZone(null); setPasteResult(null); }}
                                      >
                                        Cancel
                                      </Button>
                                    </div>

                                    {pasteResult && (
                                      <div className="space-y-1 text-xs" data-testid="pg-paste-result">
                                        <PasteLine
                                          label="Added"
                                          tone="ok"
                                          items={pasteResult.added}
                                        />
                                        <PasteLine
                                          label="Already in this zone"
                                          tone="muted"
                                          items={pasteResult.alreadyInThisZone}
                                        />
                                        {pasteResult.skippedInOtherZone.length > 0 && (
                                          <p className="text-amber-700">
                                            <span className="font-semibold">
                                              Left where they are ({pasteResult.skippedInOtherZone.length}):
                                            </span>{' '}
                                            {pasteResult.skippedInOtherZone
                                              .map((s) => `${s.code} is in zone ${s.zone}`)
                                              .join(', ')}
                                            . A {memberWord} is never moved between zones of the same {groupSingular}
                                            , because that changes the rate every schedule ticking either zone charges.
                                          </p>
                                        )}
                                        <PasteLine
                                          label="Not recognised"
                                          tone="warn"
                                          items={pasteResult.ignored}
                                        />
                                      </div>
                                    )}
                                  </div>
                                )}
                              </td>
                            </tr>
                          )}
                        </Fragment>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {/* Schedules */}
          <section>
            <div className="flex items-center justify-between gap-2 mb-1">
              <h4 className="text-sm font-semibold text-[color:var(--mantine-color-text)]">
                {side === 'delivery' ? 'Delivery schedules'
                  : side === 'pickup' ? 'Pickup schedules'
                  : 'Schedules using this group'}
                <span className="font-normal text-[color:var(--mantine-color-dimmed)]"> - {shownSchedules.length}</span>
              </h4>
              <div className="flex gap-1 text-[11px]">
                {(['all', 'delivery', 'pickup'] as const).map((s) => (
                  <UnstyledButton
                    key={s}
                    type="button"
                    onClick={() => setSide(s)}
                    className={`px-2 py-0.5 rounded-full border ${
                      side === s
                        ? 'border-[color:var(--mantine-primary-color-filled)] bg-[color:var(--mantine-primary-color-light)] text-[color:var(--mantine-color-text)] font-medium'
                        : 'border-[color:var(--dd-outline-variant)] text-[color:var(--mantine-color-dimmed)] hover:bg-[color:var(--dd-surface)]'
                    }`}
                  >
                    {s === 'all' ? 'Both sides' : s === 'delivery' ? 'Delivery' : 'Pickup'}
                  </UnstyledButton>
                ))}
              </div>
            </div>
            {shownSchedules.length === 0 ? (
              <p className="text-xs text-[color:var(--mantine-color-dimmed)] italic">
                {totalSchedules === 0
                  ? 'No schedule references this group on either side.'
                  : `No schedule uses this group for ${side === 'delivery' ? 'delivery' : 'pickup'}.`}
              </p>
            ) : (
              <div className="max-h-64 overflow-y-auto border border-[color:var(--dd-outline-variant)] rounded">
                <table className="w-full text-xs">
                  <thead className="bg-[color:var(--dd-surface)] sticky top-0">
                    <tr className="text-left text-[color:var(--mantine-color-dimmed)]">
                      <th className="px-3 py-1.5 font-semibold">Schedule</th>
                      <th className="px-3 py-1.5 font-semibold">Used for</th>
                      <th className="px-3 py-1.5 font-semibold text-right">Day rows</th>
                    </tr>
                  </thead>
                  <tbody>
                    {shownSchedules.map((s) => (
                      <tr
                        key={s.scheduleId}
                        data-testid={`pg-schedule-${s.scheduleId}`}
                        className={`border-t border-[color:var(--dd-outline-variant)]${onOpenSchedule ? ' cursor-pointer hover:bg-[color:var(--dd-surface)]' : ''}`}
                        onClick={onOpenSchedule ? () => { onClose(); onOpenSchedule(s.scheduleId); } : undefined}
                        title={onOpenSchedule ? 'Open this schedule' : undefined}
                      >
                        <td className="px-3 py-1.5">
                          <span className={`font-medium text-[color:var(--mantine-color-text)]${onOpenSchedule ? ' hover:underline' : ''}`}>{s.name}</span>
                          <span className="text-[color:var(--mantine-color-dimmed)] ml-1">#{s.scheduleId}</span>
                        </td>
                        <td className="px-3 py-1.5">
                          <div className="flex gap-1">
                            {s.usedForDelivery && <StatusBadge label="Delivery" kind="success" />}
                            {s.usedForPickup && <StatusBadge label="Pickup" kind="info" />}
                          </div>
                        </td>
                        <td className="px-3 py-1.5 text-right text-[color:var(--mantine-color-text)]">{s.dayCount}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {/* Map (spec 11.8). Below the zones rather than beside them: the
              drawer is a single column at this width, and the hover
              highlight makes the pairing obvious without a side-by-side. */}
          <section>
            <h4 className="text-sm font-semibold text-[color:var(--mantine-color-text)] mb-1">Map</h4>
            <ZoneGroupMapPanel
              key={mapVersion}
              postcodeGroupId={groupId}
              highlightZone={hoverZone}
              memberWord={memberWord}
            />
          </section>

          {/* Polygons. A shape is a member of a ZONE of this group, the same
              way a postcode is, so the zone it joined is shown on the chip.
              The same shape may sit in another zone of another group. */}
          <section>
            <h4 className="text-sm font-semibold text-[color:var(--mantine-color-text)] mb-1">
              Polygons in this group{' '}
              <span className="font-normal text-[color:var(--mantine-color-dimmed)]">- {detail.polygons.length}</span>
            </h4>
            {detail.polygons.length === 0 ? (
              <p className="text-xs text-[color:var(--mantine-color-dimmed)] italic">
                No shapes in any zone of this group. Polygon coverage is only consulted
                when a {memberWord} resolves to no zone, and only while polygon zone
                resolution is switched on.
              </p>
            ) : (
              <div className="flex flex-wrap gap-1" data-testid="pg-polygon-chips">
                {detail.polygons.map((p) => (
                  <span
                    key={p.membershipId ?? p.polygonId}
                    data-testid={`pg-polygon-${p.polygonId}`}
                    className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full border border-[color:var(--dd-outline-variant)] bg-[color:var(--dd-surface)] text-xs text-[color:var(--mantine-color-text)]"
                  >
                    {p.zone != null && (
                      <span className="font-semibold text-[color:var(--mantine-color-dimmed)]">Zone {p.zone}</span>
                    )}
                    {p.name}
                  </span>
                ))}
              </div>
            )}
          </section>
        </div>
      )}
    </Modal>
  );
}

function Stat({ label, value, active, onClick }: {
  label: string;
  value: number;
  /** Highlighted because the list below is filtered to this side. */
  active?: boolean;
  /** When set the card is a button that filters the schedules list. */
  onClick?: () => void;
}) {
  const body = (
    <>
      <div className="text-[11px] uppercase tracking-wide text-[color:var(--mantine-color-dimmed)]">{label}</div>
      <div className="text-lg font-semibold text-[color:var(--mantine-color-text)]">{value}</div>
    </>
  );
  if (!onClick) {
    return <div className="border border-[color:var(--dd-outline-variant)] rounded px-3 py-2">{body}</div>;
  }
  return (
    <UnstyledButton
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={`text-left border rounded px-3 py-2 transition-colors ${
        active
          ? 'border-[color:var(--mantine-primary-color-filled)] bg-[color:var(--mantine-primary-color-light)]'
          : 'border-[color:var(--dd-outline-variant)] hover:bg-[color:var(--dd-surface)]'
      }`}
    >
      {body}
    </UnstyledButton>
  );
}
