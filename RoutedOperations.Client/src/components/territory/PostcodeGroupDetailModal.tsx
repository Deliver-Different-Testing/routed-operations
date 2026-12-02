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
import { Anchor, Checkbox, NativeSelect, Textarea, UnstyledButton, Text, Group, Box, SimpleGrid } from '@mantine/core';
import classes from './PostcodeGroupDetailModal.module.css';
/** One bucket of a paste result. Renders nothing when the bucket is empty, so
 *  the breakdown only ever shows what actually happened. */
function PasteLine({ label, items, tone }: {
  label: string;
  items: string[];
  tone: 'ok' | 'muted' | 'warn';
}) {
  if (items.length === 0) return null;
  const colour = tone === 'ok' ? classes.toneOk
    : tone === 'warn' ? classes.toneWarn
    : classes.toneMuted;
  return (
    <p className={colour}>
      <Text component="span" fw={600}>{label} ({items.length}):</Text>{' '}
      <Text component="span" className={classes.c1}>{items.join(', ')}</Text>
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
        <Group gap={8} align="stretch" justify="space-between" wrap="nowrap">
          <Group gap={8} align="stretch" wrap="nowrap">
            <Button variant="neutral" onClick={onEdit}>Edit details</Button>
            <Button variant="neutral" onClick={onBindPolygons}>Bind polygons</Button>
          </Group>
          <Button variant="secondary" data-primary="true" onClick={onClose}>Close</Button>
        </Group>
      }
    >
      {g && (
        <Box className={classes.c2}>
          {/* Identity strip. Scope first, because it is the thing an
              operator most often gets wrong about a group. */}
          <Group gap={8} fz="xs">
            {scope === 'client' ? (
              <StatusBadge label={`Client: ${g.clientCode ?? `#${g.clientId}`}`} kind="info" />
            ) : (
              <StatusBadge label="Default (every client)" kind="default" />
            )}
            <Text component="span" className={classes.c3}>
              {depotSingular}: <Text component="span" className={classes.c4}>{g.depotName ?? 'any'}</Text>
            </Text>
            <Text component="span" className={classes.c3}>·</Text>
            <Text component="span" className={classes.c3}>Group #{g.id}</Text>
          </Group>

          <Text component="p" className={classes.c5}>
            {scope === 'client'
              ? `Only ${g.clientCode ?? 'this client'} is offered schedules through this group. The restriction is applied by the application, not by the database.`
              : 'Every client may be offered schedules through this group.'}
            {g.depotName == null
              && ` No ${depotSingular.toLowerCase()} is set, so the group applies to every ${depotSingular.toLowerCase()}.`}
          </Text>

          {orphaned && (
            <Box bdrs="sm" bd="1px solid var(--dd-outline-variant)" px="sm" py={8} fz="xs" className={classes.c6}>
              No schedule references this group and no polygon is bound to it.
              It holds {g.postcodeCount} {memberWord}{g.postcodeCount === 1 ? '' : 's'} that
              currently {g.postcodeCount === 1 ? 'affects' : 'affect'} nothing.
            </Box>
          )}

          {/* Counts. Delivery and pickup are deliberately separate: a
              pickup-only group reads as unused when they are summed.
              Each of the two is a button that filters the list below to
              that side, so the number and the list always agree. */}
          <SimpleGrid cols={{ base: 2, xs: 4 }} spacing="sm">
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
          </SimpleGrid>

          {/* Zones. A zone row opens to show its codes (spec 3.2) and, on NZ,
              to paste more into it (spec 11.8). */}
          <section>
            <Group gap={8} justify="space-between" wrap="nowrap" mb={4}>
              <h4 className={classes.c7}>
                Zones <Text component="span" fw={400} className={classes.c3}>- {detail.zones.length}</Text>
              </h4>
              {/* n-d: Upload CSV also shows on an empty group, the one an
                  operator fills from a sheet. Export and the suburb toggle
                  need members to show. */}
              <Group gap="sm" wrap="nowrap">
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
                  className={classes.c8}
                  onChange={(e) => { void uploadCsv(e.target.files?.[0]); e.target.value = ''; }}
                />
                {hasMembers && (
                <label className={classes.c9}>
                  <Checkbox data-testid="pg-show-suburbs" checked={showSuburbs} onChange={(e) => setShowSuburbs(e.target.checked)} size="xs" />
                  Show suburb names
                </label>
                )}
              </Group>
            </Group>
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
              <Text component="p" fz="xs" fs="italic" className={classes.c3}>
                No {memberWord}s in this group yet. Add them on the Zones tab.
              </Text>
            ) : (
              <Box mah={288} bd="1px solid var(--dd-outline-variant)" bdrs="sm" className={classes.c10}>
                <table className={classes.c11}>
                  <thead className={classes.c12}>
                    <tr className={classes.c13}>
                      <th className={classes.c14}>Zone</th>
                      <th className={classes.c14}>Label</th>
                      <th className={classes.c15}>{memberWord}s</th>
                      <th className={classes.c16} />
                    </tr>
                  </thead>
                  <tbody>
                    {detail.zones.map((z) => {
                      const open = expanded.has(z.zone);
                      return (
                        <Fragment key={z.zone}>
                          <tr
                            className={classes.c17}
                            onMouseEnter={() => setHoverZone(z.zone)}
                            onMouseLeave={() => setHoverZone((cur) => cur === z.zone ? null : cur)}
                          >
                            <td className={classes.c18}>
                              <UnstyledButton
                                type="button"
                                data-testid={`pg-zone-toggle-${z.zone}`}
                                display="flex" className={classes.c19}
                                onClick={() => toggleZone(z.zone)}
                                aria-expanded={open}
                              >
                                <Text aria-hidden component="span" className={classes.c3}>{open ? '-' : '+'}</Text>
                                {z.zone}
                              </UnstyledButton>
                            </td>
                            <td className={classes.c20}>
                              {z.label ?? <Text component="span" fs="italic" className={classes.c3}>unnamed</Text>}
                            </td>
                            <td className={classes.c21}>{z.memberCount}</td>
                            <td className={classes.c22}>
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
                            <tr className={classes.c23}>
                              <td colSpan={4} className={classes.c24}>
                                {z.members.length === 0 ? (
                                  <Text component="p" fz="xs" fs="italic" className={classes.c3}>
                                    No {memberWord}s in this zone.
                                  </Text>
                                ) : (
                                  <Group
                                    gap={4} align="stretch"
                                    data-testid={`pg-zone-members-${z.zone}`}
                                  >
                                    {z.members.map((m) => (
                                      <Text
                                        key={m.id}
                                        component="span" display="inline-flex" bdrs="sm" bd="1px solid var(--dd-outline-variant)" px={6} py={2} className={classes.c25}
                                      >
                                        <Text component="span" className={classes.c26}>{m.code}</Text>
                                        {showSuburbs && m.suburb && (
                                          <Text component="span" className={classes.c3}>{m.suburb}</Text>
                                        )}
                                        {/* Z4: NZ only. US zips live in ZoneZip and keep their own editor. */}
                                        {!user.isUsTenant && detail.zones.length > 1 && (
                                          <NativeSelect data-testid={`pg-move-${m.id}`} aria-label={`Zone for ${m.code}`} value={z.zone} disabled={movingId != null} onChange={(e) => movePostcode(m.id, m.code, z.zone, Number(e.target.value))} size="sm" ml={4}>
                                            {detail.zones.map((o) => (
                                              <option key={o.zone} value={o.zone}>Zone {o.zone}</option>
                                            ))}
                                          </NativeSelect>
                                        )}
                                      </Text>
                                    ))}
                                  </Group>
                                )}

                                {pasteZone === z.zone && (
                                  <Box mt={8} className={classes.c27} data-testid={`pg-paste-box-${z.zone}`}>
                                    <Textarea rows={3} value={pasteText} onChange={(e) => setPasteText(e.target.value)} placeholder={`Paste ${memberWord}s, separated by commas, spaces or new lines`} aria-label={`Paste ${memberWord}s into zone ${z.zone}`} size="xs" w="100%" />
                                    <Group gap={8} wrap="nowrap">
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
                                    </Group>

                                    {pasteResult && (
                                      <Box fz="xs" className={classes.c28} data-testid="pg-paste-result">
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
                                          <Text component="p" className={classes.c29}>
                                            <Text component="span" fw={600}>
                                              Left where they are ({pasteResult.skippedInOtherZone.length}):
                                            </Text>{' '}
                                            {pasteResult.skippedInOtherZone
                                              .map((s) => `${s.code} is in zone ${s.zone}`)
                                              .join(', ')}
                                            . A {memberWord} is never moved between zones of the same {groupSingular}
                                            , because that changes the rate every schedule ticking either zone charges.
                                          </Text>
                                        )}
                                        <PasteLine
                                          label="Not recognised"
                                          tone="warn"
                                          items={pasteResult.ignored}
                                        />
                                      </Box>
                                    )}
                                  </Box>
                                )}
                              </td>
                            </tr>
                          )}
                        </Fragment>
                      );
                    })}
                  </tbody>
                </table>
              </Box>
            )}
          </section>

          {/* Schedules */}
          <section>
            <Group gap={8} justify="space-between" wrap="nowrap" mb={4}>
              <h4 className={classes.c7}>
                {side === 'delivery' ? 'Delivery schedules'
                  : side === 'pickup' ? 'Pickup schedules'
                  : 'Schedules using this group'}
                <Text component="span" fw={400} className={classes.c3}> - {shownSchedules.length}</Text>
              </h4>
              <Group gap={4} align="stretch" wrap="nowrap" className={classes.c30}>
                {(['all', 'delivery', 'pickup'] as const).map((s) => (
                  <UnstyledButton
                    key={s}
                    type="button"
                    onClick={() => setSide(s)}
                    className={`${classes.c33} ${
                      side === s
                        ? classes.c31
                        : classes.c32
                    }`}
                  >
                    {s === 'all' ? 'Both sides' : s === 'delivery' ? 'Delivery' : 'Pickup'}
                  </UnstyledButton>
                ))}
              </Group>
            </Group>
            {shownSchedules.length === 0 ? (
              <Text component="p" fz="xs" fs="italic" className={classes.c3}>
                {totalSchedules === 0
                  ? 'No schedule references this group on either side.'
                  : `No schedule uses this group for ${side === 'delivery' ? 'delivery' : 'pickup'}.`}
              </Text>
            ) : (
              <Box mah={256} bd="1px solid var(--dd-outline-variant)" bdrs="sm" className={classes.c10}>
                <table className={classes.c11}>
                  <thead className={classes.c12}>
                    <tr className={classes.c13}>
                      <th className={classes.c14}>Schedule</th>
                      <th className={classes.c14}>Used for</th>
                      <th className={classes.c15}>Day rows</th>
                    </tr>
                  </thead>
                  <tbody>
                    {shownSchedules.map((s) => (
                      <tr
                        key={s.scheduleId}
                        data-testid={`pg-schedule-${s.scheduleId}`}
                        className={`${classes.c17}${onOpenSchedule ? classes.c34 : ''}`}
                        onClick={onOpenSchedule ? () => { onClose(); onOpenSchedule(s.scheduleId); } : undefined}
                        title={onOpenSchedule ? 'Open this schedule' : undefined}
                      >
                        <td className={classes.c16}>
                          <span className={`${classes.c36}${onOpenSchedule ? classes.c35 : ''}`}>{s.name}</span>
                          <Text component="span" ml={4} className={classes.c3}>#{s.scheduleId}</Text>
                        </td>
                        <td className={classes.c16}>
                          <Group gap={4} align="stretch" wrap="nowrap">
                            {s.usedForDelivery && <StatusBadge label="Delivery" kind="success" />}
                            {s.usedForPickup && <StatusBadge label="Pickup" kind="info" />}
                          </Group>
                        </td>
                        <td className={classes.c21}>{s.dayCount}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </Box>
            )}
          </section>

          {/* Map (spec 11.8). Below the zones rather than beside them: the
              drawer is a single column at this width, and the hover
              highlight makes the pairing obvious without a side-by-side. */}
          <section>
            <h4 className={classes.c37}>Map</h4>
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
            <h4 className={classes.c37}>
              Polygons in this group{' '}
              <Text component="span" fw={400} className={classes.c3}>- {detail.polygons.length}</Text>
            </h4>
            {detail.polygons.length === 0 ? (
              <Text component="p" fz="xs" fs="italic" className={classes.c3}>
                No shapes in any zone of this group. Polygon coverage is only consulted
                when a {memberWord} resolves to no zone, and only while polygon zone
                resolution is switched on.
              </Text>
            ) : (
              <Group gap={4} align="stretch" data-testid="pg-polygon-chips">
                {detail.polygons.map((p) => (
                  <Text
                    key={p.membershipId ?? p.polygonId}
                    data-testid={`pg-polygon-${p.polygonId}`}
                    component="span" display="inline-flex" px={8} py={2} bd="1px solid var(--dd-outline-variant)" fz="xs" className={classes.c38}
                  >
                    {p.zone != null && (
                      <Text component="span" fw={600} className={classes.c3}>Zone {p.zone}</Text>
                    )}
                    {p.name}
                  </Text>
                ))}
              </Group>
            )}
          </section>
        </Box>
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
      <Box tt="uppercase" className={classes.c39}>{label}</Box>
      <Box fz="lg" fw={600} className={classes.c4}>{value}</Box>
    </>
  );
  if (!onClick) {
    return <Box bd="1px solid var(--dd-outline-variant)" bdrs="sm" px="sm" py={8} className={classes.c40}>{body}</Box>;
  }
  return (
    <UnstyledButton
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={`${classes.c43} ${
        active
          ? classes.c41
          : classes.c42
      }`}
    >
      {body}
    </UnstyledButton>
  );
}
