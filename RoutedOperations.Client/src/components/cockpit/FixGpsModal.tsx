import { useEffect, useMemo, useRef, useState } from 'react';
import type { BulkJob } from '../../types';
import { TextInput, UnstyledButton, Group, Box, SimpleGrid } from '@mantine/core';
import { Modal } from '../common/Modal';
import { useAuth } from '../../context/AuthContext';
import { hereCountryHint, tenantMapCentre } from '../../lib/mapDefaults';
import { Button } from '../common/Button';
import { addressService } from '../../services/addressService';
import classes from './FixGpsModal.module.css';

/** The job fields the modal reads. Route Builder passes its BulkJob as is;
 *  Route Viewer adapts its own row shape (RvFixGpsModal.tsx). */
export type FixGpsJob = Pick<BulkJob,
  | 'bulkJobId' | 'jobNumber'
  | 'fromAddress' | 'fromSuburb' | 'fromPostCode'
  | 'toAddress' | 'toSuburb' | 'toPostCode'
  | 'pickUpLatitude' | 'pickUpLongitude' | 'deliveryLatitude' | 'deliveryLongitude'>;

/** The address inputs shown when `editableAddress` is set. */
export interface FixGpsEditedAddress {
  address: string;
  suburb: string;
  postCode: string;
}

interface Props {
  open: boolean;
  job: FixGpsJob | null;
  // L2.P3.2 Optional side pre-select. When set (e.g. from a JobDetail
  // address-row right-click "Update GPS" shortcut), the modal opens with the
  // Delivery / Pickup toggle already switched to the matching leg so the
  // operator only has to type / drop the pin. Falls back to 'ToAddress' when
  // omitted, matching the modal's historical default.
  defaultLeg?: 'ToAddress' | 'FromAddress';
  // Part 6 R3: Route Viewer mode. Shows Address line / Suburb / Postcode
  // inputs seeded from the selected leg, and lets the operator save the
  // current pin without moving it (an address-only correction). Off in Route
  // Builder, where the search box text is never stored as the address.
  editableAddress?: boolean;
  onClose: () => void;
  // `postCode` is the HERE / stored postcode in Route Builder and the
  // Postcode input in editable mode. `edited` is passed only in editable mode.
  onSave: (
    jobId: number,
    address: 'ToAddress' | 'FromAddress',
    lat: string,
    lng: string,
    postCode: string,
    edited?: FixGpsEditedAddress,
  ) => Promise<void>;
}

// Same rule as GoogleMap.tsx parseCoord: null, empty, non-numeric or 0 = none.
function parseCoord(raw: string | null): number | null {
  if (!raw) return null;
  const n = Number(raw);
  return Number.isFinite(n) && n !== 0 ? n : null;
}

function clearListeners(instance: any) {
  (window as any).google?.maps?.event?.clearInstanceListeners?.(instance);
}

/**
 * GPS coordinate repair modal. Google Maps renders the base tiles + marker;
 * every geocoding call goes through HERE via server-side proxies so the
 * Google Directions / Geocoding SKUs stay at zero.
 * Steps:
 *   1. Operator chooses which leg to fix (pickup or delivery)
 *   2. Types an address in the search box, or accepts the auto-populated
 *      current address
 *   3. HERE forward geocode returns lat/lng + postcode, shown on the map
 *   4. Draggable marker + map right-click reverse-geocode via HERE
 *   5. Save calls PATCH /api/jobs/{id}/gps with the resolved coordinates
 *
 * HERE returns postcodes as strings (`"02108"`, `"1010"`); backend
 * `ParsePostCode` strips ZIP+4 suffixes and non-digit noise before storing
 * as int on tblBulkJob.
 */
export function FixGpsModal({ open, job, defaultLeg, editableAddress = false, onClose, onSave }: Props) {
  const user = useAuth();
  const apiKey = user.googleMapsKey;
  const google = typeof window !== 'undefined' ? (window as any).google : undefined;
  // Tenant-country hint sent to HERE forward + reverse geocode so a bare
  // street name resolves to the correct hemisphere. ISO 3166-1 alpha-3 per
  // HERE's `in=countryCode:` syntax.
  const hereCountryCode = hereCountryHint(user.countryCode, user.isUsTenant);

  const [leg, setLeg] = useState<'ToAddress' | 'FromAddress'>(defaultLeg ?? 'ToAddress');
  const [query, setQuery] = useState('');
  const [candidate, setCandidate] = useState<{ lat: number; lng: number; label: string; postCode: string } | null>(null);
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [ready, setReady] = useState(false);
  const [fields, setFields] = useState<FixGpsEditedAddress>({ address: '', suburb: '', postCode: '' });

  // Callback ref held in state. The modal body sits in a Mantine Portal that
  // attaches its node AFTER the opening commit, so a plain ref is still null
  // when an effect keyed on `open` runs. Keying the init effect on the element
  // itself builds the map on every open, not just the first.
  const [mapEl, setMapEl] = useState<HTMLDivElement | null>(null);
  // Map instance in state so the marker effect re-runs once the map exists.
  const [map, setMap] = useState<any>(null);
  const markerRef = useRef<any>(null);

  const currentAddress = useMemo(() => {
    if (!job) return '';
    return leg === 'ToAddress'
      ? [job.toAddress, job.toSuburb, job.toPostCode].filter(Boolean).join(', ')
      : [job.fromAddress, job.fromSuburb, job.fromPostCode].filter(Boolean).join(', ');
  }, [job, leg]);

  // The job's stored postcode for this leg. A moved pin keeps it unless HERE
  // returns one, so Apply never overwrites it with 0 (legacy placeChanged
  // only replaced the postcode when the geocoder returned one).
  const legPostCode = job
    ? String((leg === 'ToAddress' ? job.toPostCode : job.fromPostCode) ?? '')
    : '';
  const legPostCodeRef = useRef(legPostCode);
  useEffect(() => { legPostCodeRef.current = legPostCode; }, [legPostCode]);

  // The job's current pin for this leg (legacy gpsForm.tpl:75-76 opens on it).
  // Shown as a draggable marker but is not a candidate: Apply stays disabled
  // until the operator drags, right-clicks or picks a search result.
  const currentPin = useMemo(() => {
    if (!job) return null;
    const lat = parseCoord(leg === 'ToAddress' ? job.deliveryLatitude : job.pickUpLatitude);
    const lng = parseCoord(leg === 'ToAddress' ? job.deliveryLongitude : job.pickUpLongitude);
    if (lat == null || lng == null) return null;
    return { lat, lng, label: currentAddress || 'Current pin', postCode: legPostCode };
  }, [job, leg, currentAddress, legPostCode]);

  useEffect(() => {
    if (open) {
      setQuery(currentAddress);
      setCandidate(null);
      setError(null);
    }
  }, [open, currentAddress]);

  // L2.P3.2 Reset the leg on each open: defaultLeg when the JobDetail address
  // shortcut supplies one, Delivery otherwise. The modal stays mounted between
  // opens, so without the reset a prior Pickup fix leaked into the next open.
  useEffect(() => {
    if (open) setLeg(defaultLeg ?? 'ToAddress');
  }, [open, defaultLeg]);

  // Editable mode: seed the address inputs from the selected leg on open, on
  // a leg toggle and on a job change. Keyed on the id, not the object, so a
  // parent re-render with a fresh job object does not wipe the operator's edits.
  useEffect(() => {
    if (!open || !editableAddress || !job) return;
    setFields(leg === 'ToAddress'
      ? { address: job.toAddress ?? '', suburb: job.toSuburb ?? '', postCode: String(job.toPostCode ?? '') }
      : { address: job.fromAddress ?? '', suburb: job.fromSuburb ?? '', postCode: String(job.fromPostCode ?? '') });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, editableAddress, leg, job?.bulkJobId]);

  // Geocode request sequence. Bumped on open, close, job change and leg
  // change; a HERE response that started under an older value is dropped, so
  // a late answer cannot set a candidate on another job or leg. The bump also
  // clears `searching`, whose dropped response would otherwise never clear it.
  const requestSeqRef = useRef(0);
  const jobId = job?.bulkJobId;
  useEffect(() => {
    requestSeqRef.current += 1;
    setSearching(false);
  }, [open, jobId, leg]);

  // Wait for the async-loaded SDK, same pattern as GoogleMap.tsx.
  useEffect(() => {
    if (!open || !apiKey) return;
    if (google && google.maps) { setReady(true); return; }
    const started = Date.now();
    const t = setInterval(() => {
      const g = (window as any).google;
      if (g && g.maps) { setReady(true); clearInterval(t); }
      else if (Date.now() - started > 20000) { clearInterval(t); }
    }, 200);
    return () => clearInterval(t);
  }, [open, apiKey, google]);

  // Init preview map once the SDK is ready. Right-click on the map moves the
  // candidate pin (legacy gpsForm behaviour).
  useEffect(() => {
    if (!open || !ready || !mapEl) return;
    const g = (window as any).google;
    if (!g?.maps) return;

    const map = new g.maps.Map(mapEl, {
      center: tenantMapCentre(user.isUsTenant, user.countryCode),
      zoom: 3,
      mapTypeId: g.maps.MapTypeId.ROADMAP,
      gestureHandling: 'greedy',
      disableDefaultUI: false,
      clickableIcons: false,
      styles: [
        { featureType: 'poi', elementType: 'labels', stylers: [{ visibility: 'off' }] },
      ],
    });
    setMap(map);

    map.addListener('rightclick', (e: any) => {
      if (!e?.latLng) return;
      const lat = e.latLng.lat();
      const lng = e.latLng.lng();
      // Reverse-geocode the click to pull a postal code + label via HERE
      // (server-side proxy - see /api/address/reverse-geocode). Falls back
      // to the raw coords if HERE returns nothing. The postcode falls back to
      // the previous candidate's, then the job's stored one for this leg.
      const seq = requestSeqRef.current;
      addressService.reverseGeocode(lat, lng, hereCountryCode)
        .then((res) => {
          if (seq !== requestSeqRef.current) return;
          if (res.found) {
            setCandidate((prev) => ({
              lat, lng,
              label: res.formattedAddress ?? 'Custom pin',
              postCode: res.postCode || prev?.postCode || legPostCodeRef.current,
            }));
          } else {
            setCandidate((prev) => ({
              lat, lng,
              label: prev?.label ?? 'Custom pin',
              postCode: prev?.postCode || legPostCodeRef.current,
            }));
          }
        })
        .catch(() => {
          if (seq !== requestSeqRef.current) return;
          setCandidate((prev) => ({
            lat, lng,
            label: prev?.label ?? 'Custom pin',
            postCode: prev?.postCode || legPostCodeRef.current,
          }));
        });
    });

    return () => {
      // Google Maps doesn't expose a dispose; drop the marker, clear the
      // listeners and the instance so a fresh map is built on the next open.
      if (markerRef.current) {
        markerRef.current.setMap(null);
        clearListeners(markerRef.current);
        markerRef.current = null;
      }
      clearListeners(map);
      setMap(null);
    };
  }, [open, ready, mapEl]);

  // Show the candidate marker, or the job's current pin when there is no
  // candidate yet (one marker on the map). Draggable so operators can nudge
  // the pin by hand - dragend calls setCandidate with the new coord.
  useEffect(() => {
    const g = (window as any).google;
    if (!map || !g?.maps) return;
    if (markerRef.current) {
      markerRef.current.setMap(null);
      clearListeners(markerRef.current);
      markerRef.current = null;
    }
    const pin = candidate ?? currentPin;
    if (pin) {
      const marker = new g.maps.Marker({
        position: { lat: pin.lat, lng: pin.lng },
        map,
        draggable: true,
        title: pin.label,
      });

      marker.addListener('dragend', (e: any) => {
        if (!e?.latLng) return;
        const lat = e.latLng.lat();
        const lng = e.latLng.lng();
        // Reverse-geocode via HERE so the postcode field updates as the
        // marker moves. Server-side proxy hides the HERE API key. Dragging
        // the current pin creates the candidate; without a HERE postcode it
        // keeps the pin's (the job's stored one for this leg).
        const seq = requestSeqRef.current;
        addressService.reverseGeocode(lat, lng, hereCountryCode)
          .then((res) => {
            if (seq !== requestSeqRef.current) return;
            if (res.found) {
              setCandidate({
                lat, lng,
                label: res.formattedAddress ?? pin.label,
                postCode: res.postCode || pin.postCode || legPostCodeRef.current,
              });
            } else {
              setCandidate((prev) => ({ ...(prev ?? pin), lat, lng }));
            }
          })
          .catch(() => {
            if (seq !== requestSeqRef.current) return;
            setCandidate((prev) => ({ ...(prev ?? pin), lat, lng }));
          });
      });

      markerRef.current = marker;
      map.setCenter({ lat: pin.lat, lng: pin.lng });
      map.setZoom(15);
    }
  }, [candidate, currentPin, map]);

  const doSearch = (overrideQuery?: string) => {
    const q = (overrideQuery ?? query).trim();
    if (!q) return;
    setSearching(true);
    setError(null);
    // Forward geocode via HERE (server-side proxy). Legacy gpsForm.tpl:63-68
    // narrowed the Google Geocoder to the tenant's country so a bare street
    // name resolves to the correct hemisphere; HERE's `in=countryCode:` is
    // the equivalent narrowing and does the same job.
    const seq = requestSeqRef.current;
    addressService.forwardGeocode(q, hereCountryCode)
      .then((res) => {
        if (seq !== requestSeqRef.current) return;
        setSearching(false);
        if (!res.found || res.lat == null || res.lng == null) {
          setError('No results found. Try a more specific address.');
          return;
        }
        setCandidate({
          lat: res.lat,
          lng: res.lng,
          label: res.formattedAddress ?? q,
          postCode: res.postCode || legPostCodeRef.current,
        });
      })
      .catch((e) => {
        if (seq !== requestSeqRef.current) return;
        setSearching(false);
        setError((e as Error).message ?? 'Search failed.');
      });
  };

  // P2.5 Legacy gpsForm.tpl:14-16 "Copy Listed Address to Search". Some
  // operators clear or edit the search box mid-repair (e.g. dropped the pin
  // manually then wanted to re-geocode the original address). This button
  // pulls the listed address for the currently-selected leg back into the
  // search box and immediately triggers a geocode.
  const copyListedAddress = () => {
    if (!currentAddress) return;
    setQuery(currentAddress);
    // Pass the address explicitly so we don't race the setQuery state update.
    doSearch(currentAddress);
  };

  const copyGeocodedAddress = () => {
    if (candidate?.label) {
      const parts = candidate.label.split(',');
      const trimmed = parts.length > 1 ? parts.slice(1).join(',').trim() : candidate.label;
      setQuery(trimmed);
    }
  };

  // Route Builder saves only a moved pin. Editable mode may also save the
  // current pin unchanged, so an address-only correction is possible (the
  // old Route Viewer modal allowed that).
  const savePin = candidate ?? (editableAddress ? currentPin : null);

  const commit = async () => {
    if (!job || !savePin) return;
    setSaving(true);
    try {
      if (editableAddress) {
        await onSave(
          job.bulkJobId,
          leg,
          savePin.lat.toString(),
          savePin.lng.toString(),
          fields.postCode,
          { ...fields },
        );
      } else {
        await onSave(
          job.bulkJobId,
          leg,
          savePin.lat.toString(),
          savePin.lng.toString(),
          savePin.postCode
        );
      }
      onClose();
    } catch (e) {
      setError((e as Error).message ?? 'Save failed.');
    } finally {
      setSaving(false);
    }
  };

  if (!job) return null;

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={`Fix GPS - ${job.jobNumber}`}
      footer={
        <Group gap={8} align="stretch" justify="flex-end" wrap="nowrap">
          <Button variant="neutral" onClick={onClose}>Cancel</Button>
          <Button
            variant="secondary"
            data-primary="true"
            onClick={commit}
            disabled={!savePin || saving}
          >
            {saving ? 'Saving...' : `Apply to ${leg === 'ToAddress' ? 'delivery' : 'pickup'}`}
          </Button>
        </Group>
      }
    >
      <Box fz="sm" className={classes.c1}>
        {/* Segmented radio pair matches BuildConfigModal PillRadio style so the
            Delivery/Pickup toggle uses the same cyan-selected pattern as the
            rest of the cockpit. */}
        <Box display="inline-flex" bd="1px solid var(--dd-outline-variant)" bdrs="sm" className={classes.c2}>
          {(['ToAddress', 'FromAddress'] as const).map((k) => (
            <label
              key={k}
              className={`${classes.c5} ${
                leg === k
                  ? classes.c3
                  : classes.c4
              }`}
            >
              <input
                type="radio"
                name="leg"
                checked={leg === k}
                onChange={() => setLeg(k)}
                className={classes.c6}
              />
              {k === 'ToAddress' ? 'Delivery' : 'Pickup'}
            </label>
          ))}
        </Box>

        <div>
          <label htmlFor="fixgps-address-search" className={classes.c7}>Address search</label>
          <Group gap={8} align="stretch" wrap="nowrap">
            <TextInput
              id="fixgps-address-search"
              type="text"
              value={query}
              onChange={(e) => setQuery(e.currentTarget.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') doSearch(); }}
              flex={1}
              placeholder="Street, city, state"
            />
            <Button
              variant="neutral"
              onClick={copyListedAddress}
              disabled={!currentAddress || searching || !ready}
              title={currentAddress
                ? 'Copy the address currently on file for this leg into the search box and geocode it.'
                : 'No listed address on file for this leg.'}
            >
              Use listed
            </Button>
            <Button
              variant="primary"
              onClick={() => doSearch()}
              disabled={searching || !ready}
            >
              {searching ? 'Searching...' : 'Search'}
            </Button>
          </Group>
          {error && <Box mt={8} c="red" fz="xs">{error}</Box>}
          {!apiKey && (
            <Box mt={8} c="red" fz="xs">
              Google Maps API key is not set (GoogleMapsKey env var).
            </Box>
          )}
        </div>

        {editableAddress && (
          <SimpleGrid cols={{ base: 1, sm: 3 }} spacing={8}>
            <TextInput
              label="Address line"
              size="sm"
              value={fields.address}
              onChange={(e) => { const v = e.currentTarget.value; setFields((f) => ({ ...f, address: v })); }}
            />
            <TextInput
              label="Suburb"
              size="sm"
              value={fields.suburb}
              onChange={(e) => { const v = e.currentTarget.value; setFields((f) => ({ ...f, suburb: v })); }}
            />
            <TextInput
              label="Postcode"
              size="sm"
              value={fields.postCode}
              onChange={(e) => { const v = e.currentTarget.value; setFields((f) => ({ ...f, postCode: v })); }}
            />
          </SimpleGrid>
        )}

        <div>
          <Box
            ref={setMapEl}
            h={256} w="100%" bd="1px solid var(--dd-outline-variant)" bdrs="sm" className={classes.c8}
          />
        </div>

        {candidate && (
          <Box p={8} bd="1px solid var(--dd-outline-variant)" bdrs="sm" fz="xs" className={classes.c9}>
            <div><strong>Found:</strong> {candidate.label}</div>
            <div><strong>Coordinates:</strong> {candidate.lat.toFixed(6)}, {candidate.lng.toFixed(6)}</div>
            {candidate.postCode && <div><strong>Postcode:</strong> {candidate.postCode}</div>}
            <UnstyledButton
              type="button"
              onClick={copyGeocodedAddress}
              mt={4} fz="xs" className={classes.c10}
            >
              Copy this address back to the search box
            </UnstyledButton>
          </Box>
        )}

        <Box fz="xs" className={classes.c11}>
          Current on file: <em>{currentAddress || '(none)'}</em>
        </Box>
        <Box fs="italic" className={classes.c12}>
          Tip: drag the pin, or right-click the map to drop the pin somewhere else.
        </Box>
      </Box>
    </Modal>
  );
}
