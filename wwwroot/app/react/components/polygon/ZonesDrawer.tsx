import { useEffect, useMemo, useState } from 'react';
import { zoneService, type RatingZoneDepot } from '../../services/zoneService';
import { useToast } from '../../context/ToastContext';
import { postcodeLabel } from '../../lib/tenantLabels';
import { Button } from '../common/Button';
import { ActionIcon, TextInput, Box, Stack, Group, Text } from '@mantine/core';
import classes from './ZonesDrawer.module.css';
/** Depot-level label helper. Each depot carries its own countryCode so we
 *  can render US and NZ tenants side-by-side (rare but supported) with
 *  the right wording per row. Lowercase output for use in count phrases
 *  like "29 zips" / "24 postcodes"; capitalize at the call site if needed. */
function zipTermForDepot(countryCode: string, count: number): string {
  const isUs = countryCode?.toUpperCase() === 'US';
  const base = postcodeLabel(isUs, true).toLowerCase();
  return count === 1 ? base : `${base}s`;
}

interface ZonesDrawerProps {
  open: boolean;
  onClose: () => void;
  /** Handler for the "Show on map" button on each zone card. Given a list
   *  of zip strings + a human context label, the parent Polygon Builder
   *  resolves them to ZipPolygon shapes and highlights them on the map. */
  onShowZipsOnMap?: (zips: string[], contextLabel: string) => void;
  /** Prefetched zones payload from the parent. When present, the drawer
   *  opens instantly with data already in hand and skips the internal
   *  fetch entirely. Refresh button still hits the network on demand.
   *  Passing `null` means "parent tried to prefetch but the request
   *  hasn't landed yet" - drawer will fall back to its own on-open fetch.
   *  Passing `undefined` means the parent isn't managing prefetch at all
   *  (preserves the original standalone behaviour for other callers). */
  prefetchedDepots?: RatingZoneDepot[] | null;
}

/**
 * Right-side slide-in drawer surfacing the tenant's rating geography for
 * the Polygon Builder. Depot -> postcode group (with optional US zone
 * name) -> zone number -> postcodes/ZIPs. Read-only, no edits (spec:
 * POLYGON-BUILDER-VIEW-ZONES-NZ-US-HANDOVER-2026-07-30).
 *
 * Fetches lazily on first open; keeps the fetched payload cached in
 * component state so re-opens don't hit the network again. Refresh button
 * clears the cache + refetches.
 *
 * Search filters client-side across depot name / group name / zone name /
 * zone number / postcode/ZIP simultaneously - fine because the largest
 * observed payload is ~4.5k rows and comes over gzipped as ~200KB.
 */
export function ZonesDrawer({ open, onClose, onShowZipsOnMap, prefetchedDepots }: ZonesDrawerProps) {
  const toast = useToast();
  // Seed from the prefetched payload if the parent supplied one. The parent
  // fires this fetch in the background right after the page settles, so
  // by the time the operator clicks "View Zones" the drawer opens with
  // data already in hand instead of showing a "Fetching…" state.
  const [depots, setDepots] = useState<RatingZoneDepot[] | null>(
    prefetchedDepots ?? null,
  );
  const [loading, setLoading] = useState(false);
  const [search, setSearch] = useState('');

  // Absorb the prefetched payload if it arrives after the drawer has
  // already mounted with null (i.e. the operator clicks View Zones before
  // the background fetch completes). Once we have local state, ignore
  // subsequent parent updates - the internal state is the source of
  // truth after that (Refresh button lives here).
  useEffect(() => {
    if (prefetchedDepots && depots === null) setDepots(prefetchedDepots);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [prefetchedDepots]);

  const load = async () => {
    setLoading(true);
    try {
      const res = await zoneService.getRatingZones();
      setDepots(res.response ?? []);
    } catch (e) {
      toast.show((e as Error).message, 'error');
    } finally {
      setLoading(false);
    }
  };

  // Fetch on first open if nothing was prefetched. Subsequent opens read
  // from the cached state.
  useEffect(() => {
    if (open && depots === null && !loading) void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const filtered = useMemo(() => {
    if (!depots) return [];
    const needle = search.trim().toLowerCase();
    if (!needle) return depots;
    // Match at the postcode/zone/group/depot/zoneName level - keep any depot
    // that has at least one downstream match; prune out non-matching groups
    // and zones inside it so the drawer shows exactly what matched.
    return depots
      .map((d) => {
        const depotMatches = d.depotName.toLowerCase().includes(needle);
        const groups = d.groups
          .map((g) => {
            const groupMatches =
              g.groupName.toLowerCase().includes(needle) ||
              (g.zoneName?.toLowerCase().includes(needle) ?? false);
            const zones = g.zones
              .map((z) => {
                const zoneMatches = String(z.zone).includes(needle);
                const postcodes = z.postcodes.filter((p) =>
                  p.toLowerCase().includes(needle),
                );
                if (depotMatches || groupMatches || zoneMatches) return z;
                if (postcodes.length > 0) return { ...z, postcodes };
                return null;
              })
              .filter((z): z is NonNullable<typeof z> => z !== null);
            if (depotMatches || groupMatches) return { ...g, zones };
            if (zones.length > 0) return { ...g, zones };
            return null;
          })
          .filter((g): g is NonNullable<typeof g> => g !== null);
        if (depotMatches) return { ...d, groups };
        if (groups.length > 0) return { ...d, groups };
        return null;
      })
      .filter((d): d is RatingZoneDepot => d !== null);
  }, [depots, search]);

  if (!open) return null;

  return (
    <Box
      pos="fixed" inset={0} className={classes.c1}
      role="dialog"
      aria-label="Rating postcodes / ZIPs"
    >
      {/* Backdrop */}
      <Box
        pos="absolute" inset={0} className={classes.c2}
        onClick={onClose}
        data-zones-drawer-backdrop="true"
      />
      {/* Panel */}
      <Stack
        gap={0} pos="absolute" top={0} right={0} h="100%" w={384} className={classes.c3}
        onClick={(e) => e.stopPropagation()}
      >
        <Group gap={0} justify="space-between" wrap="nowrap" px="sm" py={8} className={classes.c4}>
          <div>
            <Box fz="sm" fw={600} className={classes.c5}>
              Rating postcodes / ZIPs
            </Box>
            <Box className={classes.c6}>
              Live rating postcode / ZIP mappings from Client Manager for this tenant.
            </Box>
          </div>
          <ActionIcon variant="subtle" color="gray" size="sm" onClick={onClose} aria-label="Close">
            X
          </ActionIcon>
        </Group>

        <Box px="sm" py={8} className={classes.c7}>
          <TextInput type="text" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search depot, group, zone, ZIP or postcode…" size="xs" w="100%" />
          <Group gap={8} wrap="nowrap">
            <Text component="span" className={classes.c6}>
              {depots === null
                ? 'Loading…'
                : `${filtered.length} depot${filtered.length === 1 ? '' : 's'} shown / ${depots.length} total`}
            </Text>
            <Box flex={1} />
            <Button variant="neutral" size="sm" onClick={load} disabled={loading}>
              {loading ? 'Loading…' : 'Refresh'}
            </Button>
          </Group>
        </Box>

        <Box flex={1} p="sm" className={classes.c8}>
          {depots === null && loading && (
            <Box ta="center" fs="italic" fz="xs" py={24} className={classes.c9}>
              Fetching rating geography…
            </Box>
          )}
          {depots !== null && depots.length === 0 && (
            <Box ta="center" fs="italic" fz="xs" py={24} className={classes.c9}>
              No rating geography configured for this tenant.
            </Box>
          )}
          {depots !== null && depots.length > 0 && filtered.length === 0 && (
            <Box ta="center" fs="italic" fz="xs" py={24} className={classes.c9}>
              No matches for "{search}"
            </Box>
          )}
          {filtered.map((d) => (
            <DepotCard key={d.depotId} depot={d} onShowZipsOnMap={onShowZipsOnMap} />
          ))}
        </Box>
      </Stack>
    </Box>
  );
}

function DepotCard({
  depot,
  onShowZipsOnMap,
}: {
  depot: RatingZoneDepot;
  onShowZipsOnMap?: (zips: string[], contextLabel: string) => void;
}) {
  return (
    <Box bd="1px solid var(--dd-outline-variant)" bdrs="sm" className={classes.c10}>
      <Box px={8} py={6} className={classes.c11}>
        <Group gap={8} wrap="nowrap">
          <Box fz="xs" fw={600} className={classes.c5}>
            {depot.depotName}
          </Box>
          <Text component="span" px={6} py={2} bdrs="sm" className={classes.c12}>
            {depot.countryCode}
          </Text>
          <Box flex={1} />
          <Text component="span" className={classes.c6}>
            {depot.postcodeCount} {zipTermForDepot(depot.countryCode, depot.postcodeCount)}
          </Text>
        </Group>
      </Box>
      <Box p={8} className={classes.c13}>
        {depot.groups.map((g) => {
          // Pick the best "primary label" for this group card. US tenants
          // usually don't populate ZoneZipGroupId so `groupName` falls back
          // to "(no group)"; ZoneName is the meaningful thing to show.
          // Rule:
          //   - if we have a zoneName (US path), promote it as the primary label
          //   - else if we have a real groupId, use groupName
          //   - else hide the label entirely and let the zone rows carry the info
          const hasRealGroup = g.groupId != null;
          const primaryLabel = g.zoneName ?? (hasRealGroup ? g.groupName : null);
          const secondaryLabel = g.zoneName && hasRealGroup ? g.groupName : null;
          return (
            <Box
              key={`${g.groupId ?? 'ungrouped'}-${g.zoneName ?? ''}`}
              bd="1px solid var(--dd-outline-variant)" bdrs="sm" className={classes.c14}
            >
              {primaryLabel && (
                <Box px={8} py={4} className={classes.c11}>
                  <Box fw={500} className={classes.c15}>
                    {primaryLabel}
                  </Box>
                  {secondaryLabel && (
                    <Box className={classes.c6}>{secondaryLabel}</Box>
                  )}
                  <Box className={classes.c16}>
                    {g.postcodeCount} {zipTermForDepot(depot.countryCode, g.postcodeCount)}
                  </Box>
                </Box>
              )}
              <Box p={6} className={classes.c17}>
                {g.zones.map((z) => {
                  // Whole row is clickable when the parent wired
                  // onShowZipsOnMap. Click focuses the map on this zone's
                  // zips (replaces previous highlight + fitBounds). Text is
                  // still selectable via double-click-drag inside the browser.
                  const clickable = !!onShowZipsOnMap;
                  const contextLabel = `${depot.depotName}${primaryLabel ? ` -> ${primaryLabel}` : ''} -> Zone ${z.zone}`;
                  return (
                    <div
                      key={z.zone}
                      role={clickable ? 'button' : undefined}
                      tabIndex={clickable ? 0 : undefined}
                      title={clickable
                        ? `Focus the ${z.postcodes.length} ${zipTermForDepot(depot.countryCode, z.postcodes.length)} in this zone on the map`
                        : undefined}
                      onClick={clickable
                        ? () => onShowZipsOnMap!(z.postcodes, contextLabel)
                        : undefined}
                      onKeyDown={clickable
                        ? (e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault();
                              onShowZipsOnMap!(z.postcodes, contextLabel);
                            }
                          }
                        : undefined}
                      className={`${classes.c19} ${
                        clickable
                          ? classes.c18
                          : ''
                      }`}
                    >
                      <Box px={6} py={2} bdrs="sm" bg="var(--mantine-color-orange-light)" fw={500} className={classes.c20}>
                        Zone {z.zone}
                      </Box>
                      <Box flex={1} className={classes.c21}>
                        {z.postcodes.join(', ')}
                        {/* Polygon members, after the postcodes, so the zone
                            reads as one coverage set (custom-polygons spec
                            3.2). A shape here extends the zone to addresses
                            whose postcode is in no zone at all; it never
                            overrides a postcode that already has one. */}
                        {(z.polygons?.length ?? 0) > 0 && (
                          <Text component="span" display="inline-flex" ml={4} className={classes.c22}>
                            {z.polygons!.map((poly) => (
                              <Text key={poly.polygonId}
                                component="span" display="inline-flex" px={6} py={2} bdrs="sm" bd="1px solid var(--dd-outline-variant)" className={classes.c23}
                                style={{
                                  backgroundColor: `${poly.colorHex ?? '#7c3aed'}26`,
                                  borderColor: `${poly.colorHex ?? '#7c3aed'}80`,
                                }}
                                title={`Custom polygon "${poly.name}" is in this zone`}>
                                <Text component="span" display="inline-block" w={8} h={8} bdrs="xs"
                                  style={{ backgroundColor: poly.colorHex ?? '#7c3aed' }} />
                                {poly.name}
                              </Text>
                            ))}
                          </Text>
                        )}
                      </Box>
                    </div>
                  );
                })}
              </Box>
            </Box>
          );
        })}
      </Box>
    </Box>
  );
}
