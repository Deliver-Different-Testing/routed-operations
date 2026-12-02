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
    <div className="w-72 border-r border-[color:var(--dd-outline-variant)] overflow-y-auto">
          <div className="p-3 space-y-4 text-xs">
            <div>
              <div className="text-[color:var(--mantine-color-text)] text-[10px] uppercase tracking-wide mb-1">
                Search {zipLongLower}s
              </div>
              <input
                type="text" value={zipSearch} onChange={(e) => setZipSearch(e.target.value)}
                className="w-full border border-[color:var(--dd-outline-variant)] rounded px-2 py-1 text-xs"
                placeholder={`Type a ${zipShortLower} prefix...`}
              />
              {zipResults.length > 0 && (
                <ul className="mt-1 max-h-40 overflow-auto border border-[color:var(--dd-outline-variant)] rounded bg-[color:var(--dd-surface-container)]">
                  {zipResults.map((z) => (
                    <li key={z.zipPolygonId}>
                      <button type="button" onClick={() => loadZip(z)}
                        className="w-full text-left px-2 py-1 hover:bg-[color:var(--dd-surface)]">
                        {z.zip}
                        {z.latitude != null && <span className="text-[10px] text-[color:var(--mantine-color-dimmed)] ml-1">
                          ({Number(z.latitude).toFixed(2)}, {Number(z.longitude).toFixed(2)})
                        </span>}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <div>
              <div className="text-[color:var(--mantine-color-text)] text-[10px] uppercase tracking-wide mb-1">
                Selected {zipLongLower}s ({selected.length})
              </div>
              {selected.length === 0 && (
                <div className="text-[color:var(--mantine-color-dimmed)] italic text-[10px]">No {zipShortLower}s selected yet.</div>
              )}
              <ul className="space-y-1">
                {selected.map((z) => (
                  <li key={z.zipPolygonId} className="px-2 py-1 rounded bg-[color:var(--mantine-primary-color-light)] space-y-1">
                    <div className="flex items-center gap-1">
                      <span className="flex-1 truncate">{z.zip}</span>
                      <button type="button" onClick={() => removeSelection(z.zipPolygonId)}
                        className="text-[color:var(--mantine-color-dimmed)] hover:text-error text-xs" title="Remove">x</button>
                    </div>
                    <button
                      type="button"
                      onClick={() => useZipAsStartingShape(z)}
                      disabled={converting?.zipPolygonId === z.zipPolygonId || mode === 'drawing' || editingId != null}
                      className="w-full text-[10px] font-semibold text-[color:var(--mantine-color-grape-text)] hover:underline disabled:opacity-40 disabled:no-underline text-left"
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
              <div className="flex items-center gap-1 mb-1">
                <span className="text-[color:var(--mantine-color-text)] text-[10px] uppercase tracking-wide flex-1">
                  Coverage polygons ({polygons.length})
                </span>
              </div>
              {polygons.length === 0 && (
                <div className="text-[color:var(--mantine-color-dimmed)] italic text-[10px]">
                  None yet. Click "+ Draw new polygon" or "Use as starting shape" on a loaded {zipShortLower}.
                </div>
              )}
              {polygons.length > 0 && (
                <div className="mb-1">
                  <PolygonBulkHeader
                    matchingIds={matchingPolygons.map((p) => p.polygonId)}
                    selected={selectedPolygonList.filter((p) => matchingIds.has(p.polygonId))}
                    hiddenCount={selectedPolygonList.filter((p) => !matchingIds.has(p.polygonId)).length}
                    onSelectAll={() => setSelectedPolygons(new Set(matchingPolygons.map((p) => p.polygonId)))}
                    onClearSelection={() => setSelectedPolygons(new Set())}
                    onSetApp={(app, on) => { void setAppOnSelected(app, on); }}
                    busy={bulkAppsBusy}
                  />
                </div>
              )}
              {polygons.length > 0 && matchingPolygons.length === 0 && (
                <div className="text-[color:var(--mantine-color-dimmed)] italic text-[10px]" data-testid="pb-no-match">
                  No polygons match.{' '}
                  <button type="button" onClick={() => setFilters((f) => clearFilters(f))}
                    className="not-italic font-semibold text-[color:var(--mantine-color-grape-text)] hover:underline">
                    Clear
                  </button>
                </div>
              )}
              {/* Layer names offered by every layer input on the page. */}
              <datalist id="pb-layer-names">
                {layerNames(polygons).map((l) => <option key={l} value={l} />)}
              </datalist>
              {/* Grouped by layer (2026-11-12), showing only the polygons
                  that pass the filter bar, with a count per group. */}
              <ul className="space-y-2">
                {groupByLayer(matchingPolygons).map((group) => {
                  const layerLabel = group.layer === NO_LAYER ? 'No layer' : group.layer;
                  return (
                    <li key={group.layer === NO_LAYER ? '\u0000no-layer' : group.layer}
                      data-testid="pb-layer-group" data-layer={group.layer}>
                      <div className="flex items-center gap-1 px-1 py-0.5 rounded bg-[color:color-mix(in_srgb,var(--dd-surface)_60%,transparent)]">
                        <span className="flex-1 truncate font-semibold text-[11px] uppercase tracking-wide" title={layerLabel}>
                          {layerLabel}
                        </span>
                        <span className="text-[9px] text-[color:var(--mantine-color-dimmed)]" data-testid="pb-layer-count">
                          {group.polygons.length}
                        </span>
                      </div>
                      <ul className="space-y-1 mt-1">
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
                      className={`px-2 py-1 rounded border ${isEditing
                        ? 'border-warning bg-warning/10'
                        : isCardOpen ? 'border-[color:var(--mantine-color-grape-filled)] bg-[color:var(--mantine-color-grape-light)]' : 'border-[color:var(--dd-outline-variant)]'}`}>
                      <label className="flex items-start gap-1.5">
                        <input type="checkbox" checked={isChecked} className="mt-0.5"
                          onChange={() => togglePolygonSelected(p.polygonId)} />
                        <span data-testid="pb-polygon-swatch" data-perimeter={isPerimeter(p)}
                          className={`mt-0.5 w-2.5 h-2.5 rounded-sm shrink-0 ${isPerimeter(p) ? 'border border-dashed' : ''}`}
                          style={isPerimeter(p)
                            ? { borderColor: APP_META.PERIMETER.colour, background: 'transparent' }
                            : { background: color }} />
                        <span className="flex-1 min-w-0">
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
                            className="block w-full truncate font-medium text-left hover:underline"
                            title="Click to select this polygon, zoom the map to it and open its card"
                          >{p.name}</button>
                          {zone && (
                            <span className="block truncate text-[10px] text-[color:var(--mantine-color-dimmed)]" title={zone}>{zone}</span>
                          )}
                        </span>
                        <PolygonAppBadges apps={p.apps} />
                      </label>
                      {/* Layer chip + inline "move to layer" editor. */}
                      <div className="ml-5 mt-0.5 flex items-center gap-1">
                        {layerEditing?.polygonId === p.polygonId ? (
                          <form className="flex items-center gap-1"
                            onSubmit={(e) => { e.preventDefault(); void commitLayer(p, layerEditing.value); }}>
                            <input type="text" list="pb-layer-names" autoFocus
                              aria-label={`Layer for ${p.name}`}
                              value={layerEditing.value}
                              onChange={(e) => setLayerEditing({ polygonId: p.polygonId, value: e.target.value })}
                              onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); setLayerEditing(null); } }}
                              placeholder="Layer name (blank = none)"
                              className="text-[10px] border border-[color:var(--dd-outline-variant)] rounded px-1 py-0.5 w-36" />
                            <button type="submit" className="text-[10px] px-1.5 py-0.5 rounded bg-[color:var(--mantine-primary-color-filled)] text-white">Save</button>
                            <button type="button" onClick={() => setLayerEditing(null)}
                              className="text-[10px] px-1 py-0.5 text-[color:var(--mantine-color-dimmed)] hover:text-[color:var(--mantine-color-text)]">Cancel</button>
                          </form>
                        ) : (
                          <button type="button"
                            onClick={() => setLayerEditing({ polygonId: p.polygonId, value: layerOf(p) })}
                            className="text-[9px] px-1.5 py-0.5 rounded border border-[color:var(--dd-outline-variant)] text-[color:var(--mantine-color-dimmed)] hover:text-[color:var(--mantine-color-text)]"
                            title="Move this polygon to a layer (type a new name or pick an existing one)">
                            {layerOf(p) === NO_LAYER ? '+ Layer' : `Layer: ${layerOf(p)}`}
                          </button>
                        )}
                      </div>
                      {p.sourceType === 1 && p.sourceCode && (
                        <div className="ml-5 mt-0.5">
                          <span className="inline-block px-1.5 py-0.5 rounded bg-[color:var(--mantine-primary-color-light)] text-[color:var(--mantine-color-text)] text-[9px] font-semibold">
                            from ZIP {p.sourceCode}
                          </span>
                        </div>
                      )}
                      <div className="ml-5 mt-0.5 text-[10px] text-[color:var(--mantine-color-dimmed)]">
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
                                  className="text-[color:var(--mantine-color-grape-text)] hover:underline font-semibold"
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
                      </div>
                      {/* Zone memberships (custom-polygons spec 3.1). A shape
                          is a member of a zone number inside a zone group,
                          exactly like a postcode; this is what makes it affect
                          bookability at all. Attaching a polygon to a SCHEDULE
                          never did (no SP read tblSchedulePolygon). */}
                      <div className="ml-5 mt-0.5 flex flex-wrap items-center gap-1">
                        {(p.zoneMemberships ?? []).map((m) => (
                          <span key={m.id}
                            className="inline-flex items-center gap-0.5 rounded bg-[color:var(--mantine-color-grape-light)] text-[color:var(--mantine-color-text)] text-[9px]">
                            <span className="pl-1.5 py-0.5"
                              title={`Zone ${m.zone} in ${m.depotName} / ${m.postcodeGroupName}`}>
                              Zone {m.zone} in {m.depotName} / {m.postcodeGroupName}
                            </span>
                            <button type="button"
                              onClick={async () => {
                                await bulkPolygonService.removeFromZone(m.id);
                                await reloadPolygons();
                              }}
                              className="px-1.5 py-0.5 hover:text-error font-bold"
                              title="Remove from this zone">x</button>
                          </span>
                        ))}
                        {zonePlacing?.polygonId !== p.polygonId && (
                          <button type="button"
                            onClick={() => { setZonePlaceError(null); setZonePlacing({ polygonId: p.polygonId, groupId: null, zone: null }); }}
                            className="text-[9px] px-1.5 py-0.5 rounded border border-[color:var(--dd-outline-variant)] text-[color:var(--mantine-color-dimmed)] hover:text-[color:var(--mantine-color-text)]">
                            + Add to zone
                          </button>
                        )}
                      </div>
                      {zonePlacing?.polygonId === p.polygonId && (
                        <div className="ml-5 mt-1 p-1.5 border border-[color:var(--dd-outline-variant)] rounded bg-[color:color-mix(in_srgb,var(--dd-surface)_50%,transparent)] flex flex-wrap items-center gap-1">
                          <select
                            className="text-[10px] border border-[color:var(--dd-outline-variant)] rounded px-1 py-0.5"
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
                          </select>
                          <select
                            className="text-[10px] border border-[color:var(--dd-outline-variant)] rounded px-1 py-0.5"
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
                          </select>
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
                            className="text-[10px] px-2 py-0.5 rounded bg-[color:var(--mantine-primary-color-filled)] text-white disabled:opacity-40">
                            Add
                          </button>
                          <button type="button"
                            onClick={() => { setZonePlacing(null); setZonePlaceError(null); }}
                            className="text-[10px] px-1.5 py-0.5 text-[color:var(--mantine-color-dimmed)] hover:text-[color:var(--mantine-color-text)]">
                            Cancel
                          </button>
                          {zonePlaceError && (
                            <div className="w-full text-[10px] text-error mt-0.5">{zonePlaceError}</div>
                          )}
                        </div>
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
                        <div className="ml-5 mt-0.5 flex flex-wrap gap-1">
                          {p.zoneNameId != null && (
                            <span className="inline-flex items-center px-1.5 py-0.5 rounded-full text-[9px] font-medium bg-[color:var(--mantine-primary-color-light)] text-[color:var(--mantine-primary-color-light-color)]"
                              title={`Bound to zone: ${p.zoneNameName ?? `#${p.zoneNameId}`}`}>
                              zone {p.zoneNameName ?? `#${p.zoneNameId}`}
                            </span>
                          )}
                          {p.postcodeGroupId != null && (
                            <span className="inline-flex items-center px-1.5 py-0.5 rounded-full text-[9px] font-medium bg-[color:var(--mantine-color-orange-light)] text-[color:var(--mantine-color-orange-text)]"
                              title={`Bound to group: ${p.postcodeGroupName ?? `#${p.postcodeGroupId}`}`}>
                              group {p.postcodeGroupName ?? `#${p.postcodeGroupId}`}
                            </span>
                          )}
                          {(p.attachedScheduleNames?.length ?? 0) > 0 && (
                            <span className="inline-flex items-center px-1.5 py-0.5 rounded-full text-[9px] font-medium bg-[color:var(--mantine-color-grape-light)] text-[color:var(--mantine-color-grape-text)]"
                              title={`Bound to schedules: ${p.attachedScheduleNames.join(', ')}`}>
                              {p.attachedScheduleNames.length} schedule{p.attachedScheduleNames.length === 1 ? '' : 's'}
                            </span>
                          )}
                        </div>
                      )}
                      {(() => {
                        // Touched postcodes (spec 4.3): every BulkRunPolygonZip
                        // row, split into fully and partly covered. Polygons
                        // whose overlay never wrote rows keep the old list.
                        const { full, partial } = splitTouchedZips(p.touchedZips);
                        if (full.length + partial.length > 0) {
                          const plural = (n: number) => `${zipShortLower}${n === 1 ? '' : 's'}`;
                          return (
                            <div className="ml-5 mt-1" data-testid={`touched-zips-${p.polygonId}`}>
                              <div className="flex items-center gap-1 mb-0.5">
                                <span className="text-[9px] uppercase tracking-wide text-[color:var(--mantine-color-dimmed)]">
                                  Fully covers {full.length} {plural(full.length)} · partly covers {partial.length}
                                </span>
                                <button type="button"
                                  onClick={() => showIncludedZipsOnMap(p)}
                                  className="text-[9px] font-semibold text-[color:var(--mantine-color-grape-text)] hover:underline"
                                  title={`Load the ${full.length + partial.length} ${zipShortLower} boundar${full.length + partial.length === 1 ? 'y' : 'ies'} onto the map. Partly covered ones are shaded lighter.`}>
                                  Show on map
                                </button>
                              </div>
                              {full.length > 0 && (
                                <div className="flex flex-wrap gap-0.5">
                                  {full.slice(0, 12).map((z) => (
                                    <span key={z}
                                      className="inline-block px-1 py-0.5 rounded bg-[color:var(--mantine-primary-color-light)] text-[color:var(--mantine-color-text)] text-[9px]"
                                    >{z}</span>
                                  ))}
                                  {full.length > 12 && (
                                    <span className="inline-block px-1 py-0.5 text-[color:var(--mantine-color-dimmed)] text-[9px]"
                                      title={full.slice(12).join(', ')}
                                    >+{full.length - 12} more</span>
                                  )}
                                </div>
                              )}
                              {partial.length > 0 && (
                                <>
                                  <div className="mt-0.5 text-[9px] text-[color:var(--mantine-color-dimmed)] italic">
                                    Partly covered, address checked against the line:
                                  </div>
                                  <div className="flex flex-wrap gap-0.5">
                                    {partial.slice(0, 12).map((z) => (
                                      <span key={z.zip}
                                        className="inline-block px-1 py-0.5 rounded border border-dashed border-[color:var(--mantine-primary-color-filled)] text-[color:var(--mantine-color-text)] text-[9px]"
                                        title={`${z.zip}: ${formatOverlapPct(z.overlapPct)} inside the shape. Address checked against the line.`}
                                      >{z.zip} {formatOverlapPct(z.overlapPct)}</span>
                                    ))}
                                    {partial.length > 12 && (
                                      <span className="inline-block px-1 py-0.5 text-[color:var(--mantine-color-dimmed)] text-[9px]"
                                        title={partial.slice(12).map((z) => `${z.zip} ${formatOverlapPct(z.overlapPct)}`).join(', ')}
                                      >+{partial.length - 12} more</span>
                                    )}
                                  </div>
                                </>
                              )}
                            </div>
                          );
                        }
                        const includedZips = parsePartiallyIncludedZips(p.partiallyIncludedZips);
                        if (includedZips.length === 0) return null;
                        return (
                          <div className="ml-5 mt-1">
                            <div className="flex items-center gap-1 mb-0.5">
                              <span className="text-[9px] uppercase tracking-wide text-[color:var(--mantine-color-dimmed)]">
                                Covers {includedZips.length} {zipShortLower}{includedZips.length === 1 ? '' : 's'}
                              </span>
                              <button type="button"
                                onClick={() => showIncludedZipsOnMap(p)}
                                className="text-[9px] font-semibold text-[color:var(--mantine-color-grape-text)] hover:underline"
                                title={`Load the ${includedZips.length} ${zipShortLower} boundar${includedZips.length === 1 ? 'y' : 'ies'} onto the map for visual confirmation`}>
                                Show on map
                              </button>
                            </div>
                            <div className="flex flex-wrap gap-0.5">
                              {includedZips.slice(0, 12).map((z) => (
                                <span key={z}
                                  className="inline-block px-1 py-0.5 rounded bg-[color:var(--mantine-primary-color-light)] text-[color:var(--mantine-color-text)] text-[9px]"
                                >{z}</span>
                              ))}
                              {includedZips.length > 12 && (
                                <span className="inline-block px-1 py-0.5 text-[color:var(--mantine-color-dimmed)] text-[9px]"
                                  title={includedZips.slice(12).join(', ')}
                                >+{includedZips.length - 12} more</span>
                              )}
                            </div>
                          </div>
                        );
                      })()}
                      <div
                        className="ml-5 mt-0.5 text-[10px] text-[color:var(--mantine-color-dimmed)]"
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
                      </div>
                      {p.points.length > MAX_EDIT_HANDLE_VERTICES && (
                        <div className="ml-5 mt-0.5 text-[10px] text-warning italic">
                          {p.points.length} vertices - too many for direct edit. Reshape via Cut / Add / Clip.
                        </div>
                      )}
                      <div className="ml-5 mt-1 flex flex-wrap gap-1">
                        {isEditing
                          ? <button className="text-[10px] font-semibold text-success"
                              onClick={stopEdit}>Done editing</button>
                          : <button className="text-[10px] font-semibold text-[color:var(--mantine-color-grape-text)] hover:underline"
                              onClick={() => startEdit(p.polygonId)}
                              disabled={mode === 'drawing' || p.points.length > MAX_EDIT_HANDLE_VERTICES}
                              title={p.points.length > MAX_EDIT_HANDLE_VERTICES ? 'Too many vertices - use Cut/Add/Clip in edit mode instead' : undefined}>Edit shape</button>}
                        <button className="text-[10px] text-error hover:underline"
                          onClick={() => removePolygon(p)}>Remove</button>
                      </div>
                    </li>
                  );
                })}
                      </ul>
                    </li>
                  );
                })}
              </ul>
            </div>
          </div>
        </div>
  );
}
