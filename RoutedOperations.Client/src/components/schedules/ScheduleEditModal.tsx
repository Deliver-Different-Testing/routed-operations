import { useEffect, useMemo, useState } from 'react';
import { LoadingState } from '../common/LoadingState';
import { Modal } from '../common/Modal';
import { Button } from '../common/Button';
import { useToast } from '../../context/ToastContext';
import { useAuth } from '../../context/AuthContext';
import {
  scheduleService,
  type ScheduleGroup,
  type ScheduleLookups,
  type ScheduleGroupUpsertBody,
  type DayWindow,
} from '../../services/scheduleService';
import { bulkPolygonService, type BulkPolygon } from '../../services/bulkPolygonService';
import { polygonsForApp } from '../../lib/polygonAppFilter';
import { depotLabel, postcodeGroupLabel, postcodeLabel, postcodePluralLabel } from '../../lib/tenantLabels';
import { depotOptions, hasInactiveDepot, INACTIVE_DEPOT_MESSAGE } from '../../lib/depotOptions';
import {
  LINEHAUL_LABELS, ZONE_PERCENT_MAX, zonePercentError, bothChargedWarning, firstLinehaulPricingError,
} from '../../lib/linehaulLegRules';
import { ClientMultiPicker } from './ClientMultiPicker';
import { ScheduleCoverageMap } from './ScheduleCoverageMap';
import { LinehaulRunModal } from './LinehaulRunModal';
import { WithLinehaulTabPricing } from '../schedules-new/WithLinehaulTabPricing';
import { LinehaulTabLink } from '../schedules-new/LinehaulTabLink';
import type { LinehaulRunLookup } from '../../services/scheduleService';
import { ActionIcon, Checkbox, NativeSelect, TextInput, Textarea, Group, Box, SimpleGrid, Text, Stack, Table } from '@mantine/core';
import styles from './ScheduleEditModal.module.css';

// ─── constants ─────────────────────────────────────────────────────────────

const DAY_LABELS_LONG = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const;
type LinehaulDraft = ScheduleGroupUpsertBody['linehauls'][number];

const emptyLinehaul = (): LinehaulDraft => ({
  name: '', active: true, amount: 0, amountPercentage: 0,
  fromDepotId: null, toDepotId: null, minutes: null, linehaulRunId: null,
  // UC #1115: on for a NEW leg, or every additional item is charged the
  // full linehaul price. Loaded legs keep their stored value (toForm).
  insertToBulk: true, applyDiscount: false, applyAddOnPercentage: true,
  weekDay: [0, 0, 0, 0, 0, 0, 0],
  departureAdvanceDays: null, fromClientAddress: false, dropOffLocationId: null,
  speedId: null,
});

// ─── props ─────────────────────────────────────────────────────────────────

interface Props {
  open: boolean;
  onClose: () => void;
  /** null = create a new group; otherwise editing this group. */
  group: ScheduleGroup | null;
  lookups: ScheduleLookups | null;
  onSaved: (row: ScheduleGroup) => void;
}

/**
 * Full-body schedule GROUP edit modal. A group is (Name, ClientId?)
 * identity holding N day-windows plus template fields shared across
 * days. Field parity with legacy schedulesView.html, but rearranged
 * for the new grouped model.
 *
 * Sections (top to bottom):
 *   * Schedule       - name, speeds, collection/destination depots, active zones
 *   * Collection     - pickup group / speed / drop-off / storage / delivery / discount
 *   * Active Days & Window - 7-row table (one per weekday) with per-day
 *                            Start / End / Cutoff. Unticking = delete on save
 *   * Clients        - multi-select of clients this group applies to
 *   * Postcodes      - individual postcodes bound to this group (on top of the
 *                      postcode-group dropdown default)
 *   * Coverage Polygons - polygons bound to this group
 *   * Linehaul Legs  - unchanged from before
 *   * Delivery       - delivery speed + delivery-zones postcode group
 *   * Notes          - description + auto-book
 */
export function ScheduleEditModal({ open, onClose, group, lookups, onSaved }: Props) {
  const toast = useToast();
  const user = useAuth();
  const isUs = user.isUsTenant;
  // Tenant-aware labels. Modal has several depot / group / postcode
  // references - all switch between NZ (Depot / Postcode Group /
  // Postcode) and US (Location / Zip Group / Zip).
  const depotSingular = depotLabel(isUs, false);
  const groupSingular = postcodeGroupLabel(isUs, false);
  const postcodePlural = postcodePluralLabel(isUs);
  const postcodeSingular = postcodeLabel(isUs, true);
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState<ScheduleGroupUpsertBody>(() => toForm(null));
  const isNew = group === null;

  // Available polygons for the coverage picker. Fetched lazily on first
  // open; the modal caches the result so re-opening doesn't refetch.
  const [polygons, setPolygons] = useState<BulkPolygon[] | null>(null);
  // Perimeter spec 4.5 (Q3): Schedules polygons only, plus the ones this
  // group already uses or has ticked, so an untagged attachment stays
  // visible and is not lost on save (Q2).
  const schedulePolygons = useMemo(
    () => polygons === null ? null
      : polygonsForApp(polygons, 'SCHEDULES', [...(group?.polygonIds ?? []), ...form.polygonIds]),
    [polygons, group?.polygonIds, form.polygonIds]);

  // Local mirror of lookups.linehaulRuns so the nested LinehaulRunModal
  // can mutate it (add / update / delete) without a full lookups refetch.
  // Reset when lookups reloads (schedule editor re-opens with fresh lookups).
  const [linehaulRuns, setLinehaulRuns] = useState<LinehaulRunLookup[]>(lookups?.linehaulRuns ?? []);
  useEffect(() => { setLinehaulRuns(lookups?.linehaulRuns ?? []); }, [lookups?.linehaulRuns]);
  const [runModalOpen, setRunModalOpen] = useState(false);

  useEffect(() => {
    setForm(toForm(group));
  }, [group, open]);

  useEffect(() => {
    if (!open || polygons !== null) return;
    (async () => {
      try {
        const res = await bulkPolygonService.list();
        setPolygons(res.response ?? []);
      } catch (e) { toast.show((e as Error).message, 'error'); }
    })();
  }, [open, polygons, toast]);

  const zoneNumbers = lookups?.zoneNumbers ?? [];
  const zoneActive = useMemo(() => {
    const map = new Map<number, boolean>();
    for (const z of form.zones) map.set(z.zone, z.active ?? false);
    return map;
  }, [form.zones]);

  const toggleZone = (zone: number, active: boolean) => {
    setForm((f) => {
      const others = f.zones.filter((z) => z.zone !== zone);
      return { ...f, zones: [...others, { zone, active }] };
    });
  };

  // ─── day-window helpers ────────────────────────────────────────────
  const dayWindowsByDay = useMemo(() => {
    const map = new Map<number, ScheduleGroupUpsertBody['dayWindows'][number]>();
    for (const w of form.dayWindows) map.set(w.dayOfWeek, w);
    return map;
  }, [form.dayWindows]);

  const setDayActive = (dayOfWeek: number, active: boolean) => {
    setForm((f) => {
      if (!active) {
        return { ...f, dayWindows: f.dayWindows.filter((w) => w.dayOfWeek !== dayOfWeek) };
      }
      if (f.dayWindows.some((w) => w.dayOfWeek === dayOfWeek)) return f;
      return {
        ...f,
        // F11 Phase C (2026-09-24): DayWindow drops cutoffHours in favour
        // of the absolute (cutoffDay, cutoffTime) pair. Legacy modal seeds
        // null-null on new day rows so the backend derives the legacy
        // CutoffHours from the pair on write (0 when both remain null).
        // The legacy schedule editor has no per-day cutoff editor of its
        // own; operators who need a specific cutoff use the Schedules NEW
        // page (schedules-new folder).
        dayWindows: [...f.dayWindows, {
          id: null, dayOfWeek, startTime: '08:00', endTime: '17:00',
          cutoffDay: null, cutoffTime: null,
          pickupWindowEnd: null, pickupTimeMode: null,
        }].sort((a, b) => a.dayOfWeek - b.dayOfWeek),
      };
    });
  };

  const updateDayWindow = (dayOfWeek: number, patch: Partial<DayWindow>) => {
    setForm((f) => ({
      ...f,
      dayWindows: f.dayWindows.map((w) => w.dayOfWeek === dayOfWeek ? { ...w, ...patch } : w),
    }));
  };

  // ─── junction helpers (clients / postcodes / polygons) ─────────────
  // Clients are toggled by CODE (operator-facing). The backend accepts
  // clientCodes on the upsert body and resolves them to ids server-side.
  const toggleClient = (code: string) => setForm((f) => {
    const has = f.clientCodes.includes(code);
    return {
      ...f,
      clientCodes: has ? f.clientCodes.filter((x) => x !== code) : [...f.clientCodes, code].sort(),
    };
  });
  const togglePolygon = (id: number) => setForm((f) => ({
    ...f,
    polygonIds: f.polygonIds.includes(id) ? f.polygonIds.filter((x) => x !== id) : [...f.polygonIds, id].sort((a, b) => a - b),
  }));
  const removePostcode = (p: number) => setForm((f) => ({
    ...f, postcodeIds: f.postcodeIds.filter((x) => x !== p),
  }));
  const [postcodeInput, setPostcodeInput] = useState('');
  const addPostcode = () => {
    const p = Number(postcodeInput.trim());
    if (!Number.isFinite(p) || p <= 0) return;
    setForm((f) => ({
      ...f,
      postcodeIds: f.postcodeIds.includes(p) ? f.postcodeIds : [...f.postcodeIds, p].sort((a, b) => a - b),
    }));
    setPostcodeInput('');
  };

  // Client picker uses ClientMultiPicker (server-side search) - the
  // legacy client-side filter over lookups.clients missed any client
  // whose code fell past the 500-row alphabetical cap.

  // ─── linehaul helpers ──────────────────────────────────────────────
  const addLinehaul = () => setForm((f) => ({ ...f, linehauls: [...f.linehauls, emptyLinehaul()] }));
  const removeLinehaul = (i: number) =>
    setForm((f) => ({ ...f, linehauls: f.linehauls.filter((_, idx) => idx !== i) }));
  const updateLinehaul = (i: number, patch: Partial<LinehaulDraft>) =>
    setForm((f) => ({
      ...f,
      linehauls: f.linehauls.map((l, idx) => (idx === i ? { ...l, ...patch } : l)),
    }));

  const save = async () => {
    const depotIds = [
      form.pickupDepotId,
      form.regionId,
      ...form.linehauls.flatMap((l) => [l.fromClientAddress ? null : l.fromDepotId, l.toDepotId]),
    ];
    if (hasInactiveDepot(lookups?.depots ?? [], depotIds)) { toast.show(INACTIVE_DEPOT_MESSAGE, 'error'); return; }
    const pricingError = firstLinehaulPricingError(form.linehauls);
    if (pricingError) { toast.show(pricingError, 'error'); return; }
    setSaving(true);
    try {
      const res = await scheduleService.upsert(form);
      onSaved(res.response);
      toast.show(isNew ? 'Schedule created' : 'Schedule updated', 'success');
      onClose();
    } catch (e) { toast.show((e as Error).message, 'error'); }
    finally { setSaving(false); }
  };

  if (!open) return null;

  const depots = lookups?.depots ?? [];
  const speeds = lookups?.speeds ?? [];
  const dropOffs = lookups?.dropOffLocations ?? [];
  const postcodeGroups = lookups?.postcodeGroups ?? [];
  const storageStates = lookups?.storageStates ?? [];
  const deliveryStates = lookups?.deliveryStates ?? [];
  const pickupBoxDiscounts = lookups?.pickupBoxDiscounts ?? [];

  return (
    <Modal
      open={open}
      onClose={onClose}
      size="6xl"
      title={isNew ? 'New schedule' : `Edit "${group?.name ?? ''}"`}
      loading={saving}
      loadingMessage={isNew ? 'Creating schedule...' : 'Saving schedule...'}
      footer={
        <Group gap={8} align="stretch" justify="flex-end" wrap="nowrap">
          <Button variant="neutral" onClick={onClose} disabled={saving}>Cancel</Button>
          <Button variant="secondary" data-primary="true" onClick={save} disabled={saving}>
            {saving ? 'Saving...' : (isNew ? 'Create' : 'Save')}
          </Button>
        </Group>
      }
    >
      <Box fz="sm" className={styles.s1}>

        {/* ─── Schedule identity ────────────────────────────────────── */}
        <Section title="Schedule">
          <SimpleGrid cols={{ base: 1, md: 4 }} spacing="sm">
            <Field label="Name" required>
              <TextInput value={form.name} autoFocus
                placeholder="e.g. AKL > WRG Regional Run"
                onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))} />
            </Field>
            <Field label="Schedule Speed (optional)">
              <NativeSelect value={form.parentSpeedId ?? ''}
                onChange={(e) => setForm((f) => ({ ...f, parentSpeedId: e.target.value ? Number(e.target.value) : null }))}>
                <option value="">Choose a speed...</option>
                {speeds.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </NativeSelect>
            </Field>
            <Field label={`Collection ${depotSingular}`}>
              <NativeSelect value={form.pickupDepotId ?? ''}
                onChange={(e) => setForm((f) => ({ ...f, pickupDepotId: e.target.value ? Number(e.target.value) : null }))}>
                <option value="">Collect from Client Address</option>
                {depotOptions(depots, form.pickupDepotId).map((d) => <option key={d.id} value={d.id}>{d.label}</option>)}
              </NativeSelect>
            </Field>
            <Field label={`Destination ${depotSingular}`} required>
              <NativeSelect value={form.regionId || ''}
                onChange={(e) => setForm((f) => ({ ...f, regionId: Number(e.target.value) }))}>
                <option value="">Choose a {depotSingular.toLowerCase()}...</option>
                {depotOptions(depots, form.regionId).map((d) => <option key={d.id} value={d.id}>{d.label}</option>)}
              </NativeSelect>
            </Field>
          </SimpleGrid>

          <Field label="Active Zones">
            <Group gap={8} align="stretch">
              {zoneNumbers.length === 0 && (
                <Text component="span" fs="italic" className={styles.s2}>No zones defined for this tenant.</Text>
              )}
              {zoneNumbers.map((zone) => {
                const checked = zoneActive.get(zone) ?? false;
                return (
                  <label key={zone}
                    className={`${styles.chip} ${styles.chipZone} ${checked ? styles.chipOn : styles.chipOff}`}>
                    <Checkbox size="xs" checked={checked}
                      onChange={(e) => toggleZone(zone, e.target.checked)} />
                    Zone {zone}
                  </label>
                );
              })}
            </Group>
          </Field>
        </Section>

        {/* ─── Collection ───────────────────────────────────────────── */}
        <Section title="Collection">
          <SimpleGrid cols={{ base: 1, md: 4 }} spacing="sm">
            <Field label="Book Collection Job">
              <label className={styles.s3}>
                <Checkbox size="xs" checked={form.bookPickup ?? false}
                  onChange={(e) => setForm((f) => ({ ...f, bookPickup: e.target.checked }))} />
                Enabled
              </label>
            </Field>
            <Field label={`Collection ${groupSingular}`}>
              <NativeSelect value={form.pickupPostcodeGroupId ?? ''}
                onChange={(e) => setForm((f) => ({ ...f, pickupPostcodeGroupId: e.target.value ? Number(e.target.value) : null }))}>
                <option value="">Default Pickup {groupSingular}</option>
                {postcodeGroups
                  .filter((g) => !form.pickupDepotId || g.depotId === form.pickupDepotId)
                  .map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
              </NativeSelect>
            </Field>
            <Field label="Collection Speed">
              <NativeSelect value={form.pickupRatingSpeed ?? ''}
                onChange={(e) => setForm((f) => ({ ...f, pickupRatingSpeed: e.target.value ? Number(e.target.value) : null }))}>
                <option value="">Choose...</option>
                {speeds.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </NativeSelect>
            </Field>
            <Field label="Drop-off Location">
              <NativeSelect value={form.dropOffLocationId ?? ''}
                onChange={(e) => setForm((f) => ({ ...f, dropOffLocationId: e.target.value ? Number(e.target.value) : null }))}>
                <option value="">Choose...</option>
                {dropOffs
                  .filter((d) => !form.pickupDepotId || d.depotId === form.pickupDepotId)
                  .map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
              </NativeSelect>
            </Field>
          </SimpleGrid>

          <SimpleGrid cols={{ base: 1, md: 4 }} spacing="sm">
            <Field label="Apply Pickup Cutoff">
              <label className={styles.s3}>
                <Checkbox size="xs" checked={form.applyPickupCutoff ?? false}
                  onChange={(e) => setForm((f) => ({ ...f, applyPickupCutoff: e.target.checked }))} />
                Enabled
              </label>
            </Field>
            <Field label="Pickup Minutes">
              <TextInput type="number" value={form.pickupCutoff ?? ''}
                onChange={(e) => setForm((f) => ({ ...f, pickupCutoff: e.target.value ? Number(e.target.value) : null }))} />
            </Field>
            <Field label="Storage State">
              <NativeSelect value={form.storageState ?? ''}
                onChange={(e) => setForm((f) => ({ ...f, storageState: e.target.value ? Number(e.target.value) : null }))}>
                <option value="">Choose...</option>
                {storageStates.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
              </NativeSelect>
            </Field>
            <Field label="Delivery State">
              <NativeSelect value={form.deliveryState ?? ''}
                onChange={(e) => setForm((f) => ({ ...f, deliveryState: e.target.value ? Number(e.target.value) : null }))}>
                <option value="">Choose...</option>
                {deliveryStates.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
              </NativeSelect>
            </Field>
          </SimpleGrid>

          <SimpleGrid cols={{ base: 1, md: 4 }} spacing="sm">
            <Field label="Collection Box Discount">
              <NativeSelect value={form.pickupBoxDiscount ?? ''}
                onChange={(e) => setForm((f) => ({ ...f, pickupBoxDiscount: e.target.value ? Number(e.target.value) : null }))}>
                <option value="">Choose...</option>
                {pickupBoxDiscounts.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
              </NativeSelect>
            </Field>
          </SimpleGrid>
        </Section>

        {/* ─── Active Days & Window (per-day times) ─────────────────── */}
        <Section title="Active Days & Window">
          <Box mb={8} className={styles.s2}>
            Each active day carries its own start time, end time, and cutoff.
            Untick a day to remove that window on save.
          </Box>
          <Box bdrs="sm" bd="1px solid var(--dd-outline-variant)" className={styles.s4}>
            <Table className={styles.s5}>
              <Table.Thead className={styles.s6}>
                <Table.Tr className={styles.s7}>
                  <Table.Th className={styles.s8}>Active</Table.Th>
                  <Table.Th className={styles.s9}>Day</Table.Th>
                  <Table.Th className={styles.s10}>Start Time</Table.Th>
                  <Table.Th className={styles.s10}>End Time</Table.Th>
                  <Table.Th className={styles.s10}>Cutoff Hours</Table.Th>
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {DAY_LABELS_LONG.map((label, i) => {
                  const dayOfWeek = i + 1; // 1=Mon..7=Sun
                  const window = dayWindowsByDay.get(dayOfWeek);
                  const active = !!window;
                  return (
                    <Table.Tr key={dayOfWeek} className={`${styles.dayRow} ${active ? '' : styles.dayRowOff}`}>
                      <Table.Td className={styles.s10}>
                        <Checkbox size="xs" checked={active}
                          onChange={(e) => setDayActive(dayOfWeek, e.target.checked)} />
                      </Table.Td>
                      <Table.Td className={styles.s11}>{label}</Table.Td>
                      <Table.Td className={styles.s10}>
                        <TextInput type="time" value={window?.startTime ?? ''}
                          disabled={!active}
                          onChange={(e) => updateDayWindow(dayOfWeek, { startTime: e.target.value })} />
                      </Table.Td>
                      <Table.Td className={styles.s10}>
                        <TextInput type="time" value={window?.endTime ?? ''}
                          disabled={!active}
                          onChange={(e) => updateDayWindow(dayOfWeek, { endTime: e.target.value })} />
                      </Table.Td>
                      {/* F11 Phase C (2026-09-24): legacy modal renders a
                          read-only summary of the absolute cutoff pair.
                          Full pair editing lives on the Schedules NEW
                          modal. Legacy operators who need to change a
                          cutoff jump to schedules-new. */}
                      <Table.Td className={styles.s12}>
                        {active
                          ? (window?.cutoffDay != null || window?.cutoffTime != null)
                            ? `${window?.cutoffDay != null ? DAY_LABELS_LONG[(window.cutoffDay - 1 + 7) % 7] : '-'} ${window?.cutoffTime ?? ''}`
                            : '-'
                          : ''}
                      </Table.Td>
                    </Table.Tr>
                  );
                })}
              </Table.Tbody>
            </Table>
          </Box>
        </Section>

        {/* ─── Clients (multi-select, server-side search) ───────────── */}
        <Section title="Clients">
          <Box mb={8} className={styles.s2}>
            Which clients this schedule applies to. Empty = default schedule (applies to any client without a client-specific override).
            Type to search - matches on client code OR name.
          </Box>
          <ClientMultiPicker
            selectedCodes={new Set(form.clientCodes)}
            onToggle={toggleClient}
            initialList={lookups?.clients}
          />
        </Section>

        {/* ─── Individual postcode / zip bindings ───────────────────── */}
        <Section title={postcodePlural}>
          <Box mb={8} className={styles.s2}>
            Individual {postcodePlural.toLowerCase()} bound to this schedule (on top of the {groupSingular.toLowerCase()} dropdown above). Resolver union: schedule covers a {postcodeSingular.toLowerCase()} if it's in the bound group OR in this list.
          </Box>
          <Group gap={8} wrap="nowrap" mb={8}>
            <TextInput
              type="number"
              value={postcodeInput}
              onChange={(e) => setPostcodeInput(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && (e.preventDefault(), addPostcode())}
              placeholder={`Add ${postcodeSingular.toLowerCase()}...`}
              w={160}
            />
            <Button variant="neutral" size="sm" onClick={addPostcode}>Add</Button>
          </Group>
          {form.postcodeIds.length === 0 && (
            <Box fs="italic" className={styles.s2}>
              No individual {postcodePlural.toLowerCase()} bound.
            </Box>
          )}
          <Group gap={4} align="stretch">
            {form.postcodeIds.map((p) => (
              <Text key={p} component="span" display="inline-flex" px={6} py={2} fw={500} className={styles.s13}>
                {String(p).padStart(4, '0')}
                <ActionIcon variant="subtle" color="gray" size="xs" type="button" aria-label={`Remove ${p}`} onClick={() => removePostcode(p)}>x</ActionIcon>
              </Text>
            ))}
          </Group>
        </Section>

        {/* ─── Coverage Polygons (map + picker) ─────────────────────── */}
        <Section title="Coverage Polygons">
          <Box mb={8} className={styles.s2}>
            Bind coverage polygons to this schedule. Click on the map to bind or unbind, or use the checkbox list on the right. Draw a new polygon inline, or open the full toolkit in <a href="/polygon-builder" target="_blank" rel="noopener noreferrer" className={styles.s14}>Polygon Builder</a>.
          </Box>
          <SimpleGrid cols={1} spacing="sm" className={styles.s15}>
            <div>
              {polygons === null ? (
                <LoadingState>Loading polygons...</LoadingState>
              ) : (
                <ScheduleCoverageMap
                  polygons={schedulePolygons ?? []}
                  selectedIds={form.polygonIds}
                  onToggle={togglePolygon}
                  boundPostcodes={form.postcodeIds}
                  activeZones={form.zones.filter((z) => z.active === true).map((z) => z.zone)}
                  destinationDepotId={form.regionId || null}
                  isUsTenant={isUs}
                  googleMapsKey={user.googleMapsKey}
                />
              )}
            </div>
            <Box bdrs="sm" bd="1px solid var(--dd-outline-variant)" className={styles.s16}>
              {schedulePolygons?.length === 0 && (
                <Box p="sm" fs="italic" className={styles.s2}>No polygons available to Schedules.</Box>
              )}
              {schedulePolygons?.map((p) => {
                const checked = form.polygonIds.includes(p.polygonId);
                return (
                  <label key={p.polygonId}
                    className={`${styles.row} ${checked ? styles.rowOn : ''}`}>
                    <Checkbox size="xs" checked={checked}
                      onChange={() => togglePolygon(p.polygonId)} />
                    <Text component="span" fz="xs" fw={500} flex={1}>{p.name}</Text>
                    <Text component="span" className={styles.s17}>{p.attachedRouteCount} route{p.attachedRouteCount === 1 ? '' : 's'}</Text>
                  </label>
                );
              })}
            </Box>
          </SimpleGrid>
        </Section>

        {/* ─── Linehauls ────────────────────────────────────────────── */}
        <Section
          title="Linehaul Legs"
          right={<Button variant="neutral" size="sm" onClick={addLinehaul}>+ Add Leg</Button>}
        >
          {form.linehauls.length === 0 && (
            <Box fs="italic" className={styles.s2}>No linehaul legs configured.</Box>
          )}
          {form.linehauls.map((l, i) => (
            // UC #1115 Part B 2: job creation prices legs at the delivery speed.
            <WithLinehaulTabPricing key={i} linehaulRunId={l.linehaulRunId ?? null} scheduleId={form.scheduleId ?? null}
              // UC #1115 F2: any client can book an all-clients schedule (absent = true, and this
              // modal creates default schedules), so check the generic rows only.
              clientIds={group?.isDefault !== false ? [] : form.clientIds} speedId={form.speedId ?? null}>
              {(fromTab) => (
                <Box bdrs="sm" bd="1px solid var(--dd-outline-variant)" p="sm" mb={8} className={styles.s18}>
                  <SimpleGrid cols={{ base: 1, md: 6 }} spacing={8} className={styles.s19}>
                    <Field label="Name" required>
                      <TextInput value={l.name ?? ''}
                        onChange={(e) => updateLinehaul(i, { name: e.target.value })} />
                    </Field>
                    <Field label="Active">
                      <label className={styles.s3}>
                        <Checkbox size="xs" checked={l.active ?? false}
                          onChange={(e) => updateLinehaul(i, { active: e.target.checked })} />
                      </label>
                    </Field>
                    <Field label="Amount">
                      <TextInput type="number" value={l.amount ?? ''} readOnly={fromTab}
                        onChange={fromTab ? undefined : (e) => updateLinehaul(i, { amount: e.target.value ? Number(e.target.value) : null })} />
                      {fromTab && (
                        <LinehaulTabLink label={LINEHAUL_LABELS.amountFromLinehaulTab} runId={l.linehaulRunId}
                          runName={linehaulRuns.find((r) => r.id === l.linehaulRunId)?.runName ?? null}
                          clientIds={group?.isDefault !== false ? [] : form.clientIds} className={styles.s17} />
                      )}
                    </Field>
                    {/* Hidden when the Linehaul tab prices the leg, unless the stored value would fail the save. */}
                    {(!fromTab || zonePercentError(l.amountPercentage) != null) && (
                      <Field label={LINEHAUL_LABELS.amountPercentage}>
                        <TextInput type="number" step="0.01" min={0} max={ZONE_PERCENT_MAX}
                          aria-label={LINEHAUL_LABELS.amountPercentage} value={l.amountPercentage ?? ''}
                          onChange={(e) => updateLinehaul(i, { amountPercentage: e.target.value ? Number(e.target.value) : null })} />
                      </Field>
                    )}
                    <Field label="Minutes">
                      <TextInput type="number" value={l.minutes ?? ''}
                        onChange={(e) => updateLinehaul(i, { minutes: e.target.value ? Number(e.target.value) : null })} />
                    </Field>
                    <Group gap={0} align="stretch" justify="flex-end" wrap="nowrap">
                      <Button variant="danger" size="sm" onClick={() => removeLinehaul(i)}>Remove</Button>
                    </Group>
                  </SimpleGrid>
                  <Box className={styles.s20}>
                    {!fromTab && (
                      <Box className={styles.s21}>
                        {LINEHAUL_LABELS.amountPercentage}: {LINEHAUL_LABELS.amountPercentageHelp}
                      </Box>
                    )}
                    {zonePercentError(l.amountPercentage) && (
                      <Box c="red" role="alert">{zonePercentError(l.amountPercentage)}</Box>
                    )}
                    {!fromTab && bothChargedWarning(l.amount, l.amountPercentage) && (
                      <Box c="orange">{bothChargedWarning(l.amount, l.amountPercentage)}</Box>
                    )}
                  </Box>
                  <SimpleGrid cols={{ base: 1, md: 4 }} spacing={8}>
                    <Field label="From Depot">
                      <NativeSelect value={l.fromDepotId ?? ''}
                        disabled={l.fromClientAddress === true}
                        onChange={(e) => updateLinehaul(i, { fromDepotId: e.target.value ? Number(e.target.value) : null })}>
                        <option value="">From Depot *</option>
                        {depotOptions(depots, l.fromDepotId).map((d) => <option key={d.id} value={d.id}>{d.label}</option>)}
                      </NativeSelect>
                    </Field>
                    <Field label="To Depot">
                      <NativeSelect value={l.toDepotId ?? ''}
                        onChange={(e) => updateLinehaul(i, { toDepotId: e.target.value ? Number(e.target.value) : null })}>
                        <option value="">To Depot *</option>
                        {depotOptions(depots, l.toDepotId).map((d) => <option key={d.id} value={d.id}>{d.label}</option>)}
                      </NativeSelect>
                    </Field>
                    <Field
                      label="Run"
                      rightAdornment={
                        <Button variant="ghost" size="sm"
                          type="button"
                          onClick={() => setRunModalOpen(true)}
                          title="Manage linehaul runs"
                        >
                          Edit
                        </Button>
                      }
                    >
                      <NativeSelect value={l.linehaulRunId ?? ''}
                        onChange={(e) => updateLinehaul(i, { linehaulRunId: e.target.value ? Number(e.target.value) : null })}>
                        <option value="">Choose a Run</option>
                        {linehaulRuns.map((r) => <option key={r.id} value={r.id}>{r.runName}</option>)}
                      </NativeSelect>
                    </Field>
                    <Field label="Drop-off Location">
                      <NativeSelect value={l.dropOffLocationId ?? ''}
                        onChange={(e) => updateLinehaul(i, { dropOffLocationId: e.target.value ? Number(e.target.value) : null })}>
                        <option value="">Choose...</option>
                        {dropOffs.filter((d) => !l.toDepotId || d.depotId === l.toDepotId).map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
                      </NativeSelect>
                    </Field>
                  </SimpleGrid>
                  <div>
                    <Box fw={600} mb={4} className={styles.s2}>Active Linehaul Days</Box>
                    <Group gap={6} align="stretch">
                      {DAY_LABELS_LONG.map((day, di) => {
                        const on = l.weekDay[di] === 1;
                        return (
                          <label key={day}
                            className={`${styles.chip} ${styles.chipDay} ${on ? styles.chipOn : styles.chipOff}`}>
                            <Checkbox size="xs" checked={on}
                              onChange={(e) => {
                                const wd = [...l.weekDay];
                                wd[di] = e.target.checked ? 1 : 0;
                                updateLinehaul(i, { weekDay: wd });
                              }} />
                            {day}
                          </label>
                        );
                      })}
                    </Group>
                  </div>
                  <SimpleGrid cols={{ base: 1, md: 4 }} spacing="sm">
                    <Field label="Departure Advance Days">
                      <TextInput type="number" value={l.departureAdvanceDays ?? ''}
                        onChange={(e) => updateLinehaul(i, { departureAdvanceDays: e.target.value ? Number(e.target.value) : null })} />
                    </Field>
                    <label className={styles.s22}>
                      <Checkbox size="xs" checked={l.fromClientAddress ?? false}
                        onChange={(e) => updateLinehaul(i, { fromClientAddress: e.target.checked })} />
                      Book From Client Address
                    </label>
                    <label className={styles.s22}>
                      <Checkbox size="xs" checked={l.insertToBulk ?? false}
                        onChange={(e) => updateLinehaul(i, { insertToBulk: e.target.checked })} />
                      Insert To Bulk
                    </label>
                    <Stack gap={4} mt="md">
                      <label className={styles.s23}>
                        <Checkbox size="xs" checked={l.applyDiscount ?? false}
                          aria-describedby={`lh-${i}-discount-help`}
                          onChange={(e) => updateLinehaul(i, { applyDiscount: e.target.checked })} />
                        {LINEHAUL_LABELS.applyDiscount}
                      </label>
                      <Box id={`lh-${i}-discount-help`} pl="lg" className={styles.s17}>{LINEHAUL_LABELS.applyDiscountHelp}</Box>
                      <label className={styles.s23}>
                        <Checkbox size="xs" checked={l.applyAddOnPercentage ?? false}
                          aria-describedby={`lh-${i}-addon-help`}
                          onChange={(e) => updateLinehaul(i, { applyAddOnPercentage: e.target.checked })} />
                        {LINEHAUL_LABELS.applyAddOnPercentage}
                      </label>
                      <Box id={`lh-${i}-addon-help`} pl="lg" className={styles.s17}>{LINEHAUL_LABELS.applyAddOnPercentageHelp}</Box>
                      <label className={styles.s23}>
                        <Checkbox size="xs" checked={l.chargePerConsignment ?? false}
                          onChange={(e) => updateLinehaul(i, { chargePerConsignment: e.target.checked })} />
                        Cartons once
                      </label>
                    </Stack>
                  </SimpleGrid>
                </Box>
              )}
            </WithLinehaulTabPricing>
          ))}
        </Section>

        {/* ─── Delivery ─────────────────────────────────────────────── */}
        <Section title="Delivery">
          <SimpleGrid cols={{ base: 1, md: 2 }} spacing="sm">
            <Field label="Delivery Speed">
              <NativeSelect value={form.speedId ?? ''}
                onChange={(e) => setForm((f) => ({ ...f, speedId: e.target.value ? Number(e.target.value) : null }))}>
                <option value="">Choose a speed...</option>
                {speeds.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </NativeSelect>
            </Field>
            <Field label={`Delivery Zones (${groupSingular})`}>
              <NativeSelect value={form.postcodeGroupId ?? ''}
                onChange={(e) => setForm((f) => ({ ...f, postcodeGroupId: e.target.value ? Number(e.target.value) : null }))}>
                <option value="">Default {groupSingular}</option>
                {postcodeGroups
                  .filter((g) => !form.regionId || g.depotId === form.regionId)
                  .map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
              </NativeSelect>
            </Field>
          </SimpleGrid>
        </Section>

        {/* ─── Notes + Auto Book ────────────────────────────────────── */}
        <Section title="Notes">
          <Field label="Description">
            <Textarea value={form.description ?? ''} maxLength={500}
              onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))} />
          </Field>
          <label className={styles.s24}>
            <Checkbox size="xs" checked={form.autoBook ?? false}
              onChange={(e) => setForm((f) => ({ ...f, autoBook: e.target.checked }))} />
            Auto Book
          </label>
        </Section>
      </Box>

      {/* Nested Linehaul Runs manager, opened from the "Edit" chip next to
          the Run dropdown in each linehaul leg. Parity with the legacy
          .linehaulRun-modal in ClientManager schedulesView.html. */}
      <LinehaulRunModal
        open={runModalOpen}
        onClose={() => setRunModalOpen(false)}
        runs={linehaulRuns}
        depots={depots}
        couriers={lookups?.couriers ?? []}
        onRunsChanged={setLinehaulRuns}
      />
    </Modal>
  );
}

// ─── shared bits ────────────────────────────────────────────────────────


function Field({ label, required, children, rightAdornment }: {
  label: string; required?: boolean; children: React.ReactNode; rightAdornment?: React.ReactNode;
}) {
  return (
    <div>
      <Group gap={0} justify="space-between" wrap="nowrap" mb={2}>
        <Box fw={600} className={styles.s2}>
          {label}{required && <Text component="span" className={styles.s25}> *</Text>}
        </Box>
        {rightAdornment}
      </Group>
      {children}
    </div>
  );
}

function Section({ title, right, children }: { title: string; right?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className={styles.s26}>
      <Group gap={0} justify="space-between" wrap="nowrap">
        <h4 className={styles.s27}>{title}</h4>
        {right}
      </Group>
      {children}
    </section>
  );
}

function toForm(g: ScheduleGroup | null): ScheduleGroupUpsertBody {
  if (!g) {
    return {
      scheduleId: null,
      name: '', description: '', regionId: 0, pickupDepotId: null,
      speedId: null, parentSpeedId: null,
      autoBook: false, bookPickup: false, applyPickupCutoff: false, pickupCutoff: null,
      postcodeGroupId: null, pickupPostcodeGroupId: null, pickupRatingSpeed: null,
      storageState: null, deliveryState: null, pickupBoxDiscount: null,
      dropOffLocationId: null,
      dayWindows: [], zones: [], linehauls: [],
      clientIds: [], clientCodes: [], postcodeIds: [], polygonIds: [],
    };
  }
  return {
    scheduleId: g.scheduleId,
    name: g.name ?? '',
    description: g.description,
    regionId: g.regionId,
    pickupDepotId: g.pickupDepotId,
    // Not editable here, but the server resets each one when it is missing
    // (active on, display text cleared, origin back to depot), so pass the
    // loaded values back unchanged.
    isActive: g.isActive,
    displayName: g.displayName,
    displayDescription: g.displayDescription,
    originType: g.originType,
    originRegionId: g.originRegionId,
    speedId: g.speedId,
    parentSpeedId: g.parentSpeedId,
    autoBook: g.autoBook,
    bookPickup: g.bookPickup,
    applyPickupCutoff: g.applyPickupCutoff,
    pickupCutoff: g.pickupCutoff,
    postcodeGroupId: g.postcodeGroupId,
    pickupPostcodeGroupId: g.pickupPostcodeGroupId,
    pickupRatingSpeed: g.pickupRatingSpeed,
    storageState: g.storageState,
    deliveryState: g.deliveryState,
    pickupBoxDiscount: g.pickupBoxDiscount,
    dropOffLocationId: g.dropOffLocationId,
    dayWindows: g.dayWindows.map((w) => ({
      // F11 Phase C (2026-09-24): pass the absolute cutoff pair through
      // verbatim - the legacy modal does not surface an editor for these
      // but must forward the seeded values on save so the backend does
      // not clobber them.
      id: w.id, dayOfWeek: w.dayOfWeek, startTime: w.startTime, endTime: w.endTime,
      cutoffDay: w.cutoffDay, cutoffTime: w.cutoffTime,
      // Spec 2026-12-09 M6: same reason. This editor has no collection end or
      // pickup time mode field, and the server clears both when they are
      // missing from the request.
      pickupWindowEnd: w.pickupWindowEnd ?? null, pickupTimeMode: w.pickupTimeMode ?? null,
    })),
    zones: g.zones.map((z) => ({ zone: z.zone, active: z.active })),
    linehauls: g.linehauls.map((l) => ({
      name: l.name, active: l.active, amount: l.amount, amountPercentage: l.amountPercentage,
      fromDepotId: l.fromDepotId, toDepotId: l.toDepotId, minutes: l.minutes,
      linehaulRunId: l.linehaulRunId, insertToBulk: l.insertToBulk,
      applyDiscount: l.applyDiscount, applyAddOnPercentage: l.applyAddOnPercentage,
      weekDay: l.weekDay, departureAdvanceDays: l.departureAdvanceDays,
      fromClientAddress: l.fromClientAddress, dropOffLocationId: l.dropOffLocationId,
      speedId: l.speedId,
      chargePerConsignment: l.chargePerConsignment ?? false,
    })),
    // On write we prefer clientCodes (operator-facing). Ids kept for
    // internal consistency but the picker toggles by code.
    clientIds: [...g.clientIds],
    clientCodes: [...g.clientCodes],
    postcodeIds: [...g.postcodeIds],
    polygonIds: [...g.polygonIds],
  };
}
