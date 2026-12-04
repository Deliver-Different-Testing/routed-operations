/// <reference types="google.maps" />
import { LoadingState } from '../common/LoadingState';
import { useEffect, useMemo, useRef, useState } from 'react';
import { APIProvider, Map as GoogleMap, useMap } from '@vis.gl/react-google-maps';
import { useToast } from '../../context/ToastContext';
import { territoryService, type ZoneMap } from '../../services/territoryService';
import { parseWktPolygon, type LatLng } from '../../lib/wktPolygon';
import { Text, Box, Group, NativeSelect, UnstyledButton } from '@mantine/core';
import classes from './ZoneGroupMapPanel.module.css';

/** One colour per zone, reused round the ring past ten zones. Chosen so
 *  neighbouring zone numbers are not neighbouring hues, because adjacent
 *  zones are what sit next to each other on a map. */
const ZONE_COLOURS = [
  '#2563eb', '#f97316', '#16a34a', '#db2777', '#7c3aed',
  '#0891b2', '#ca8a04', '#dc2626', '#4d7c0f', '#9333ea',
];

export function zoneColour(zone: number): string {
  return ZONE_COLOURS[Math.abs(zone) % ZONE_COLOURS.length];
}

interface Props {
  postcodeGroupId: number;
  /** ZG2: the zone brought forward; every other zone is faded. */
  selectedZone?: number | null;
  /** Set to make the legend a row of buttons that pick the zone. */
  onSelectZone?: (zone: number | null) => void;
  /** ZG2: set where the map may edit (NZ). A click on a shape, or the
   *  picker under the map, hands back that code and the zone it is in. */
  onPickCode?: (code: string, zone: number) => void;
  /** The code being acted on, outlined on the map and shown in the picker. */
  pickedCode?: string | null;
  /** Every zone of the group, so a zone with nothing drawn (no boundary on
   *  file, or no postcodes yet) can still be picked as a target. */
  zones?: number[];
  /** Every member with its zone, so the list under the map also offers codes
   *  with no boundary on file (nothing to click for those). */
  members?: { code: string; zone: number }[];
  memberWord: string;
}

/**
 * Map beside a zone group (spec 11.8): the group's postcodes shaded by zone,
 * the home depot pinned, and the selected zone brought forward (ZG2).
 *
 * Built on Google, not HERE. HERE is backend geocoding and routing only, so a
 * spec line saying "HERE panel" still means a Google map (Kevin, 20 Oct).
 *
 * Boundaries come from dbo.ZipPolygon, which holds NZ postcode outlines as
 * well as US zips (Steve, 21 Oct), so one panel serves both tenants. Codes
 * with no outline on file are named under the map rather than silently
 * missing from it.
 */
export function ZoneGroupMapPanel({
  postcodeGroupId, selectedZone = null, onSelectZone, onPickCode, pickedCode = null, memberWord, zones, members,
}: Props) {
  const toast = useToast();
  const [data, setData] = useState<ZoneMap | null>(null);
  const [loading, setLoading] = useState(false);
  const apiKey = (typeof window !== 'undefined' && window.__APP_USER__?.googleMapsKey) || null;

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    (async () => {
      try {
        const res = await territoryService.zoneMap(postcodeGroupId);
        if (!cancelled) setData(res.response);
      } catch (e) {
        if (!cancelled) { toast.show((e as Error).message, 'error'); setData(null); }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [postcodeGroupId, toast]);

  /** Parsed rings, grouped so each zone can be drawn and highlighted. */
  const rings = useMemo(() => {
    const out: { zone: number; code: string; path: LatLng[] }[] = [];
    for (const s of data?.shapes ?? []) {
      const path = parseWktPolygon(s.wkt);
      if (path && path.length > 2) out.push({ zone: s.zone, code: s.code, path });
    }
    return out;
  }, [data]);

  const centre = useMemo(() => {
    if (data?.depotLatitude != null && data?.depotLongitude != null) {
      return { lat: Number(data.depotLatitude), lng: Number(data.depotLongitude) };
    }
    const points = rings.flatMap((r) => r.path);
    if (points.length === 0) return null;
    return {
      lat: points.reduce((a, p) => a + p.lat, 0) / points.length,
      lng: points.reduce((a, p) => a + p.lng, 0) / points.length,
    };
  }, [data, rings]);

  // The list under the map: every drawn code, then any member with no
  // boundary on file, which can only be picked here.
  const pickable = useMemo(() => {
    const drawn = new Set(rings.map((r) => r.code));
    const fromRings = [...new Map(rings.map((r) => [r.code, { code: r.code, zone: r.zone, drawn: true }])).values()];
    const undrawn = (members ?? []).filter((m) => !drawn.has(m.code)).map((m) => ({ ...m, drawn: false }));
    return [...fromRings, ...undrawn].sort((a, b) => a.code.localeCompare(b.code));
  }, [rings, members]);

  const zonesOnMap = useMemo(
    () => [...new Set([...rings.map((r) => r.zone), ...(zones ?? [])])].sort((a, b) => a - b),
    [rings, zones]);

  if (loading) {
    return <LoadingState>Loading map...</LoadingState>;
  }
  if (!data) return null;

  const nothingToDraw = rings.length === 0;

  return (
    <Box className={classes.c2} data-testid="zone-map-panel">
      {!apiKey && (
        <Text component="p" className={classes.c3}>
          No Google Maps key is configured for this environment, so the outlines cannot be
          drawn. The zone list beside it is unaffected.
        </Text>
      )}
      {nothingToDraw ? (
        <Text component="p" fs="italic" className={classes.c4} data-testid="zone-map-empty">
          {data.shapes.length === 0 && data.codesWithNoShape.length === 0
            ? `This group has no ${memberWord}s yet, so there is nothing to draw.`
            : `None of this group's ${memberWord}s has a boundary on file, so the map is empty. The boundaries load with the yearly Census refresh.`}
        </Text>
      ) : apiKey && centre ? (
        <Box h={288} bdrs="var(--mantine-radius-card)" bd="1px solid var(--dd-outline-variant)" className={classes.c5}>
          <APIProvider apiKey={apiKey}>
            <GoogleMap
              defaultCenter={centre}
              defaultZoom={9}
              gestureHandling="greedy"
              mapId="zone-group-map"
              style={{ width: '100%', height: '100%' }}
            >
              <ZoneOverlay
                rings={rings}
                highlightZone={selectedZone}
                pickedCode={pickedCode}
                onPickCode={onPickCode}
                depot={data.depotLatitude != null && data.depotLongitude != null
                  ? { lat: Number(data.depotLatitude), lng: Number(data.depotLongitude),
                      title: data.depotName ?? 'Depot' }
                  : null}
              />
            </GoogleMap>
          </APIProvider>
        </Box>
      ) : (
        <Group gap={0} justify="center" wrap="nowrap" h={288} bdrs="var(--mantine-radius-card)" bd="1px solid var(--dd-outline-variant)" className={classes.c6}>
          <Text component="p" fs="italic" className={classes.c4}>
            {rings.length} outline{rings.length === 1 ? '' : 's'} ready to draw once the map loads.
          </Text>
        </Group>
      )}

      {zonesOnMap.length > 0 && (
        <Group gap={8} align="stretch">
          {zonesOnMap.map((z) => {
            const faded = selectedZone != null && selectedZone !== z ? classes.c7 : '';
            const swatch = <Text component="span" w={10} h={10} bdrs="xs" style={{ background: zoneColour(z) }} />;
            // ZG2: the legend is where a zone is picked. A second click on the
            // picked zone lets every zone back in.
            return onSelectZone ? (
              <UnstyledButton
                key={z}
                type="button"
                data-testid={`zone-map-legend-${z}`}
                aria-pressed={selectedZone === z}
                onClick={() => onSelectZone(selectedZone === z ? null : z)}
                className={`${classes.legendButton} ${selectedZone === z ? classes.legendButtonActive : ''} ${faded}`}
              >
                {swatch}
                Zone {z}
              </UnstyledButton>
            ) : (
              <span key={z} data-testid={`zone-map-legend-${z}`} className={`${classes.c8} ${faded}`}>
                {swatch}
                Zone {z}
              </span>
            );
          })}
        </Group>
      )}

      {onPickCode && pickable.length > 0 && (
        // The same pick as a click on a shape, for the keyboard and for an
        // environment with no map key, where nothing is drawn to click.
        <label className={classes.pickLabel}>
          Click a {memberWord} on the map, or pick one:
          <NativeSelect
            size="xs"
            data-testid="zone-map-pick"
            value={pickedCode ?? ''}
            onChange={(e) => {
              const m = pickable.find((p) => p.code === e.target.value);
              if (m) onPickCode(m.code, m.zone);
            }}
          >
            <option value="" disabled>{memberWord}</option>
            {pickable.map((p) => (
              <option key={`${p.zone}-${p.code}`} value={p.code}>
                {p.code} (zone {p.zone}{p.drawn ? '' : ', not drawn'})
              </option>
            ))}
          </NativeSelect>
        </label>
      )}

      {data.codesWithNoShape.length > 0 && (
        <Text component="p" className={classes.c4} data-testid="zone-map-missing">
          {data.codesWithNoShape.length} {memberWord}
          {data.codesWithNoShape.length === 1 ? '' : 's'} not drawn, with no boundary on file:{' '}
          <Text component="span" className={classes.c9}>{data.codesWithNoShape.slice(0, 12).join(', ')}</Text>
          {data.codesWithNoShape.length > 12 && ` and ${data.codesWithNoShape.length - 12} more`}.
        </Text>
      )}
    </Box>
  );
}

/**
 * Draws the outlines and the depot pin straight onto the map instance.
 *
 * Done with the raw Maps API rather than the library's own Polygon and Marker
 * components on purpose: this version of @vis.gl/react-google-maps does not
 * export a Polygon at all, and its Marker is the deprecated one. Going through
 * useMap keeps the component tree to the pieces the library does export, which
 * is also what stops the "Invalid hook call" the lazily-imported build threw.
 */
function ZoneOverlay({ rings, highlightZone, pickedCode, onPickCode, depot }: {
  rings: { zone: number; code: string; path: LatLng[] }[];
  highlightZone: number | null;
  pickedCode: string | null;
  onPickCode?: (code: string, zone: number) => void;
  depot: { lat: number; lng: number; title: string } | null;
}) {
  const map = useMap();
  // Read through a ref so a new callback each render does not redraw.
  const pick = useRef(onPickCode);
  pick.current = onPickCode;
  const editable = onPickCode != null;
  // Fit once per set of shapes: picking a zone or a code must not move the
  // view the operator has panned to.
  const fitted = useRef<typeof rings | null>(null);

  useEffect(() => {
    if (!map || typeof google === 'undefined') return;

    const shapes = rings.map((r) => {
      const dimmed = highlightZone != null && highlightZone !== r.zone;
      const picked = pickedCode === r.code;
      const colour = zoneColour(r.zone);
      const shape = new google.maps.Polygon({
        paths: r.path,
        strokeColor: picked ? '#111827' : colour,
        strokeOpacity: picked ? 1 : dimmed ? 0.3 : 0.9,
        strokeWeight: picked ? 3 : dimmed ? 1 : 2,
        fillColor: colour,
        fillOpacity: dimmed ? 0.08 : 0.3,
        // The picked shape on top, then the selected zone over the faded.
        zIndex: picked ? 3 : dimmed ? 1 : 2,
        map,
        clickable: editable,
      });
      if (editable) shape.addListener('click', () => pick.current?.(r.code, r.zone));
      return shape;
    });

    const pin = depot
      ? new google.maps.Marker({
          position: { lat: depot.lat, lng: depot.lng },
          title: depot.title,
          map,
        })
      : null;

    // Fit to what is drawn, so a group whose depot sits outside its own
    // postcodes still shows every zone rather than centring on the pin.
    if (shapes.length > 0 && fitted.current !== rings) {
      fitted.current = rings;
      const bounds = new google.maps.LatLngBounds();
      for (const r of rings) for (const p of r.path) bounds.extend(p);
      if (depot) bounds.extend({ lat: depot.lat, lng: depot.lng });
      map.fitBounds(bounds);
    }

    return () => {
      for (const s of shapes) { google.maps.event.clearInstanceListeners(s); s.setMap(null); }
      pin?.setMap(null);
    };
  }, [map, rings, highlightZone, pickedCode, editable, depot]);

  return null;
}
