import { Fragment, useCallback, useEffect, useRef, useState } from 'react';
import { DrawerShell } from '../dialog/DrawerShell';
import { DISCARD_QUESTION } from '../dialog/discardGuard';
import { Button } from '../common/Button';
import { StatusBadge } from '../common/StatusBadge';
import { pickupUseLabel, scheduleTotalsText } from '../../lib/pickupGroupLabels';
import { useToast } from '../../context/ToastContext';
import { useAuth } from '../../context/AuthContext';
import { ChangedByLine } from '../common/ChangedByLine';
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
import { Anchor, Checkbox, NativeSelect, Textarea, TextInput, UnstyledButton, Text, Group, Box, Table } from '@mantine/core';
import classes from './PostcodeGroupDetailModal.module.css';
import { cx } from '../../lib/cx';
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

/** ZG1: the drawer's four tabs (Marcus, 11 Nov: one long column was too tight). */
type DrawerTab = 'zones' | 'schedules' | 'map' | 'polygons';
const DRAWER_TABS: { id: DrawerTab; label: string }[] = [
  { id: 'zones', label: 'Zones' },
  { id: 'schedules', label: 'Schedules using this group' },
  { id: 'map', label: 'Map' },
  { id: 'polygons', label: 'Polygons' },
];

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** ZG2: what an edit made from the map did, worded like the paste result. */
type MapResult =
  | { kind: 'moved'; code: string; fromZone: number; toZone: number }
  | { kind: 'removed'; code: string };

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
  /** UC #1207: delete this group. The host owns the confirm and the API
   *  call (the row menu's flow); it gets the member count this modal just
   *  loaded so the confirm names what goes with the group. Omitted, no
   *  Delete button. */
  onDelete?: (memberCount: number) => void;
  /** UC #1207 review F6: a delete of this group is in flight. */
  deleting?: boolean;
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
  groupId, onClose, onEdit, onBindPolygons, initialSide = 'all', onOpenSchedule, onDelete, deleting = false,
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
  // A click on the list's Delivery or Pickup count lands on that list.
  const [tab, setTab] = useState<DrawerTab>(initialSide === 'all' ? 'zones' : 'schedules');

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

  // ZG4: a new group has no zones, so it has no zone row to paste into. This
  // starts a zone from the drawer instead. The server takes any zone number
  // above 0 (TerritoryService.PasteNzPostcodesAsync), so a new zone is just a
  // paste into a number no row uses yet.
  // The map panel loads its own data once per mount; anything that changes
  // the members bumps this so the panel remounts and shows the new state.
  const [mapVersion, setMapVersion] = useState(0);
  const [newZoneOpen, setNewZoneOpen] = useState(false);
  const [newZone, setNewZone] = useState('');
  const [newZoneText, setNewZoneText] = useState('');
  /** A new-zone paste that created no row keeps its breakdown here. */
  const [newZoneResult, setNewZoneResult] = useState<NzPostcodePasteResult | null>(null);
  const openNewZone = () => {
    const highest = Math.max(0, ...(detail?.zones ?? []).map((z) => z.zone));
    setNewZone(String(highest + 1));
    setNewZoneText('');
    setNewZoneResult(null);
    setNewZoneOpen(true);
  };
  const newZoneNumber = /^\d+$/.test(newZone.trim()) ? Number(newZone.trim()) : 0;
  const zoneHasRow = (zone: number) => (detail?.zones ?? []).some((z) => z.zone === zone);

  const submitPaste = async (zone = pasteZone, text = pasteText, fromNewZone = false) => {
    if (zone == null || zone <= 0 || !text.trim()) return;
    setPasting(true);
    try {
      const res = await territoryService.pasteNzPostcodes(groupId, zone, {
        postcodes: [text],
      });
      const r = res.response;
      if (fromNewZone && r.added.length === 0 && !zoneHasRow(zone)) {
        // Review S2: nothing added means the reload creates no row for this
        // zone, so the breakdown stays in the new-zone box or it is lost.
        setNewZoneResult(r);
      } else {
        // The result shows on the zone's row, opened, which for a new zone
        // is the row the reload below creates.
        setPasteZone(zone);
        setExpanded((prev) => new Set(prev).add(zone));
        setNewZoneOpen(false);
        setPasteResult(r);
        setPasteText('');
      }
      // Every outcome is shown in the breakdown, so the toast only
      // carries the headline. A paste that added nothing is still a
      // successful call and must not read as a failure.
      toast.show(
        r.added.length > 0
          ? `Added ${r.added.length} ${memberWord}${r.added.length === 1 ? '' : 's'} to zone ${zone}.`
          : 'Nothing to add. See the breakdown.',
        r.added.length > 0 ? 'success' : 'info');
      await load();
      if (r.added.length > 0) setMapVersion((v) => v + 1);
    } catch (e) {
      toast.show((e as Error).message, 'error');
    } finally {
      setPasting(false);
    }
  };

  /** What a paste did, code by code. Shared by a zone row and the new-zone box. */
  const renderPasteResult = (r: NzPostcodePasteResult) => (
    <Box fz="xs" className={classes.c28} data-testid="pg-paste-result">
      <PasteLine
        label="Added"
        tone="ok"
        items={r.added}
      />
      <PasteLine
        label="Already in this zone"
        tone="muted"
        items={r.alreadyInThisZone}
      />
      {r.skippedInOtherZone.length > 0 && (
        <Text component="p" fz="xs" className={classes.c29}>
          <Text component="span" fz="xs" fw={600}>
            Left where they are ({r.skippedInOtherZone.length}):
          </Text>{' '}
          {r.skippedInOtherZone
            .map((s) => `${s.code} is in zone ${s.zone}`)
            .join(', ')}
          . A {memberWord} is never moved between zones of the same {groupSingular}
          , because that changes the rate every schedule ticking either zone charges.
        </Text>
      )}
      <PasteLine
        label="Not recognised"
        tone="warn"
        items={r.ignored}
      />
    </Box>
  );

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
      await putZone(memberId, code, toZone);
      toast.show(`${code} moved to zone ${toZone}.`, 'success');
      await load();
      setMapVersion((v) => v + 1);
    } catch (e) {
      toast.show((e as Error).message, 'error');
    } finally {
      setMovingId(null);
    }
  };
  /** The PUT takes the whole row, so the current row is read first and only
   *  its Zone changed. Shared by the zone list and the map. */
  const putZone = async (memberId: number, code: string, toZone: number) => {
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
  };

  // ZG2: edit from the map. A zone picked on the legend is the target; a
  // shape clicked (or picked under the map) is the postcode acted on. The
  // action box is the deliberate step, so there is no second confirm.
  const [mapZone, setMapZone] = useState<number | null>(null);
  const [mapPick, setMapPick] = useState<{ code: string; zone: number } | null>(null);
  const [mapResult, setMapResult] = useState<MapResult | null>(null);
  const [mapBusy, setMapBusy] = useState(false);
  const pickOnMap = (code: string, zone: number) => { setMapPick({ code, zone }); setMapResult(null); };
  const memberIdOf = (code: string, zone: number) =>
    detail?.zones.find((z) => z.zone === zone)?.members.find((m) => m.code === code)?.id ?? null;
  const editFromMap = async (action: 'move' | 'remove') => {
    if (!mapPick) return;
    const { code, zone } = mapPick;
    const id = memberIdOf(code, zone);
    if (id == null) { toast.show(`${code} was not found in zone ${zone}. Reload and try again.`, 'error'); return; }
    setMapBusy(true);
    try {
      if (action === 'move' && mapZone != null) {
        await putZone(id, code, mapZone);
        setMapResult({ kind: 'moved', code, fromZone: zone, toZone: mapZone });
      } else {
        await territoryService.removeNzPostcode(id);
        setMapResult({ kind: 'removed', code });
      }
      setMapPick(null);
      await load();
      setMapVersion((v) => v + 1);
    } catch (e) {
      toast.show((e as Error).message, 'error');
    } finally {
      setMapBusy(false);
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
  const zoneMemberTotal = (detail?.zones ?? []).reduce((n, z) => n + z.memberCount, 0);
  const hasMembers = (detail?.zones ?? []).some((z) => z.members.length > 0);
  const orphaned = !loading && detail != null
    && totalSchedules === 0 && detail.polygons.length === 0;

  // The list has to agree with the number that was clicked, so the filter
  // is on the same flags the counts are derived from rather than on a
  // separate query.
  const shownSchedules = (detail?.schedules ?? []).filter((s) =>
    side === 'all' || (side === 'delivery' ? s.usedForDelivery : s.usedForPickup));

  // Every edit here saves when its own button is pressed. Unsaved input is
  // text typed into a paste box and an uploaded file not yet applied.
  const dirty = pasteText.trim() !== ''
    || (newZoneOpen && newZoneText.trim() !== '')
    || importing != null;
  // Edit details, Bind polygons and opening a schedule leave this panel the
  // way they always did; with unsaved input they ask first.
  const leaveThen = async (go: () => void) => {
    if (dirty && !(await askConfirm(DISCARD_QUESTION))) return;
    go();
  };

  return (
    <DrawerShell
      opened={true}
      onClose={onClose}
      panelKey="zone-group"
      title={g?.name ? `${groupSingular}: ${g.name}` : groupSingular}
      dirty={dirty}
      loading={loading}
      loadingMessage="Loading group..."
      footer={(requestClose) => (
        <Group gap={8} align="stretch" justify="space-between" wrap="nowrap" w="100%">
          <Group gap={8} align="stretch" wrap="nowrap">
            <Button variant="neutral" onClick={() => { void leaveThen(onEdit); }}>Edit details</Button>
            <Button variant="neutral" onClick={() => { void leaveThen(onBindPolygons); }}>Bind polygons</Button>
            {/* UC 1207: only on the same fresh condition as the "No schedule
                references this group" banner. The server still refuses a
                group with prices or bindings and says why. */}
            {orphaned && onDelete && (
              <Button variant="danger" disabled={deleting} onClick={() => onDelete(zoneMemberTotal)}>Delete</Button>
            )}
          </Group>
          <Button variant="secondary" data-primary="true" onClick={requestClose}>Close</Button>
        </Group>
      )}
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
          <ChangedByLine
            withZone
            testId="zone-group-changed-by"
            modifiedDate={g.modifiedDate}
            modifiedBy={g.modifiedBy}
            modifiedByName={g.modifiedByName}
            isUsTenant={user.isUsTenant}
            timeZone={user.timeZone}
          />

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

          {/* ZG1: four tabs instead of one long column, and no banner of
              totals; each total sits at the foot of its own tab. */}
          <Group gap={4} wrap="nowrap" role="tablist" aria-label="Group detail" className={classes.tabList}>
            {DRAWER_TABS.map((t) => (
              <UnstyledButton
                key={t.id}
                type="button"
                role="tab"
                data-testid={`pg-tab-${t.id}`}
                aria-selected={tab === t.id}
                onClick={() => setTab(t.id)}
                className={`${classes.tab} ${tab === t.id ? classes.tabActive : ''}`}
              >
                {t.label}
              </UnstyledButton>
            ))}
          </Group>

          {/* Zones. A zone row opens to show its codes (spec 3.2) and, on NZ,
              to paste more into it (spec 11.8). ZG1: the zone count is no
              longer a headline; the totals are a line at the foot. */}
          {tab === 'zones' && (
          <section role="tabpanel" aria-label="Zones">
            <Group gap={8} justify="flex-end" wrap="nowrap" mb={4}>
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
                {/* US has no paste here (it writes BulkZonePostcode), only Upload CSV. */}
                {user.isUsTenant
                  ? `No ${memberWord}s in this group yet. Use Upload CSV above to add them.`
                  : `No ${memberWord}s in this group yet. Add them to a zone below, or use Upload CSV above.`}
              </Text>
            ) : (
              // ZG1: the open zones fill the tab; the drawer scrolls, not a box in it.
              <Box bd="1px solid var(--dd-outline-variant)" bdrs="sm" data-testid="pg-zones-table">
                <Table className={classes.c11}>
                  <Table.Thead className={classes.theadStatic}>
                    <Table.Tr className={classes.c13}>
                      <Table.Th className={classes.c14}>Zone</Table.Th>
                      <Table.Th className={classes.c14}>Label</Table.Th>
                      <Table.Th className={classes.c15}>{memberWord}s</Table.Th>
                      <Table.Th className={classes.c16} />
                    </Table.Tr>
                  </Table.Thead>
                  <Table.Tbody>
                    {detail.zones.map((z) => {
                      const open = expanded.has(z.zone);
                      return (
                        <Fragment key={z.zone}>
                          <Table.Tr className={classes.c17}>
                            <Table.Td className={classes.c18}>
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
                            </Table.Td>
                            <Table.Td className={classes.c20}>
                              {z.label ?? <Text component="span" fs="italic" className={classes.c3}>unnamed</Text>}
                            </Table.Td>
                            <Table.Td className={classes.c21}>{z.memberCount}</Table.Td>
                            <Table.Td className={classes.c22}>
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
                            </Table.Td>
                          </Table.Tr>

                          {open && (
                            <Table.Tr className={classes.c23}>
                              <Table.Td colSpan={4} className={classes.c24}>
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
                                        onClick={() => { void submitPaste(); }}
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

                                    {pasteResult && renderPasteResult(pasteResult)}
                                  </Box>
                                )}
                              </Table.Td>
                            </Table.Tr>
                          )}
                        </Fragment>
                      );
                    })}
                  </Table.Tbody>
                </Table>
              </Box>
            )}

            {/* ZG4: start a zone, on an empty group or an existing one. NZ only,
                like the per-zone paste above. */}
            {!user.isUsTenant && (
              newZoneOpen ? (
                <Box mt={8} px="sm" py={8} bd="1px solid var(--dd-outline-variant)" bdrs="sm" className={classes.c27} data-testid="pg-new-zone-box">
                  <label className={classes.newZoneLabel}>
                    Zone
                    <TextInput
                      type="text"
                      inputMode="numeric"
                      size="xs"
                      w={64}
                      data-testid="pg-new-zone-number"
                      value={newZone}
                      onChange={(e) => setNewZone(e.currentTarget.value)}
                    />
                  </label>
                  <Textarea
                    rows={3}
                    size="xs"
                    w="100%"
                    classNames={{ input: classes.c1 }}
                    value={newZoneText}
                    onChange={(e) => setNewZoneText(e.currentTarget.value)}
                    placeholder={`Paste ${memberWord}s, separated by commas, spaces or new lines`}
                    aria-label={`Paste ${memberWord}s into the new zone`}
                  />
                  {newZoneNumber > 0 && zoneHasRow(newZoneNumber) && (
                    <Text component="p" fz="xs" className={classes.c29}>
                      Zone {newZoneNumber} already exists; {memberWord}s will be added to it.
                    </Text>
                  )}
                  <Group gap={8} wrap="nowrap">
                    <Button
                      size="sm"
                      variant="primary"
                      data-testid="pg-new-zone-submit"
                      disabled={pasting || newZoneNumber <= 0 || !newZoneText.trim()}
                      onClick={() => { void submitPaste(newZoneNumber, newZoneText, true); }}
                    >
                      {pasting ? 'Adding...' : newZoneNumber > 0 ? `Add to zone ${newZoneNumber}` : 'Add'}
                    </Button>
                    <Button size="sm" variant="neutral" onClick={() => setNewZoneOpen(false)}>
                      Cancel
                    </Button>
                  </Group>
                  {newZoneResult && renderPasteResult(newZoneResult)}
                </Box>
              ) : (
                <Anchor
                  component="button"
                  size="xs"
                  type="button"
                  mt={8}
                  data-testid="pg-new-zone-open"
                  onClick={openNewZone}
                >
                  + Add {memberWord}s to a new zone
                </Anchor>
              )
            )}

            {detail.zones.length > 0 && (
              <Text component="p" mt={8} className={classes.c5} data-testid="pg-zones-total">
                {plural(zoneMemberTotal, memberWord)} in {plural(detail.zones.length, 'zone')}
              </Text>
            )}
          </section>
          )}

          {/* Schedules. The side chips filter the list, the job the clickable
              Delivery / Pickup cards did before ZG1 took the banner away. */}
          {tab === 'schedules' && (
          <section role="tabpanel" aria-label="Schedules using this group">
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
                  ? 'No live schedule references this group on either side. Retired and switched-off schedules are not listed.'
                  : `No schedule uses this group for ${side === 'delivery' ? 'delivery' : 'pickup'}.`}
              </Text>
            ) : (
              <Box bd="1px solid var(--dd-outline-variant)" bdrs="sm">
                <Table className={classes.c11}>
                  <Table.Thead className={classes.theadStatic}>
                    <Table.Tr className={classes.c13}>
                      <Table.Th className={classes.c14}>Schedule</Table.Th>
                      <Table.Th className={classes.c14}>Used for</Table.Th>
                      <Table.Th className={classes.c15}>Day rows</Table.Th>
                    </Table.Tr>
                  </Table.Thead>
                  <Table.Tbody>
                    {shownSchedules.map((s) => (
                      <Table.Tr
                        key={s.scheduleId}
                        data-testid={`pg-schedule-${s.scheduleId}`}
                        className={cx(classes.c17, onOpenSchedule && classes.c34)}
                        onClick={onOpenSchedule ? () => { void leaveThen(() => { onClose(); onOpenSchedule(s.scheduleId); }); } : undefined}
                        title={onOpenSchedule ? 'Open this schedule' : undefined}
                      >
                        <Table.Td className={classes.c16}>
                          <span className={cx(classes.c36, onOpenSchedule && classes.c35)}>{s.name}</span>
                          <Text component="span" ml={4} className={classes.c3}>#{s.scheduleId}</Text>
                        </Table.Td>
                        <Table.Td className={classes.c16}>
                          <Group gap={4} align="stretch" wrap="nowrap">
                            {s.usedForDelivery && <StatusBadge label="Delivery" kind="success" />}
                            {s.usedForPickup && (
                              <StatusBadge label={pickupUseLabel(s.pickupBooksCollection)} kind="info" />
                            )}
                          </Group>
                        </Table.Td>
                        <Table.Td className={classes.c21}>{s.dayCount}</Table.Td>
                      </Table.Tr>
                    ))}
                  </Table.Tbody>
                </Table>
              </Box>
            )}
            <Text component="p" mt={8} className={classes.c5} data-testid="pg-schedules-total">
              {scheduleTotalsText(
                g.deliveryScheduleCount,
                g.pickupScheduleCount,
                (detail?.schedules ?? []).filter((s) => s.usedForPickup && s.pickupBooksCollection === false).length,
              )}
            </Text>
          </section>
          )}

          {/* Map (spec 11.8). ZG2: pick a zone on the legend to bring it
              forward, then click a shape to move it into that zone or out of
              the group. Mounted only while the tab is open, so it always
              loads the group as it is now. */}
          {tab === 'map' && (
          <section role="tabpanel" aria-label="Map" className={classes.c27}>
            <ZoneGroupMapPanel
              key={mapVersion}
              postcodeGroupId={groupId}
              selectedZone={mapZone}
              onSelectZone={setMapZone}
              onPickCode={user.isUsTenant ? undefined : pickOnMap}
              pickedCode={mapPick?.code ?? null}
              memberWord={memberWord}
              zones={user.isUsTenant ? undefined : detail.zones.map((z) => z.zone)}
              members={user.isUsTenant ? undefined
                : detail.zones.flatMap((z) => z.members.map((m) => ({ code: m.code, zone: z.zone })))}
            />
            {mapPick && (
              <Box px="sm" py={8} fz="xs" bd="1px solid var(--dd-outline-variant)" bdrs="sm" className={classes.c27} data-testid="zone-map-action">
                <Text component="p" fz="xs" className={classes.c4}>
                  {mapZone === mapPick.zone
                    ? `${mapPick.code} is already in zone ${mapPick.zone}.`
                    : `${mapPick.code} is in zone ${mapPick.zone}.`}
                  {mapZone == null && ' Pick a zone above to move it there.'}
                  {' '}Every schedule using this {groupSingular.toLowerCase()} rates {mapPick.code} by
                  its zone, so moving or removing it changes that price on all of them.
                </Text>
                <Group gap={8} wrap="nowrap">
                  {mapZone != null && mapZone !== mapPick.zone && (
                    <Button size="sm" variant="primary" disabled={mapBusy} onClick={() => { void editFromMap('move'); }}>
                      Move to zone {mapZone}
                    </Button>
                  )}
                  <Button size="sm" variant="neutral" disabled={mapBusy} onClick={() => { void editFromMap('remove'); }}>
                    Remove from group
                  </Button>
                  <Button size="sm" variant="neutral" disabled={mapBusy} onClick={() => setMapPick(null)}>
                    Cancel
                  </Button>
                </Group>
              </Box>
            )}
            {mapResult && (
              <Text component="p" fz="xs" data-testid="zone-map-result">
                {mapResult.kind === 'moved' ? (
                  <span className={classes.toneOk}>
                    <Text component="span" fz="xs" fw={600}>Moved (1):</Text>{' '}
                    <Text component="span" fz="xs" className={classes.c1}>{mapResult.code}</Text> zone {mapResult.fromZone} to {mapResult.toZone}
                  </span>
                ) : (
                  <span className={classes.toneWarn}>
                    <Text component="span" fz="xs" fw={600}>Removed (1):</Text>{' '}
                    <Text component="span" fz="xs" className={classes.c1}>{mapResult.code}</Text>
                  </span>
                )}
              </Text>
            )}
          </section>
          )}

          {/* Polygons. A shape is a member of a ZONE of this group, the same
              way a postcode is, so the zone it joined is shown on the chip.
              The same shape may sit in another zone of another group. */}
          {tab === 'polygons' && (
          <section role="tabpanel" aria-label="Polygons">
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
            {detail.polygons.length > 0 && (
              <Text component="p" mt={8} className={classes.c5}>{plural(detail.polygons.length, 'polygon')}</Text>
            )}
          </section>
          )}
        </Box>
      )}
    </DrawerShell>
  );
}
