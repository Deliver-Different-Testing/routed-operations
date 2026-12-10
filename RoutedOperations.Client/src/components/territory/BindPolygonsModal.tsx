import { useCallback, useEffect, useMemo, useState } from 'react';
import { LoadingState } from '../common/LoadingState';
import { Modal } from '../common/Modal';
import { Button } from '../common/Button';
import { useToast } from '../../context/ToastContext';
import { bulkPolygonService, type BulkPolygon, type PolygonAppCode } from '../../services/bulkPolygonService';
import { polygonsForApp } from '../../lib/polygonAppFilter';
import { territoryService } from '../../services/territoryService';
import { Checkbox, NativeSelect, TextInput, Group, Box, Text } from '@mantine/core';
import classes from './BindPolygonsModal.module.css';
type Target =
  | { kind: 'zoneName'; id: number; label: string }
  | { kind: 'postcodeGroup'; id: number; label: string };

interface Props {
  open: boolean;
  onClose: () => void;
  target: Target;
}

/**
 * Attach existing coverage shapes to a ZoneName (US, or the rating zones of
 * NZ/AU) or to a zone of a postcode group. Drawing new shapes still happens in Polygon Builder; operators attach
 * them here.
 *
 * The two axes are not the same shape of thing and the UI says so.
 *
 *  * A US ZoneName binding is one column on the shape, so it is a checkbox and
 *    a shape can carry only one.
 *  * Group membership is a row per (group, shape) carrying the zone number it
 *    joined, so it is a zone dropdown. The same shape can be Zone 4 in
 *    Auckland's group and Zone 2 in a client's group at once, which is why
 *    picking a zone here never removes it from another group.
 *
 * The zone list is the group's own zones, matching how Polygon Builder places
 * a shape. The server refuses a zone when the shape shares area with a shape
 * already in a different zone of the same group (touching is fine), naming
 * it, its zone and the overlap size, and that wording is shown verbatim
 * rather than being reworded here.
 *
 * Perimeter spec 4.5: the list is filtered by app. A zone group's zones are
 * the Schedules axis (SCHEDULES, Q3); a ZoneName is zone rating
 * (ZONE_RATING). A shape already bound to this target is listed whatever its
 * tags (Q2) and stays listed for the life of the modal, so unbinding it does
 * not make the row vanish. Binding a shape tags it on the server (Q1).
 */
export function BindPolygonsModal({ open, onClose, target }: Props) {
  const toast = useToast();
  const [polygons, setPolygons] = useState<BulkPolygon[]>([]);
  const [zones, setZones] = useState<number[]>([]);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState<number | null>(null);
  const [q, setQ] = useState('');
  // Shapes seen bound to this target since the modal opened (Q2).
  const [keepIds, setKeepIds] = useState<Set<number>>(new Set());
  const app: PolygonAppCode = target.kind === 'zoneName' ? 'ZONE_RATING' : 'SCHEDULES';

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await bulkPolygonService.list();
      const rows = res.response ?? [];
      setPolygons(rows);
      const bound = rows.filter((p) => target.kind === 'zoneName'
        ? p.zoneNameId === target.id
        : (p.zoneMemberships ?? []).some((m) => m.postcodeGroupId === target.id));
      if (bound.length > 0) {
        setKeepIds((prev) => new Set([...prev, ...bound.map((p) => p.polygonId)]));
      }
      if (target.kind === 'postcodeGroup') {
        const detail = await territoryService.postcodeGroupDetail(target.id);
        setZones((detail.response.zones ?? []).map((z) => z.zone));
      }
    } catch (e) { toast.show((e as Error).message, 'error'); }
    finally { setLoading(false); }
  }, [target, toast]);

  useEffect(() => {
    if (!open) return;
    void load();
  }, [open, load]);

  const filtered = useMemo(() => {
    const forApp = polygonsForApp(polygons, app, keepIds);
    const needle = q.trim().toLowerCase();
    if (!needle) return forApp;
    return forApp.filter((p) => (p.name ?? '').toLowerCase().includes(needle));
  }, [polygons, app, keepIds, q]);

  /** The membership row this shape has in the target group, if any. */
  const membershipFor = (p: BulkPolygon) =>
    target.kind === 'postcodeGroup'
      ? (p.zoneMemberships ?? []).find((m) => m.postcodeGroupId === target.id) ?? null
      : null;

  const toggleZoneNameBind = async (polygon: BulkPolygon, shouldBeBound: boolean) => {
    setSaving(polygon.polygonId);
    try {
      const res = await territoryService.bindPolygon(polygon.polygonId, {
        zoneNameId: shouldBeBound ? target.id : null,
      });
      setPolygons((prev) => prev.map((p) => p.polygonId === polygon.polygonId
        ? { ...p, zoneNameId: res.response.zoneNameId }
        : p));
      if (shouldBeBound) setKeepIds((prev) => new Set(prev).add(polygon.polygonId));
      toast.show(shouldBeBound ? 'Polygon bound' : 'Polygon unbound', 'success');
    } catch (e) { toast.show((e as Error).message, 'error'); }
    finally { setSaving(null); }
  };

  const setZone = async (polygon: BulkPolygon, zone: number | null) => {
    if (target.kind !== 'postcodeGroup') return;
    const existing = membershipFor(polygon);
    setSaving(polygon.polygonId);
    try {
      if (zone == null) {
        if (existing) {
          await bulkPolygonService.removeFromZone(existing.id);
          toast.show(`"${polygon.name}" removed from ${target.label}`, 'success');
        }
      } else {
        await bulkPolygonService.addToZone(polygon.polygonId, target.id, zone);
        toast.show(`"${polygon.name}" is now zone ${zone} of ${target.label}`, 'success');
      }
      // Re-read rather than patch locally: the server may have moved the shape
      // between zones of this group, and the overlap rule means a refused
      // change must not leave the dropdown showing the value that failed.
      await load();
    } catch (e) { toast.show((e as Error).message, 'error'); }
    finally { setSaving(null); }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={target.kind === 'postcodeGroup'
        ? `Polygons in ${target.label}`
        : `Bind polygons to ${target.label}`}
      size="2xl"
      footer={
        <Group gap={0} align="stretch" justify="flex-end" wrap="nowrap">
          <Button variant="neutral" onClick={onClose}>Close</Button>
        </Group>
      }
    >
      <Box fz="sm" className={classes.c1}>
        {target.kind === 'postcodeGroup' && (
          <Text component="p" fz="xs" className={classes.c2}>
            Pick which zone of this group each shape belongs to. A shape can be in a
            different zone of another group at the same time, so choosing a zone here
            does not take it out of anywhere else. Shapes in different zones can touch
            but not overlap.
          </Text>
        )}
        <TextInput type="text" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search polygons..." data-testid="bind-polygon-search" size="xs" w="100%" />
        {target.kind === 'postcodeGroup' && !loading && zones.length === 0 && (
          <Text component="p" fz="xs" className={classes.c3}>
            This group has no zones yet. Add postcodes to a zone first, then a shape
            has somewhere to join.
          </Text>
        )}
        <Box bdrs="var(--mantine-radius-card)" bd="1px solid var(--dd-outline-variant)" bg="var(--dd-surface-container)" className={classes.c4}>
          {loading && <LoadingState>Loading...</LoadingState>}
          {!loading && filtered.length === 0 && (
            <Box p={24} ta="center" fz="xs" fs="italic" className={classes.c2}>
              No polygons available to {app === 'ZONE_RATING' ? 'Zone rating' : 'Schedules'}.
            </Box>
          )}
          {filtered.map((p) => {
            const busy = saving === p.polygonId;
            const membership = membershipFor(p);
            // Where else this shape already sits, so picking a zone here reads
            // as adding rather than moving.
            const elsewhere = target.kind === 'postcodeGroup'
              ? (p.zoneMemberships ?? []).filter((m) => m.postcodeGroupId !== target.id)
              : [];
            const otherAxisChip = target.kind === 'zoneName' && (p.zoneMemberships ?? []).length > 0
              ? `in ${(p.zoneMemberships ?? []).length} zone group${(p.zoneMemberships ?? []).length === 1 ? '' : 's'}`
              : target.kind === 'postcodeGroup' && p.zoneNameId != null
                ? `also bound to zone ${p.zoneNameId}`
                : null;
            return (
              <Group
                key={p.polygonId}
                data-testid={`bind-polygon-row-${p.polygonId}`}
                gap="sm" wrap="nowrap" px="sm" py={8} className={classes.c5}
              >
                {target.kind === 'zoneName' ? (
                  <Checkbox checked={p.zoneNameId === target.id} disabled={busy} aria-label={`Bind ${p.name}`} onChange={(e) => toggleZoneNameBind(p, e.target.checked)} size="xs" />
                ) : (
                  <NativeSelect value={membership?.zone ?? ''} disabled={busy || zones.length === 0} aria-label={`Zone for ${p.name}`} data-testid={`bind-polygon-zone-${p.polygonId}`} onChange={(e) => setZone(p, e.target.value ? Number(e.target.value) : null)} size="xs">
                    <option value="">Not in this group</option>
                    {zones.map((z) => <option key={z} value={z}>Zone {z}</option>)}
                  </NativeSelect>
                )}
                <Text component="span" fz="sm" fw={500} flex={1} className={classes.c6}>{p.name}</Text>
                {elsewhere.length > 0 && (
                  <Text
                    component="span" display="inline-flex" px={6} py={2} fw={500} className={classes.c7}
                    title={elsewhere.map((m) => `${m.postcodeGroupName}: zone ${m.zone}`).join(', ')}>
                    also in {elsewhere.length} other group{elsewhere.length === 1 ? '' : 's'}
                  </Text>
                )}
                {otherAxisChip && (
                  <Text component="span" display="inline-flex" px={6} py={2} fw={500} className={classes.c8}>
                    {otherAxisChip}
                  </Text>
                )}
                {p.attachedScheduleNames.length > 0 && (
                  <Text component="span" display="inline-flex" px={6} py={2} fw={500} className={classes.c9}
                    title={p.attachedScheduleNames.join(', ')}>
                    {p.attachedScheduleNames.length} schedule{p.attachedScheduleNames.length === 1 ? '' : 's'}
                  </Text>
                )}
                <Text component="span" className={classes.c10}>
                  {p.attachedRouteCount} route{p.attachedRouteCount === 1 ? '' : 's'}
                </Text>
              </Group>
            );
          })}
        </Box>
      </Box>
    </Modal>
  );
}
