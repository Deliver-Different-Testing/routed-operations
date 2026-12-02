import { Checkbox, NativeSelect, TextInput, Box, Text, Group } from '@mantine/core';
import type { BulkPolygon, PolygonAppCode } from '../../services/bulkPolygonService';
import type { ZipcodeLookup } from '../../services/recurringRouteService';
import type { RatingZoneDepot } from '../../services/zoneService';
import type { PolygonFilterState } from '../../lib/polygonFilters';
import type { SetStateAction } from 'react';
import { PolygonBulkHeader } from '../polygon/PolygonBulkHeader';
import { APP_META, clearFilters, isPerimeter, zoneText } from '../../lib/polygonFilters';
import { NO_LAYER, groupByLayer, layerNames, layerOf, polygonColour } from '../../lib/polygonLayers';
import { MAX_EDIT_HANDLE_VERTICES, POLYGON_PALETTE } from './constants';
import { PolygonAppBadges } from '../polygon/PolygonUsedBy';
import { bulkPolygonService, formatOverlapPct, parsePartiallyIncludedZips, splitTouchedZips } from '../../services/bulkPolygonService';
import { formatAuditDate } from './geometry';
import classes from './PolygonSidebar.module.css';

export interface PolygonSidebarProps {
  bulkAppsBusy: boolean;
  commitLayer: (p: BulkPolygon, value: string) => Promise<void>;
  converting: ZipcodeLookup;
  editingId: number;
  layerEditing: { polygonId: number; value: string; };
  loadZip: (z: ZipcodeLookup) => Promise<void>;
  matchingIds: Set<number>;
  matchingPolygons: BulkPolygon[];
  mode: "view" | "drawing" | "lassoing" | "rectangling" | "circling" | "pending" | { edit: number; };
  openCardId: number;
  polygons: BulkPolygon[];
  prefetchedZones: RatingZoneDepot[];
  reloadPolygons: () => Promise<void>;
  removePolygon: (p: BulkPolygon) => Promise<void>;
  removeSelection: (id: number) => void;
  selected: ZipcodeLookup[];
  selectedPolygonList: BulkPolygon[];
  selectedPolygons: Set<number>;
  setAppOnSelected: (app: PolygonAppCode, on: boolean) => Promise<void>;
  setFilters: (value: SetStateAction<PolygonFilterState>) => void;
  setLayerEditing: (value: SetStateAction<{ polygonId: number; value: string; }>) => void;
  setOpenCardId: (value: SetStateAction<number>) => void;
  setSelectedPolygons: (value: SetStateAction<Set<number>>) => void;
  setZipSearch: (value: SetStateAction<string>) => void;
  setZonePlaceError: (value: SetStateAction<string>) => void;
  setZonePlacing: (value: SetStateAction<{ polygonId: number; groupId: number | null; zone: number | null; }>) => void;
  showIncludedZipsOnMap: (polygon: BulkPolygon) => Promise<void>;
  startEdit: (id: number) => void;
  stopEdit: () => void;
  togglePolygonSelected: (id: number) => void;
  useZipAsStartingShape: (z: ZipcodeLookup) => Promise<void>;
  zipLongLower: string;
  zipResults: ZipcodeLookup[];
  zipSearch: string;
  zipShortLower: string;
  zonePlaceError: string;
  zonePlacing: { polygonId: number; groupId: number | null; zone: number | null; };
  zoomToPolygon: (p: BulkPolygon) => void;
}

export function PolygonSidebar({
  bulkAppsBusy,
  commitLayer,
  converting,
  editingId,
  layerEditing,
  loadZip,
  matchingIds,
  matchingPolygons,
  mode,
  openCardId,
  polygons,
  prefetchedZones,
  reloadPolygons,
  removePolygon,
  removeSelection,
  selected,
  selectedPolygonList,
  selectedPolygons,
  setAppOnSelected,
  setFilters,
  setLayerEditing,
  setOpenCardId,
  setSelectedPolygons,
  setZipSearch,
  setZonePlaceError,
  setZonePlacing,
  showIncludedZipsOnMap,
  startEdit,
  stopEdit,
  togglePolygonSelected,
  useZipAsStartingShape,
  zipLongLower,
  zipResults,
  zipSearch,
  zipShortLower,
  zonePlaceError,
  zonePlacing,
  zoomToPolygon,
}: PolygonSidebarProps) {
  return (
    <Box w={288} className={classes.c1}>
          <Box p="sm" fz="xs" className={classes.c2}>
            <div>
              <Box tt="uppercase" mb={4} className={classes.c3}>
                Search {zipLongLower}s
              </Box>
              <TextInput
                size="xs" value={zipSearch} onChange={(e) => setZipSearch(e.target.value)}
                placeholder={`Type a ${zipShortLower} prefix...`}
              />
              {zipResults.length > 0 && (
                <ul className={classes.c4}>
                  {zipResults.map((z) => (
                    <li key={z.zipPolygonId}>
                      <button type="button" onClick={() => loadZip(z)}
                        className={classes.c5}>
                        {z.zip}
                        {z.latitude != null && <Text component="span" ml={4} className={classes.c6}>
                          ({Number(z.latitude).toFixed(2)}, {Number(z.longitude).toFixed(2)})
                        </Text>}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <div>
              <Box tt="uppercase" mb={4} className={classes.c3}>
                Selected {zipLongLower}s ({selected.length})
              </Box>
              {selected.length === 0 && (
                <Box fs="italic" className={classes.c7}>No {zipShortLower}s selected yet.</Box>
              )}
              <ul className={classes.c8}>
                {selected.map((z) => (
                  <li key={z.zipPolygonId} className={classes.c9}>
                    <Group gap={4} wrap="nowrap">
                      <Text component="span" flex={1} truncate>{z.zip}</Text>
                      <button type="button" onClick={() => removeSelection(z.zipPolygonId)}
                        className={classes.c10} title="Remove">x</button>
                    </Group>
                    <button
                      type="button"
                      onClick={() => useZipAsStartingShape(z)}
                      disabled={converting?.zipPolygonId === z.zipPolygonId || mode === 'drawing' || editingId != null}
                      className={classes.c11}
                      title="Copy this ZIP boundary into a new editable coverage polygon. The source ZIP is not modified."
                    >
                      {converting?.zipPolygonId === z.zipPolygonId
                        ? 'Creating coverage polygon...'
                        : 'Use as starting shape ->'}
                    </button>
                  </li>
                ))}
              </ul>
            </div>

            <div>
              <Group gap={4} wrap="nowrap" mb={4}>
                <Text component="span" tt="uppercase" flex={1} className={classes.c3}>
                  Coverage polygons ({polygons.length})
                </Text>
              </Group>
              {polygons.length === 0 && (
                <Box fs="italic" className={classes.c7}>
                  None yet. Click "+ Draw new polygon" or "Use as starting shape" on a loaded {zipShortLower}.
                </Box>
              )}
              {polygons.length > 0 && (
                <Box mb={4}>
                  <PolygonBulkHeader
                    matchingIds={matchingPolygons.map((p) => p.polygonId)}
                    selected={selectedPolygonList.filter((p) => matchingIds.has(p.polygonId))}
                    hiddenCount={selectedPolygonList.filter((p) => !matchingIds.has(p.polygonId)).length}
                    onSelectAll={() => setSelectedPolygons(new Set(matchingPolygons.map((p) => p.polygonId)))}
                    onClearSelection={() => setSelectedPolygons(new Set())}
                    onSetApp={(app, on) => { void setAppOnSelected(app, on); }}
                    busy={bulkAppsBusy}
                  />
                </Box>
              )}
              {polygons.length > 0 && matchingPolygons.length === 0 && (
                <Box fs="italic" className={classes.c7} data-testid="pb-no-match">
                  No polygons match.{' '}
                  <button type="button" onClick={() => setFilters((f) => clearFilters(f))}
                    className={classes.c12}>
                    Clear
                  </button>
                </Box>
              )}
              {/* Layer names offered by every layer input on the page. */}
              <datalist id="pb-layer-names">
                {layerNames(polygons).map((l) => <option key={l} value={l} />)}
              </datalist>
              {/* Grouped by layer (2026-11-12), showing only the polygons
                  that pass the filter bar, with a count per group. */}
              <ul className={classes.c13}>
                {groupByLayer(matchingPolygons).map((group) => {
                  const layerLabel = group.layer === NO_LAYER ? 'No layer' : group.layer;
                  return (
                    <li key={group.layer === NO_LAYER ? '\u0000no-layer' : group.layer}
                      data-testid="pb-layer-group" data-layer={group.layer}>
                      <Group gap={4} wrap="nowrap" px={4} py={2} bdrs="sm" className={classes.c14}>
                        <Text component="span" flex={1} truncate fw={600} tt="uppercase" className={classes.c15} title={layerLabel}>
                          {layerLabel}
                        </Text>
                        <Text component="span" className={classes.c16} data-testid="pb-layer-count">
                          {group.polygons.length}
                        </Text>
                      </Group>
                      <ul className={classes.c17}>
                {group.polygons.map((p) => {
                  const color = polygonColour(p, POLYGON_PALETTE);
                  const isChecked = selectedPolygons.has(p.polygonId);
                  const isEditing = editingId === p.polygonId;
                  const isCardOpen = openCardId === p.polygonId;
                  const zone = zoneText(p);
                  return (
                    <li key={p.polygonId}
                      data-testid="pb-polygon-row"
                      data-card-open={isCardOpen}
                      className={`${classes.c21} ${isEditing
                        ? classes.c18
                        : isCardOpen ? classes.c19 : classes.c20}`}>
                      <label className={classes.c22}>
                        <Checkbox size="xs" checked={isChecked} mt={2}
                          onChange={() => togglePolygonSelected(p.polygonId)} />
                        <span data-testid="pb-polygon-swatch" data-perimeter={isPerimeter(p)}
                          className={`${classes.c24} ${isPerimeter(p) ? classes.c23 : ''}`}
                          style={isPerimeter(p)
                            ? { borderColor: APP_META.PERIMETER.colour, background: 'transparent' }
                            : { background: color }} />
                        <Text component="span" flex={1} miw={0}>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.preventDefault();
                              // Select the polygon (adds to selection if not already selected).
                              setSelectedPolygons((prev) => {
                                if (prev.has(p.polygonId)) return prev;
                                const next = new Set(prev);
                                next.add(p.polygonId);
                                return next;
                              });
                              // Also pan / zoom the map to bring the shape into view.
                              zoomToPolygon(p);
                              // And open its card (review C6), in view mode only.
                              if (mode === 'view') setOpenCardId(p.polygonId);
                            }}
                            data-pb-row-name={p.polygonId}
                            className={classes.c25}
                            title="Click to select this polygon, zoom the map to it and open its card"
                          >{p.name}</button>
                          {zone && (
                            <Text component="span" display="block" truncate className={classes.c6} title={zone}>{zone}</Text>
                          )}
                        </Text>
                        <PolygonAppBadges apps={p.apps} />
                      </label>
                      {/* Layer chip + inline "move to layer" editor. */}
                      <Group gap={4} wrap="nowrap" ml="lg" mt={2}>
                        {layerEditing?.polygonId === p.polygonId ? (
                          <form className={classes.c26}
                            onSubmit={(e) => { e.preventDefault(); void commitLayer(p, layerEditing.value); }}>
                            <TextInput size="xs" list="pb-layer-names" autoFocus
                              aria-label={`Layer for ${p.name}`}
                              value={layerEditing.value}
                              onChange={(e) => setLayerEditing({ polygonId: p.polygonId, value: e.target.value })}
                              onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); setLayerEditing(null); } }}
                              placeholder="Layer name (blank = none)"
                              w={144} />
                            <button type="submit" className={classes.c27}>Save</button>
                            <button type="button" onClick={() => setLayerEditing(null)}
                              className={classes.c28}>Cancel</button>
                          </form>
                        ) : (
                          <button type="button"
                            onClick={() => setLayerEditing({ polygonId: p.polygonId, value: layerOf(p) })}
                            className={classes.c29}
                            title="Move this polygon to a layer (type a new name or pick an existing one)">
                            {layerOf(p) === NO_LAYER ? '+ Layer' : `Layer: ${layerOf(p)}`}
                          </button>
                        )}
                      </Group>
                      {p.sourceType === 1 && p.sourceCode && (
                        <Box ml="lg" mt={2}>
                          <Text component="span" display="inline-block" px={6} py={2} bdrs="sm" fw={600} className={classes.c30}>
                            from ZIP {p.sourceCode}
                          </Text>
                        </Box>
                      )}
                      <Box ml="lg" mt={2} className={classes.c6}>
                        {p.attachedRoutes && p.attachedRoutes.length > 0 ? (
                          <>
                            <span>attached to </span>
                            {p.attachedRoutes.map((r, i) => (
                              <span key={r.routeId}>
                                {i > 0 && <span>, </span>}
                                {/* Click jumps to the Recurring Routes page
                                    with the route's edit modal auto-opened
                                    via the ?edit=<id> URL param. */}
                                <a
                                  href={`/recurring-routes?edit=${r.routeId}`}
                                  className={classes.c31}
                                  title={`Open route "${r.routeName}" in the Recurring Routes editor`}
                                >
                                  {r.routeName || `Route #${r.routeId}`}
                                </a>
                              </span>
                            ))}
                          </>
                        ) : p.attachedRouteCount > 0 ? (
                          // Fallback for pre-2026-08-06 payloads that only
                          // carried the count. Should not fire once every
                          // pod is on the new build.
                          <span>attached to {p.attachedRouteCount} route(s)</span>
                        ) : (
                          <span>not attached to any route</span>
                        )}
                      </Box>
                      {/* Zone memberships (custom-polygons spec 3.1). A shape
                          is a member of a zone number inside a zone group,
                          exactly like a postcode; this is what makes it affect
                          bookability at all. Attaching a polygon to a SCHEDULE
                          never did (no SP read tblSchedulePolygon). */}
                      <Group gap={4} ml="lg" mt={2}>
                        {(p.zoneMemberships ?? []).map((m) => (
                          <Text key={m.id}
                            component="span" display="inline-flex" bdrs="sm" className={classes.c32}>
                            <Text component="span" pl={6} py={2}
                              title={`Zone ${m.zone} in ${m.depotName} / ${m.postcodeGroupName}`}>
                              Zone {m.zone} in {m.depotName} / {m.postcodeGroupName}
                            </Text>
                            <button type="button"
                              onClick={async () => {
                                await bulkPolygonService.removeFromZone(m.id);
                                await reloadPolygons();
                              }}
                              className={classes.c33}
                              title="Remove from this zone">x</button>
                          </Text>
                        ))}
                        {zonePlacing?.polygonId !== p.polygonId && (
                          <button type="button"
                            onClick={() => { setZonePlaceError(null); setZonePlacing({ polygonId: p.polygonId, groupId: null, zone: null }); }}
                            className={classes.c29}>
                            + Add to zone
                          </button>
                        )}
                      </Group>
                      {zonePlacing?.polygonId === p.polygonId && (
                        <Group gap={4} ml="lg" mt={4} p={6} bd="1px solid var(--dd-outline-variant)" bdrs="sm" className={classes.c34}>
                          <NativeSelect
                            size="xs"
                            value={zonePlacing.groupId ?? ''}
                            onChange={(e) => setZonePlacing({
                              ...zonePlacing,
                              groupId: e.target.value ? Number(e.target.value) : null,
                              zone: null,
                            })}>
                            <option value="">Zone group...</option>
                            {(prefetchedZones ?? []).flatMap((d) =>
                              d.groups
                                .filter((g) => g.groupId != null)
                                .map((g) => (
                                  <option key={`${d.depotId}-${g.groupId}`} value={g.groupId!}>
                                    {d.depotName} / {g.groupName}
                                  </option>
                                )))}
                          </NativeSelect>
                          <NativeSelect
                            size="xs"
                            value={zonePlacing.zone ?? ''}
                            disabled={zonePlacing.groupId == null}
                            onChange={(e) => setZonePlacing({
                              ...zonePlacing,
                              zone: e.target.value ? Number(e.target.value) : null,
                            })}>
                            <option value="">Zone...</option>
                            {(prefetchedZones ?? [])
                              .flatMap((d) => d.groups)
                              .find((g) => g.groupId === zonePlacing.groupId)
                              ?.zones.map((z) => (
                                <option key={z.zone} value={z.zone}>Zone {z.zone}</option>
                              ))}
                          </NativeSelect>
                          <button type="button"
                            disabled={zonePlacing.groupId == null || zonePlacing.zone == null}
                            onClick={async () => {
                              try {
                                setZonePlaceError(null);
                                await bulkPolygonService.addToZone(
                                  p.polygonId, zonePlacing.groupId!, zonePlacing.zone!);
                                setZonePlacing(null);
                                await reloadPolygons();
                              } catch (err) {
                                // The server refuses an overlap with a shape in
                                // a different zone of the same group and names
                                // it (spec 3.6). Surface that verbatim.
                                setZonePlaceError(err instanceof Error ? err.message : 'Could not add to zone.');
                              }
                            }}
                            className={classes.c35}>
                            Add
                          </button>
                          <button type="button"
                            onClick={() => { setZonePlacing(null); setZonePlaceError(null); }}
                            className={classes.c36}>
                            Cancel
                          </button>
                          {zonePlaceError && (
                            <Box w="100%" c="red" mt={2} className={classes.c37}>{zonePlaceError}</Box>
                          )}
                        </Group>
                      )}
                      {/* Zone / postcode-group / schedule bindings.
                          Populated by BulkPolygonService.GetAllAsync
                          (Phase 5 zoneNameId/postcodeGroupId +
                          Phase 8 schedule junction). Chips let the
                          operator see every binding at a glance
                          without opening the Zone Groups tab. Fields
                          are defensively defaulted because existing
                          test fixtures (pre-Phase-8) omit them. */}
                      {(p.zoneNameId != null || p.postcodeGroupId != null || (p.attachedScheduleNames?.length ?? 0) > 0) && (
                        <Group gap={4} align="stretch" ml="lg" mt={2}>
                          {p.zoneNameId != null && (
                            <Text component="span" display="inline-flex" px={6} py={2} fw={500} className={classes.c38}
                              title={`Bound to zone: ${p.zoneNameName ?? `#${p.zoneNameId}`}`}>
                              zone {p.zoneNameName ?? `#${p.zoneNameId}`}
                            </Text>
                          )}
                          {p.postcodeGroupId != null && (
                            <Text component="span" display="inline-flex" px={6} py={2} fw={500} className={classes.c39}
                              title={`Bound to group: ${p.postcodeGroupName ?? `#${p.postcodeGroupId}`}`}>
                              group {p.postcodeGroupName ?? `#${p.postcodeGroupId}`}
                            </Text>
                          )}
                          {(p.attachedScheduleNames?.length ?? 0) > 0 && (
                            <Text component="span" display="inline-flex" px={6} py={2} fw={500} className={classes.c40}
                              title={`Bound to schedules: ${p.attachedScheduleNames.join(', ')}`}>
                              {p.attachedScheduleNames.length} schedule{p.attachedScheduleNames.length === 1 ? '' : 's'}
                            </Text>
                          )}
                        </Group>
                      )}
                      {(() => {
                        // Touched postcodes (spec 4.3): every BulkRunPolygonZip
                        // row, split into fully and partly covered. Polygons
                        // whose overlay never wrote rows keep the old list.
                        const { full, partial } = splitTouchedZips(p.touchedZips);
                        if (full.length + partial.length > 0) {
                          const plural = (n: number) => `${zipShortLower}${n === 1 ? '' : 's'}`;
                          return (
                            <Box ml="lg" mt={4} data-testid={`touched-zips-${p.polygonId}`}>
                              <Group gap={4} wrap="nowrap" mb={2}>
                                <Text component="span" tt="uppercase" className={classes.c41}>
                                  Fully covers {full.length} {plural(full.length)} · partly covers {partial.length}
                                </Text>
                                <button type="button"
                                  onClick={() => showIncludedZipsOnMap(p)}
                                  className={classes.c42}
                                  title={`Load the ${full.length + partial.length} ${zipShortLower} boundar${full.length + partial.length === 1 ? 'y' : 'ies'} onto the map. Partly covered ones are shaded lighter.`}>
                                  Show on map
                                </button>
                              </Group>
                              {full.length > 0 && (
                                <Group gap={2} align="stretch">
                                  {full.slice(0, 12).map((z) => (
                                    <Text key={z}
                                      component="span" display="inline-block" px={4} py={2} bdrs="sm" className={classes.c30}
                                    >{z}</Text>
                                  ))}
                                  {full.length > 12 && (
                                    <Text component="span" display="inline-block" px={4} py={2} className={classes.c43}
                                      title={full.slice(12).join(', ')}
                                    >+{full.length - 12} more</Text>
                                  )}
                                </Group>
                              )}
                              {partial.length > 0 && (
                                <>
                                  <Box mt={2} fs="italic" className={classes.c16}>
                                    Partly covered, address checked against the line:
                                  </Box>
                                  <Group gap={2} align="stretch">
                                    {partial.slice(0, 12).map((z) => (
                                      <Text key={z.zip}
                                        component="span" display="inline-block" px={4} py={2} bdrs="sm" bd="1px solid var(--dd-outline-variant)" className={classes.c44}
                                        title={`${z.zip}: ${formatOverlapPct(z.overlapPct)} inside the shape. Address checked against the line.`}
                                      >{z.zip} {formatOverlapPct(z.overlapPct)}</Text>
                                    ))}
                                    {partial.length > 12 && (
                                      <Text component="span" display="inline-block" px={4} py={2} className={classes.c43}
                                        title={partial.slice(12).map((z) => `${z.zip} ${formatOverlapPct(z.overlapPct)}`).join(', ')}
                                      >+{partial.length - 12} more</Text>
                                    )}
                                  </Group>
                                </>
                              )}
                            </Box>
                          );
                        }
                        const includedZips = parsePartiallyIncludedZips(p.partiallyIncludedZips);
                        if (includedZips.length === 0) return null;
                        return (
                          <Box ml="lg" mt={4}>
                            <Group gap={4} wrap="nowrap" mb={2}>
                              <Text component="span" tt="uppercase" className={classes.c41}>
                                Covers {includedZips.length} {zipShortLower}{includedZips.length === 1 ? '' : 's'}
                              </Text>
                              <button type="button"
                                onClick={() => showIncludedZipsOnMap(p)}
                                className={classes.c42}
                                title={`Load the ${includedZips.length} ${zipShortLower} boundar${includedZips.length === 1 ? 'y' : 'ies'} onto the map for visual confirmation`}>
                                Show on map
                              </button>
                            </Group>
                            <Group gap={2} align="stretch">
                              {includedZips.slice(0, 12).map((z) => (
                                <Text key={z}
                                  component="span" display="inline-block" px={4} py={2} bdrs="sm" className={classes.c30}
                                >{z}</Text>
                              ))}
                              {includedZips.length > 12 && (
                                <Text component="span" display="inline-block" px={4} py={2} className={classes.c43}
                                  title={includedZips.slice(12).join(', ')}
                                >+{includedZips.length - 12} more</Text>
                              )}
                            </Group>
                          </Box>
                        );
                      })()}
                      <Box
                        ml="lg" mt={2} className={classes.c6}
                        title={
                          `Created by ${p.createdBy} on ${formatAuditDate(p.createdUtc)}`
                          + (p.lastModifiedUtc
                            ? `\nLast updated by ${p.updatedBy ?? '(unknown)'} on ${formatAuditDate(p.lastModifiedUtc)}`
                            : '\nNever updated since creation')
                        }
                      >
                        {p.lastModifiedUtc
                          ? `updated by ${p.updatedBy ?? '(unknown)'} - ${formatAuditDate(p.lastModifiedUtc)}`
                          : `created by ${p.createdBy} - ${formatAuditDate(p.createdUtc)}`}
                      </Box>
                      {p.points.length > MAX_EDIT_HANDLE_VERTICES && (
                        <Box ml="lg" mt={2} c="orange" fs="italic" className={classes.c37}>
                          {p.points.length} vertices - too many for direct edit. Reshape via Cut / Add / Clip.
                        </Box>
                      )}
                      <Group gap={4} align="stretch" ml="lg" mt={4}>
                        {isEditing
                          ? <button className={classes.c45}
                              onClick={stopEdit}>Done editing</button>
                          : <button className={classes.c46}
                              onClick={() => startEdit(p.polygonId)}
                              disabled={mode === 'drawing' || p.points.length > MAX_EDIT_HANDLE_VERTICES}
                              title={p.points.length > MAX_EDIT_HANDLE_VERTICES ? 'Too many vertices - use Cut/Add/Clip in edit mode instead' : undefined}>Edit shape</button>}
                        <button className={classes.c47}
                          onClick={() => removePolygon(p)}>Remove</button>
                      </Group>
                    </li>
                  );
                })}
                      </ul>
                    </li>
                  );
                })}
              </ul>
            </div>
          </Box>
        </Box>
  );
}
