import { useEffect, useMemo, useRef, useState } from 'react';
import { Modal } from '../common/Modal';
import { Button } from '../common/Button';
import { useAuth } from '../../context/AuthContext';
import { useToast } from '../../context/ToastContext';
import { hereCountryHint, tenantMapCentre } from '../../lib/mapDefaults';
import { isAuCountry } from '../../lib/tenantLabels';
import {
  addressService,
  type AddressDto,
  type GeocodeAddressDto,
} from '../../services/addressService';
import type { WizardAction, WizardState } from './wizardState';
import { TextInput, UnstyledButton, Group, Box, Text, SimpleGrid, SegmentedControl } from '@mantine/core';
import classes from './FixAddressesModal.module.css';
interface Props {
  open: boolean;
  state: WizardState;
  dispatch: (action: WizardAction) => void;
  onBack: () => void;
  onNext: () => void;
  onCancel: () => void;
}

interface FlaggedAddress {
  rowIndex: number;
  address: AddressDto;
  latitude: string | null;
  longitude: string | null;
  // 'to' = destination (default). 'from' = pickup origin. On-demand
  // batches especially need accurate pickup coords for dispatch.
  direction: 'to' | 'from';
}

/**
 * FixAddressesModal - Step 4. Sends the destination addresses to
 * /address/geocode; anything that comes back without a lat/lng is flagged
 * and rendered with a Google Maps pane so the operator can drag the marker
 * or type a corrected address. Uses @vis.gl/react-google-maps to embed the
 * map; the Google Maps JS API key is read off window.__APP_USER__.
 *
 * The map + places-autocomplete widgets are dynamically loaded so a build
 * that does not include the package at runtime still type-checks. In that
 * case the modal degrades to a lat/lng text input.
 */
export function FixAddressesModal({ open, state, dispatch, onBack, onNext, onCancel }: Props) {
  const auth = useAuth();
  const toast = useToast();
  const isUs = auth.isUsTenant || state.client?.isUsTenant || false;
  const isAu = isAuCountry(auth.countryCode);

  const [geocodedTo, setGeocodedTo] = useState<GeocodeAddressDto[]>([]);
  const [geocodedFrom, setGeocodedFrom] = useState<GeocodeAddressDto[]>([]);
  const [loading, setLoading] = useState(false);
  // Selection is now (rowIndex, direction) so an on-demand batch can flag
  // both the pickup and delivery on the same row.
  const [selected, setSelected] = useState<{ rowIndex: number; direction: 'to' | 'from' } | null>(null);
  const [searchAddress, setSearchAddress] = useState('');

  // Build the destination address list from the parsed data + current mapping.
  const toAddresses = useMemo(() => {
    if (!state.parsed) return [] as AddressDto[];
    const m = state.mapping;
    return state.parsed.rows.map((row) => ({
      address: (row[m.toAddress] ?? '').toString(),
      suburb: (row[m.toSuburb] ?? '').toString(),
      postCode: (row[m.toPostCode] ?? '').toString(),
      city: (row[m.toCity] ?? '').toString(),
      state: (row[m.toState] ?? '').toString(),
      zipCode: (row[m.toZipCode] ?? '').toString(),
    }));
  }, [state.mapping, state.parsed]);

  // Build the origin (pickup) address list too. Only meaningful when the
  // fromAddress column is mapped OR the batch is on-demand (needs pickup
  // coords). Blank fromAddress rows short-circuit the geocode call.
  const fromAddresses = useMemo(() => {
    if (!state.parsed) return [] as AddressDto[];
    const m = state.mapping;
    // If the operator hasn't mapped fromAddress, don't try to geocode.
    if (!m.fromAddress) return [];
    return state.parsed.rows.map((row) => ({
      address: (row[m.fromAddress] ?? '').toString(),
      suburb: (row[m.fromSuburb] ?? '').toString(),
      postCode: (row[m.fromPostCode] ?? '').toString(),
      city: (row[m.fromCity] ?? '').toString(),
      state: (row[m.fromState] ?? '').toString(),
      zipCode: (row[m.fromZipCode] ?? '').toString(),
    }));
  }, [state.mapping, state.parsed]);

  useEffect(() => {
    if (!open) return;
    if (toAddresses.length === 0 && fromAddresses.length === 0) {
      setGeocodedTo([]);
      setGeocodedFrom([]);
      return;
    }
    let cancelled = false;
    (async () => {
      setLoading(true);
      try {
        const [toRes, fromRes] = await Promise.all([
          toAddresses.length > 0
            ? addressService.geocode({ addresses: toAddresses })
            : Promise.resolve({ response: { addresses: [] } }),
          fromAddresses.length > 0
            ? addressService.geocode({ addresses: fromAddresses })
            : Promise.resolve({ response: { addresses: [] } }),
        ]);
        if (cancelled) return;
        const toGeo = toRes.response.addresses ?? [];
        const fromGeo = fromRes.response.addresses ?? [];
        setGeocodedTo(toGeo);
        setGeocodedFrom(fromGeo);

        // Auto-write geocoded coords + HERE zip/postcode suggestions back
        // into wizard state so buildJobs picks them up on submit. Legacy
        // homeControl.js:sortByDepot (2985+) does the same: every
        // successfully-geocoded row gets its lat/lng written back onto the
        // job, and any HERE-corrected zip/postcode overrides the operator's
        // typo. Without this, rows that the FixAddresses step "resolves"
        // silently still ship to /import with null coords / bad zips and
        // fail rating downstream.
        const isUs = auth.isUsTenant || state.client?.isUsTenant || false;
        for (let i = 0; i < toGeo.length; i++) {
          const g = toGeo[i];
          const lat = g.latitude ? Number(g.latitude) : NaN;
          const lng = g.longitude ? Number(g.longitude) : NaN;
          if (Number.isFinite(lat) && Number.isFinite(lng) && !state.fixedAddresses[i]) {
            dispatch({
              type: 'SET_FIXED_ADDRESS',
              rowIndex: i,
              coords: { lat, lng },
            });
          }
          if (isUs && g.suggestedZipCode && g.zipCode && g.suggestedZipCode !== g.zipCode) {
            dispatch({
              type: 'SET_FIXED_ZIP',
              badZip: g.zipCode,
              corrected: g.suggestedZipCode,
            });
          }
          // NZ (#332): the geocoder's postcode / suburb is a SUGGESTION,
          // listed below as "sheet says X, map says Y". A suburb is used only
          // once accepted; an untouched postcode is used only when the sheet
          // postcode matches no depot (wizardState effectiveNzPostCode).
          if (!isUs) {
            const rawPostCode = (toAddresses[i]?.postCode ?? '').trim();
            if (g.suggestedPostCode && digitsOnly(g.suggestedPostCode) !== digitsOnly(rawPostCode)) {
              dispatch({
                type: 'ADD_GEOCODE_SUGGESTION',
                key: `pc:${i}`,
                suggestion: { kind: 'postCode', rowIndex: i, sheet: rawPostCode, map: g.suggestedPostCode, decision: 'pending' },
              });
            }
            // The geocode DTO echoes the sheet suburb today, so this only
            // fires if the server starts returning its own suburb.
            const rawSuburb = (toAddresses[i]?.suburb ?? '').trim();
            if (g.suburb && rawSuburb && g.suburb.trim().toLowerCase() !== rawSuburb.toLowerCase()) {
              dispatch({
                type: 'ADD_GEOCODE_SUGGESTION',
                key: `sub:${i}`,
                suggestion: {
                  kind: 'suburb', rowIndex: i, sheet: rawSuburb, map: g.suburb.trim(),
                  zipKey: `${rawSuburb.toLowerCase()}|${rawPostCode}`, decision: 'pending',
                },
              });
            }
          }
        }
        for (let i = 0; i < fromGeo.length; i++) {
          const g = fromGeo[i];
          const lat = g.latitude ? Number(g.latitude) : NaN;
          const lng = g.longitude ? Number(g.longitude) : NaN;
          if (Number.isFinite(lat) && Number.isFinite(lng) && !state.fixedFromAddresses[i]) {
            dispatch({
              type: 'SET_FIXED_FROM_ADDRESS',
              rowIndex: i,
              coords: { lat, lng },
            });
          }
        }
      } catch (e) {
        if (!cancelled) toast.show(`Geocode failed: ${(e as Error).message}`, 'error');
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, toAddresses, fromAddresses]);

  const flagged: FlaggedAddress[] = useMemo(() => {
    const list: FlaggedAddress[] = [];
    for (let i = 0; i < geocodedTo.length; i++) {
      const g = geocodedTo[i];
      const fixed = state.fixedAddresses[i];
      const lat = fixed ? String(fixed.lat) : g.latitude;
      const lng = fixed ? String(fixed.lng) : g.longitude;
      if (!lat || !lng) {
        list.push({ rowIndex: i, address: g, latitude: lat, longitude: lng, direction: 'to' });
      }
    }
    for (let i = 0; i < geocodedFrom.length; i++) {
      const g = geocodedFrom[i];
      const fixed = state.fixedFromAddresses[i];
      const lat = fixed ? String(fixed.lat) : g.latitude;
      const lng = fixed ? String(fixed.lng) : g.longitude;
      // Skip rows where fromAddress column is empty in the source - no pin
      // to fix.
      if ((g.address ?? '').trim().length === 0) continue;
      if (!lat || !lng) {
        list.push({ rowIndex: i, address: g, latitude: lat, longitude: lng, direction: 'from' });
      }
    }
    return list;
  }, [geocodedTo, geocodedFrom, state.fixedAddresses, state.fixedFromAddresses]);

  const suggestions = useMemo(
    () => Object.entries(state.geocodeSuggestions)
      .sort(([, a], [, b]) => a.rowIndex - b.rowIndex || a.kind.localeCompare(b.kind)),
    [state.geocodeSuggestions]
  );

  const active =
    selected != null
      ? flagged.find((f) => f.rowIndex === selected.rowIndex && f.direction === selected.direction)
      : null;

  const googleMapsKey =
    (typeof window !== 'undefined' && window.__APP_USER__?.googleMapsKey) || null;

  function saveCoords(lat: number, lng: number) {
    if (!selected) return;
    if (selected.direction === 'from') {
      dispatch({
        type: 'SET_FIXED_FROM_ADDRESS',
        rowIndex: selected.rowIndex,
        coords: { lat, lng },
      });
    } else {
      dispatch({
        type: 'SET_FIXED_ADDRESS',
        rowIndex: selected.rowIndex,
        coords: { lat, lng },
      });
    }
    toast.show('Location updated.', 'success');
  }

  function formatAddress(a: FlaggedAddress) {
    if (isUs) {
      const parts = [a.address.address, a.address.city, a.address.state, a.address.zipCode].filter(
        Boolean
      );
      return parts.join(', ');
    }
    const parts = [a.address.address, a.address.suburb || a.address.city, a.address.postCode].filter(
      Boolean
    );
    return parts.join(', ');
  }

  return (
    <Modal
      open={open}
      onClose={onCancel}
      title="Fix Addresses"
      loading={loading}
      loadingMessage="Geocoding destination addresses. This may take a moment for large batches."
      footer={
        <Group gap={0} justify="space-between" wrap="nowrap">
          <Button variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
          <Group gap={8} align="stretch" wrap="nowrap">
            <Button variant="neutral" onClick={onBack}>
              Back
            </Button>
            <Button variant="primary" onClick={onNext}>
              Next
            </Button>
          </Group>
        </Group>
      }
    >
      <Box className={classes.box1}>
        {!loading && suggestions.length > 0 && (
          <Box mb="sm" bd="1px solid var(--dd-outline-variant)" bg="var(--mantine-color-orange-light)" bdrs="sm" p={8} className={classes.box2}>
            <Text component="p" fz="xs" className={classes.text1}>
              The map suggests a different value for {suggestions.length} cell
              {suggestions.length === 1 ? '' : 's'}. A sheet postcode with no depot uses the
              map's when the map's has one, unless you keep it; anything else changes only if you accept it.
            </Text>
            {suggestions.map(([key, sg]) => (
              <Group
                key={key}
                data-testid={`geocode-suggestion-${key.replace(':', '-')}`}
                gap={8} justify="space-between" wrap="nowrap" fz="xs"
              >
                {/* +2: header row plus 1-based numbering, matching the spreadsheet. */}
                <span>
                  Row {sg.rowIndex + 2}: {sg.kind === 'postCode' ? 'postcode' : 'suburb'} - sheet says{' '}
                  {sg.sheet || '(blank)'}, map says {sg.map}
                </span>
                <Text component="span" display="flex" className={classes.text2}>
                  <SegmentedControl
                    size="xs"
                    aria-label={`Row ${sg.rowIndex + 2} suggestion`}
                    value={sg.decision === 'accept' || sg.decision === 'keep' ? sg.decision : null}
                    onChange={(v) => dispatch({ type: 'DECIDE_SUGGESTION', key, decision: v as 'accept' | 'keep' })}
                    data={[
                      { value: 'accept', label: 'Accept' },
                      { value: 'keep', label: 'Keep sheet' },
                    ]}
                  />
                </Text>
              </Group>
            ))}
          </Box>
        )}
        {loading && (
          <Text component="p" fz="xs" ta="center" py="sm" className={classes.text3}>Geocoding addresses...</Text>
        )}
        {!loading && flagged.length === 0 && (
          <Box fz="sm" c="green" bg="var(--mantine-color-green-light)" bd="1px solid var(--dd-outline-variant)" bdrs="sm" px="sm" py={8} ta="center" className={classes.box3}>
            Addresses seems OK.
          </Box>
        )}
        {!loading && flagged.length > 0 && (
          <SimpleGrid cols={2} spacing="md">
            <Box pr={8} className={classes.box4}>
              <Text component="p" fz="xs" mb={4} className={classes.text1}>
                {flagged.length} flagged address{flagged.length === 1 ? '' : 'es'}. Click one to
                edit.
              </Text>
              {flagged.map((f) => {
                const fixed =
                  f.direction === 'from'
                    ? state.fixedFromAddresses[f.rowIndex]
                    : state.fixedAddresses[f.rowIndex];
                const isSelected =
                  selected?.rowIndex === f.rowIndex && selected.direction === f.direction;
                const dirLabel = f.direction === 'from' ? 'Pickup' : 'Delivery';
                return (
                  <UnstyledButton
                    key={`${f.direction}-${f.rowIndex}`}
                    type="button"
                    onClick={() => {
                      setSelected({ rowIndex: f.rowIndex, direction: f.direction });
                      setSearchAddress(formatAddress(f));
                    }}
                    className={`${classes.el2} ${ isSelected ? classes.el3 : fixed ? classes.el4 : classes.el5 }`}
                  >
                    <Text component="span" display="inline-block" mr={6} px={6} py={2} bdrs="sm" tt="uppercase" className={classes.text4}>
                      {dirLabel}
                    </Text>
                    {formatAddress(f)}
                  </UnstyledButton>
                );
              })}
            </Box>
            <Box className={classes.box5}>
              {active ? (
                <>
                  <label className={classes.label1}>
                    Search Address
                  </label>
                  {isAu ? (
                    <HereAddressSearch
                      value={searchAddress}
                      onChange={setSearchAddress}
                      onFound={(lat, lng, label) => {
                        if (label) setSearchAddress(label);
                        saveCoords(lat, lng);
                      }}
                    />
                  ) : (
                    <PlacesAutocompleteInput
                      apiKey={googleMapsKey}
                      value={searchAddress}
                      onChange={setSearchAddress}
                      isUsTenant={isUs}
                      countryCode={auth.countryCode}
                      onPlaceSelected={(place) => {
                        setSearchAddress(place.formatted);
                        saveCoords(place.lat, place.lng);
                      }}
                      placeholder="Type a corrected address..."
                    />
                  )}
                  <MapPane
                    apiKey={googleMapsKey}
                    isUsTenant={isUs}
                    countryCode={auth.countryCode}
                    lat={active.latitude ? Number(active.latitude) : null}
                    lng={active.longitude ? Number(active.longitude) : null}
                    address={searchAddress}
                    onMove={saveCoords}
                  />
                  <Text component="p" className={classes.text5}>
                    Pick a suggestion, right-click the map, or drag the marker to update the pin.
                    Coordinates save automatically.
                  </Text>
                </>
              ) : (
                <Group gap={0} justify="center" wrap="nowrap" bd="1px solid var(--dd-outline-variant)" bdrs="sm" p={24} ta="center" fz="xs" h="100%" className={classes.group1}>
                  Select a flagged address to fix.
                </Group>
              )}
            </Box>
          </SimpleGrid>
        )}
      </Box>
    </Modal>
  );
}

interface HereAddressSearchProps {
  value: string;
  onChange: (v: string) => void;
  onFound: (lat: number, lng: number, label: string | null) => void;
}

/**
 * AU: one HERE lookup (Australia only) with the map pin as the manual
 * fallback. No suburb list is offered; the matched suburb, state-side
 * detail and postcode are shown back as read-only text.
 */
function HereAddressSearch({ value, onChange, onFound }: HereAddressSearchProps) {
  const [busy, setBusy] = useState(false);
  const [found, setFound] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function search() {
    const q = value.trim();
    if (!q) return;
    setBusy(true);
    setError(null);
    setFound(null);
    try {
      const res = await addressService.forwardGeocode(q, hereCountryHint('AU'));
      if (!res.found || res.lat == null || res.lng == null) {
        setError('No match in Australia. Try a more specific address, or move the pin on the map.');
        return;
      }
      const detail = [res.suburb, res.postCode].filter(Boolean).join(' ');
      setFound(detail || res.formattedAddress || null);
      onFound(res.lat, res.lng, res.formattedAddress ?? null);
    } catch {
      setError('The address search failed. Move the pin on the map instead.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Box>
      <Group gap="xs" wrap="nowrap">
        <TextInput
          style={{ flex: 1 }}
          value={value}
          onChange={(e) => onChange(e.currentTarget.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void search(); } }}
          placeholder="Type a corrected address..."
          aria-label="Search address"
        />
        <Button onClick={() => void search()} disabled={busy || !value.trim()}>
          {busy ? 'Searching...' : 'Search'}
        </Button>
      </Group>
      {found && <Text size="sm" c="dimmed" mt={4}>Matched: {found}</Text>}
      {error && <Text size="sm" c="red" mt={4} role="alert">{error}</Text>}
    </Box>
  );
}

interface MapPaneProps {
  apiKey: string | null;
  isUsTenant: boolean;
  countryCode?: string | null;
  lat: number | null;
  lng: number | null;
  address: string;
  onMove: (lat: number, lng: number) => void;
}

/**
 * MapPane - dynamically imports @vis.gl/react-google-maps so the module
 * only loads when the modal actually renders a flagged address. Falls back
 * to a lat/lng input pair when the API key or the package is missing.
 */
// "612" and "0612" are the same NZ postcode once Excel strips the zero.
function digitsOnly(v: string | null | undefined): string {
  return String(v ?? '').replace(/[^0-9]/g, '').replace(/^0+/, '');
}

function MapPane({ apiKey, isUsTenant, countryCode, lat, lng, address, onMove }: MapPaneProps) {
  const [MapModule, setMapModule] = useState<any | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [manualLat, setManualLat] = useState(lat != null ? String(lat) : '');
  const [manualLng, setManualLng] = useState(lng != null ? String(lng) : '');

  useEffect(() => {
    setManualLat(lat != null ? String(lat) : '');
    setManualLng(lng != null ? String(lng) : '');
  }, [lat, lng]);

  useEffect(() => {
    if (!apiKey) return;
    let cancelled = false;
    // Dynamic import so the ~85 KB @vis.gl/react-google-maps bundle only
    // loads when the operator actually hits Step 4 with flagged addresses.
    // Vite emits it as a separate chunk (app-[name].js in the dist folder).
    (async () => {
      try {
        const mod = await import('@vis.gl/react-google-maps');
        if (!cancelled) setMapModule(mod);
      } catch (e) {
        if (!cancelled) setLoadError((e as Error).message);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [apiKey]);

  const canRenderMap = !!apiKey && !!MapModule && !loadError;

  if (!canRenderMap) {
    return (
      <Box bd="1px solid var(--dd-outline-variant)" bdrs="sm" p="sm" className={classes.box6}>
        <Text component="p" c="orange" className={classes.text6}>
          {apiKey
            ? 'Map failed to load. Enter coordinates manually.'
            : 'Google Maps API key not configured. Enter coordinates manually.'}
        </Text>
        <label className={classes.label2}>
          Latitude
          <TextInput type="text" value={manualLat} onChange={(e) => setManualLat(e.target.value)} size="xs" w="100%" mt={2} />
        </label>
        <label className={classes.label2}>
          Longitude
          <TextInput type="text" value={manualLng} onChange={(e) => setManualLng(e.target.value)} size="xs" w="100%" mt={2} />
        </label>
        <Button
          variant="primary"
          size="sm"
          onClick={() => {
            const la = Number(manualLat);
            const ln = Number(manualLng);
            if (!Number.isFinite(la) || !Number.isFinite(ln)) return;
            onMove(la, ln);
          }}
        >
          Save Coordinates
        </Button>
      </Box>
    );
  }

  const { APIProvider, Map, AdvancedMarker } = MapModule;
  const fallback = tenantMapCentre(isUsTenant, countryCode);
  const centre = { lat: lat ?? fallback.lat, lng: lng ?? fallback.lng };
  return (
    <Box h={256} bdrs="sm" bd="1px solid var(--dd-outline-variant)" className={classes.box7}>
      <APIProvider apiKey={apiKey}>
        <Map
          mapId="bulk-import-fix-address"
          defaultCenter={centre}
          defaultZoom={14}
          gestureHandling="greedy"
          onClick={(e: any) => {
            if (e?.detail?.latLng) {
              onMove(e.detail.latLng.lat, e.detail.latLng.lng);
            }
          }}
        >
          {lat != null && lng != null && (
            <AdvancedMarker
              position={{ lat, lng }}
              draggable
              onDragEnd={(e: any) => {
                const p = e?.latLng;
                if (!p) return;
                const la = typeof p.lat === 'function' ? p.lat() : p.lat;
                const ln = typeof p.lng === 'function' ? p.lng() : p.lng;
                onMove(la, ln);
              }}
            />
          )}
        </Map>
      </APIProvider>
      {address && (
        <Box px={8} py={4} className={classes.box8}>Searching: {address}</Box>
      )}
    </Box>
  );
}

interface PlaceHit {
  formatted: string;
  lat: number;
  lng: number;
}

interface PlacesAutocompleteInputProps {
  apiKey: string | null;
  value: string;
  onChange: (v: string) => void;
  isUsTenant: boolean;
  countryCode?: string | null;
  onPlaceSelected: (place: PlaceHit) => void;
  placeholder?: string;
}

/**
 * PlacesAutocompleteInput - dropdown-driven address search using Google
 * Places AutocompleteService + PlacesService. Mirrors the legacy
 * `ng-map-autocomplete` widget: 300 ms debounce, 5 suggestions, country
 * restriction by tenant. Falls back to a plain input when the API key is
 * missing or the module fails to load.
 *
 * Uses the browser-embedded google.maps global rather than a React hook so
 * we can keep the module in the same lazy-loaded bundle as the Map itself.
 */
function PlacesAutocompleteInput({
  apiKey,
  value,
  onChange,
  isUsTenant,
  countryCode,
  onPlaceSelected,
  placeholder,
}: PlacesAutocompleteInputProps) {
  const [suggestions, setSuggestions] = useState<
    Array<{ description: string; place_id: string }>
  >([]);
  const [open, setOpen] = useState(false);
  const [placesReady, setPlacesReady] = useState(false);
  const autoSvc = useRef<any>(null);
  const placesSvc = useRef<any>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  // Lazy-load the Places library once the input renders. Uses window.google
  // if already loaded by the Map's APIProvider; otherwise pulls a fresh
  // script tag from Google.
  useEffect(() => {
    if (!apiKey || placesReady) return;
    let cancelled = false;
    const load = async () => {
      // If google.maps is already present (Map component initialised it)
      // just wait for the places library to be importable.
      const w = window as any;
      if (w.google?.maps?.places) {
        setPlacesReady(true);
        return;
      }
      // Otherwise inject the loader. Places is included in the standard
      // Maps JS API script when libraries=places is set.
      const existing = document.querySelector(`script[data-places-loader="1"]`);
      if (existing) {
        // Poll for readiness (script already loading).
        const wait = () => {
          if (cancelled) return;
          if ((window as any).google?.maps?.places) setPlacesReady(true);
          else window.setTimeout(wait, 100);
        };
        wait();
        return;
      }
      const script = document.createElement('script');
      script.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(apiKey)}&libraries=places&loading=async`;
      script.async = true;
      script.defer = true;
      script.setAttribute('data-places-loader', '1');
      script.onload = () => {
        if (!cancelled) setPlacesReady(true);
      };
      document.head.appendChild(script);
    };
    load();
    return () => {
      cancelled = true;
    };
  }, [apiKey, placesReady]);

  useEffect(() => {
    if (!placesReady) return;
    const g = (window as any).google;
    if (!g?.maps?.places) return;
    autoSvc.current = new g.maps.places.AutocompleteService();
    // PlacesService needs an attachment DOM node - a hidden div works.
    const hidden = document.createElement('div');
    placesSvc.current = new g.maps.places.PlacesService(hidden);
  }, [placesReady]);

  // Debounced predictions.
  useEffect(() => {
    const q = value.trim();
    if (!placesReady || q.length < 3 || !autoSvc.current) {
      setSuggestions([]);
      return;
    }
    const handle = window.setTimeout(() => {
      autoSvc.current.getPlacePredictions(
        {
          input: q,
          componentRestrictions: { country: isAuCountry(countryCode) ? 'au' : isUsTenant ? 'us' : 'nz' },
        },
        (results: any[] | null) => {
          setSuggestions(
            (results ?? []).slice(0, 5).map((r) => ({
              description: r.description,
              place_id: r.place_id,
            }))
          );
        }
      );
    }, 300);
    return () => window.clearTimeout(handle);
  }, [value, isUsTenant, countryCode, placesReady]);

  // Close on outside click.
  useEffect(() => {
    if (!open) return;
    const onClick = (e: MouseEvent) => {
      if (!containerRef.current) return;
      if (!containerRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onClick);
    return () => document.removeEventListener('mousedown', onClick);
  }, [open]);

  const pick = (placeId: string, description: string) => {
    if (!placesSvc.current) return;
    placesSvc.current.getDetails(
      { placeId, fields: ['geometry', 'formatted_address'] },
      (res: any) => {
        if (!res?.geometry?.location) return;
        const loc = res.geometry.location;
        const lat = typeof loc.lat === 'function' ? loc.lat() : loc.lat;
        const lng = typeof loc.lng === 'function' ? loc.lng() : loc.lng;
        onPlaceSelected({
          formatted: res.formatted_address ?? description,
          lat,
          lng,
        });
        setOpen(false);
        setSuggestions([]);
      }
    );
  };

  return (
    <Box ref={containerRef} pos="relative">
      <TextInput type="text" value={value} placeholder={placeholder ?? 'Type a corrected address...'} onChange={(e) => {
          onChange(e.target.value);
          setOpen(true);
        }} onFocus={() => setOpen(true)} size="sm" w="100%" />
      {open && suggestions.length > 0 && (
        <ul
          className={classes.suggestions}
          role="listbox"
        >
          {suggestions.map((s) => (
            <li
              key={s.place_id}
              role="option"
              onMouseDown={(e) => {
                e.preventDefault();
                pick(s.place_id, s.description);
              }} className={classes.el1}
            >
              {s.description}
            </li>
          ))}
        </ul>
      )}
      {!apiKey && (
        <Text component="p" c="orange" mt={4} className={classes.text7}>
          Places search unavailable (no Google Maps key configured).
        </Text>
      )}
    </Box>
  );
}
