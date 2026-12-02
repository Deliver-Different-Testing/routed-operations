import { useEffect, useMemo, useState } from 'react';
import { useAuth } from '../../context/AuthContext';
import { useConfirm } from '../../context/ConfirmContext';
import { postcodeLabel } from '../../lib/tenantLabels';
import { withApp } from '../../lib/polygonFilters';
import { PolygonUsedByToggles, confirmPerimeterChange } from '../polygon/PolygonUsedBy';
import { DAYS_OF_WEEK } from './constants';
import { polygonCentroid } from './geometry';
import { Button } from '../common/Button';
import { Modal } from '../common/Modal';
import { NativeSelect, TextInput, Group, Box, Text, SimpleGrid } from '@mantine/core';
import { recurringRouteService, type ZipcodeLookup, type ScheduleLookup, type AssignableTargets, type AssignableTarget } from '../../services/recurringRouteService';
import { bulkPolygonService, savedZipsToastTrailer, type BulkPolygon, type PolygonAppCode, type PolygonPoint } from '../../services/bulkPolygonService';
import { useToast } from '../../context/ToastContext';
import type { LatLng } from './types';
import classes from './SaveModals.module.css';

// ─── SaveNewPolygonModal ────────────────────────────────────────────────

export interface SaveNewPolygonProps {
  // 2026-08-06: widened from single ring (vertices: LatLng[]) to multi-
  // ring (rings: LatLng[][]) so pending-mode boolean ops (Cut / Split
  // producing multiple pieces) round-trip through save with every piece
  // intact. Fresh single-drag polygons come in as [oneRing].
  rings: LatLng[][];
  /** Existing layer names, offered as suggestions. */
  layers?: string[];
  onCancel: () => void;
  onCreated: (created: BulkPolygon) => void;
}

/** Remembers the last layer typed in this browser so a run of shapes for
 *  the same layer does not need it retyped. */
export const LAST_LAYER_KEY = 'polygonBuilder.lastLayer';

export function SaveNewPolygonModal({ rings, layers = [], onCancel, onCreated }: SaveNewPolygonProps) {
  const toast = useToast();
  const askConfirm = useConfirm();
  const [name, setName] = useState('');
  // Used by (perimeter spec 4.3 / 4.4): a new drawing defaults to Schedules;
  // the operator can change it before saving.
  const [apps, setApps] = useState<PolygonAppCode[]>(['SCHEDULES']);
  const toggleApp = async (app: PolygonAppCode, on: boolean) => {
    if (app === 'PERIMETER' && !(await confirmPerimeterChange(askConfirm))) return;
    setApps((prev) => withApp(prev, app, on));
  };
  const [layer, setLayer] = useState(() => {
    try { return window.localStorage.getItem(LAST_LAYER_KEY) ?? ''; } catch { return ''; }
  });
  const [saving, setSaving] = useState(false);
  const totalVerts = rings.reduce((n, r) => n + r.length, 0);

  const commit = async () => {
    const trimmed = name.trim();
    if (!trimmed) { toast.show('Coverage polygon name is required.', 'error'); return; }
    setSaving(true);
    try {
      const points: PolygonPoint[] = [];
      rings.forEach((ring, ringIndex) => {
        ring.forEach((pt, orderIndex) => {
          points.push({ ringIndex, orderIndex, lat: pt.lat, lng: pt.lng });
        });
      });
      // Centroid is stamped off ring 0 - matches the single-outer-ring
      // convention used by saved polygons + edit-mode commitShape.
      const centroid = polygonCentroid(rings[0]);
      const layerTrimmed = layer.trim();
      const res = await bulkPolygonService.create({
        name: trimmed,
        centroidLatitude: centroid.lat, centroidLongitude: centroid.lng,
        points,
        sourceType: 0,
        sourceCode: null,
        layer: layerTrimmed.length === 0 ? null : layerTrimmed,
        apps,
      });
      try { window.localStorage.setItem(LAST_LAYER_KEY, layerTrimmed); } catch { /* preference only */ }
      onCreated(res.response);
      const zipTrailer = savedZipsToastTrailer(res.response);
      toast.show(`Coverage polygon "${trimmed}" saved.${zipTrailer}`, 'success');
    } catch (e) { toast.show((e as Error).message, 'error'); }
    finally { setSaving(false); }
  };

  return (
    <Modal open={true} onClose={onCancel} title="Save coverage polygon"
      footer={
        <Group gap={8} align="stretch" justify="flex-end" wrap="nowrap">
          <Button variant="neutral" onClick={onCancel}>Cancel</Button>
          <Button variant="secondary" data-primary="true" onClick={commit} disabled={saving || !name.trim()}>
            {saving ? 'Saving...' : `Save (${totalVerts} vertices)`}
          </Button>
        </Group>
      }>
      <Box fz="sm" className={classes.c1}>
        <TextInput size="sm" label="Name" value={name} onChange={(e) => setName(e.target.value)}
          autoFocus placeholder="e.g. Zimmer AM Med Auckland" />
        <div>
          <TextInput size="sm" label="Layer (optional)" list="pb-save-layer-names" value={layer}
            onChange={(e) => setLayer(e.target.value)}
            placeholder="e.g. AD. Groups the sidebar and the Layer filter." />
          <datalist id="pb-save-layer-names">
            {layers.map((l) => <option key={l} value={l} />)}
          </datalist>
        </div>
        <PolygonUsedByToggles apps={apps} onToggle={(app, on) => { void toggleApp(app, on); }} />
        <Text component="p" fs="italic" className={classes.c2}>
          The shape is saved to tblBulkRunPolygon and can be attached to one or more Routes later.
          Bookings whose pickup falls inside this shape will auto-assign to those Routes via the
          prebook geometry fallback.
        </Text>
      </Box>
    </Modal>
  );
}

// ─── SaveAsRouteModal ───────────────────────────────────────────────────

export interface SaveAsRouteProps {
  zipSelection: ZipcodeLookup[];
  polygonSelection: BulkPolygon[];
  onClose: () => void;
  onSaved: () => void;
}

export function SaveAsRouteModal({ zipSelection, polygonSelection, onClose, onSaved }: SaveAsRouteProps) {
  const toast = useToast();
  const user = useAuth();
  const zipShortLower = postcodeLabel(user.isUsTenant, true).toLowerCase();
  const zipLongLower = postcodeLabel(user.isUsTenant, false).toLowerCase();
  const isPolygon = polygonSelection.length > 0;
  const [name, setName] = useState('');
  const [area, setArea] = useState('');
  const [scheduleId, setScheduleId] = useState<number | null>(null);
  const [targetType, setTargetType] = useState<number | null>(null);
  const [targetId, setTargetId] = useState<number | null>(null);
  const [schedules, setSchedules] = useState<ScheduleLookup[]>([]);
  const [targets, setTargets] = useState<AssignableTargets | null>(null);
  const [saving, setSaving] = useState(false);
  // Save-as-route is a quick path from Polygon Builder that supports a
  // single schedule pick; wrapped into a 1-element scheduleIds list at
  // commit time. Multi-schedule editing lives on the ScheduledRoutes page.

  useEffect(() => {
    void (async () => {
      try {
        const [t, s] = await Promise.all([
          recurringRouteService.getAssignableTargets(),
          recurringRouteService.getSchedules(),
        ]);
        setTargets(t.response);
        setSchedules(s.response);
      } catch (e) { toast.show((e as Error).message, 'error'); }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const options = useMemo<AssignableTarget[]>(() => {
    if (!targets) return [];
    return targetType === 1 ? targets.couriers
      : targetType === 2 ? targets.agents
      : targetType === 3 ? targets.nps
      : [];
  }, [targets, targetType]);

  const commit = async () => {
    if (!name.trim()) { toast.show('Route name is required', 'error'); return; }
    setSaving(true);
    try {
      await recurringRouteService.create({
        name: name.trim(),
        area: area.trim(),
        defaultTargetType: targetType,
        defaultTargetId: targetType ? targetId : null,
        scheduleIds: scheduleId != null ? [scheduleId] : [],
        active: true,
        zipPolygonIds: zipSelection.map((z) => z.zipPolygonId),
        bulkPolygonIds: polygonSelection.map((p) => p.polygonId),
      });
      onSaved();
    } catch (e) { toast.show((e as Error).message, 'error'); }
    finally { setSaving(false); }
  };

  const count = isPolygon ? polygonSelection.length : zipSelection.length;
  const noun = isPolygon ? 'coverage polygon' : zipShortLower;

  return (
    <Modal open={true} onClose={onClose} title={`Save ${isPolygon ? 'coverage polygons' : 'zip selection'} as recurring route`}
      footer={
        <Group gap={8} align="stretch" justify="flex-end" wrap="nowrap">
          <Button variant="neutral" onClick={onClose}>Cancel</Button>
          <Button variant="secondary" data-primary="true" onClick={commit} disabled={saving || !name.trim()}>
            {saving ? 'Saving...' : `Create with ${count} ${noun}${count === 1 ? '' : 's'}`}
          </Button>
        </Group>
      }>
      <Box fz="sm" className={classes.c1}>
        <TextInput size="sm" label="Name" value={name} onChange={(e) => setName(e.target.value)}
          autoFocus placeholder="e.g. Central Valley Pick up Route" />
        <TextInput size="sm" label="Area / description" value={area} onChange={(e) => setArea(e.target.value)}
          placeholder="e.g. NeoGenomics Stockton / Modesto / Turlock evening wave" />
        <NativeSelect size="sm" label="Schedule (optional)" value={scheduleId ?? ''}
          onChange={(e) => setScheduleId(e.target.value ? Number(e.target.value) : null)}>
            <option value="">- No schedule -</option>
            {schedules.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name} - {s.startTime}-{s.endTime}
                {s.days.length > 0 && ` (${s.days.map((d) => DAYS_OF_WEEK[d - 1] ?? d).join(',')})`}
              </option>
            ))}
        </NativeSelect>
        <SimpleGrid cols={2} spacing={8}>
          <NativeSelect size="sm" label="Default target type" value={targetType ?? ''}
            onChange={(e) => { setTargetType(e.target.value ? Number(e.target.value) : null); setTargetId(null); }}>
            <option value="">- None -</option>
            <option value="1">Courier</option>
            <option value="2">Agent</option>
            <option value="3">Network Partner</option>
          </NativeSelect>
          <NativeSelect size="sm" label="Default target" value={targetId ?? ''}
            onChange={(e) => setTargetId(e.target.value ? Number(e.target.value) : null)}
            disabled={!targetType}>
            <option value="">- Pick target -</option>
            {options.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </NativeSelect>
        </SimpleGrid>
        <Box bd="1px solid var(--dd-outline-variant)" bdrs="sm" p={8} fz="xs" className={classes.c3}>
          <Box fw={500} mb={4}>
            {isPolygon ? `${polygonSelection.length} coverage polygon(s)` : `${zipSelection.length} ${zipLongLower}s`} will be attached:
          </Box>
          <Group gap={4} align="stretch">
            {isPolygon
              ? polygonSelection.map((p) => (
                  <Text key={p.polygonId} component="span" px={8} py={2} bdrs="sm" bg="var(--mantine-color-orange-light)" className={classes.c4}>
                    {p.name}
                  </Text>))
              : zipSelection.map((z) => (
                  <Text key={z.zipPolygonId} component="span" px={8} py={2} bdrs="sm" className={classes.c5}>
                    {z.zip}
                  </Text>))}
          </Group>
        </Box>
      </Box>
    </Modal>
  );
}
