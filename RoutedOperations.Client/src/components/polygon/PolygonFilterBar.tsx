import { useMemo } from 'react';
import { POLYGON_APPS } from '../../services/bulkPolygonService';
import {
  APP_META, NOT_USED, QUICK_LINKS,
  appCounts, clearFilters, isFilterActive, layerCounts, layerPillText, toggleValue, usedByPillText,
  type PolygonFilterState,
} from '../../lib/polygonFilters';
import { NO_LAYER } from '../../lib/polygonLayers';
import { DropdownCheckRow, FilterDropdown } from './FilterDropdown';
import { Anchor, TextInput, UnstyledButton, Group, Box, Text } from '@mantine/core';
import classes from './PolygonFilterBar.module.css';
interface FilterablePolygon {
  polygonId: number;
  name: string;
  layer?: string | null;
}

interface PolygonFilterBarProps<T extends FilterablePolygon> {
  polygons: T[];
  filters: PolygonFilterState;
  onChange: (next: PolygonFilterState) => void;
  /** How many polygons pass the filter. */
  matchCount: number;
  onZoomToResults: () => void;
  /** "postcode" / "zip" for the Postcode lines toggle label. */
  zipShortLower: string;
}

/** Filter bar across the top of the Polygon Builder (perimeter spec 4.4.1,
 *  Design B). Left to right: Search, Used by, Layer, Quick links, Others,
 *  Postcode lines, "N of M", Zoom to results, Clear. Wraps on narrow
 *  screens. */
export function PolygonFilterBar<T extends FilterablePolygon>({
  polygons, filters, onChange, matchCount, onZoomToResults, zipShortLower,
}: PolygonFilterBarProps<T>) {
  const counts = useMemo(() => appCounts(polygons, filters.search), [polygons, filters.search]);
  const layers = useMemo(() => layerCounts(polygons, filters), [polygons, filters]);
  const set = (patch: Partial<PolygonFilterState>) => onChange({ ...filters, ...patch });
  const postcodeLabel = `${zipShortLower.charAt(0).toUpperCase()}${zipShortLower.slice(1)} lines`;

  return (
    <Group data-testid="pb-filter-bar"
      gap={0} px="sm" py={6} fz="xs" className={classes.c1}>
      <TextInput type="search" value={filters.search} onChange={(e) => set({ search: e.target.value })} aria-label="Search polygons" placeholder="Search polygons, zones or layers" size="xs" w={224} />

      <FilterDropdown caption="Used by" value={usedByPillText(filters.apps)}
        active={filters.apps.length > 0} width={300} testId="pb-filter-usedby">
        {() => (
          <>
            <DropdownCheckRow label="Any app" checked={filters.apps.length === 0}
              onChange={() => set({ apps: [] })} />
            <Box my={4} className={classes.c2} />
            {POLYGON_APPS.map((a) => (
              <DropdownCheckRow key={a} label={APP_META[a].label} hint={APP_META[a].hint}
                colour={APP_META[a].colour} count={counts[a]}
                checked={filters.apps.includes(a)}
                onChange={() => set({ apps: toggleValue(filters.apps, a) })} />
            ))}
            <Box my={4} className={classes.c2} />
            <DropdownCheckRow label="Not used by any app" count={counts[NOT_USED]}
              checked={filters.apps.includes(NOT_USED)}
              onChange={() => set({ apps: toggleValue(filters.apps, NOT_USED) })} />
          </>
        )}
      </FilterDropdown>

      <FilterDropdown caption="Layer" value={layerPillText(filters.layers)}
        active={filters.layers.length > 0} width={220} testId="pb-filter-layer">
        {() => (
          <>
            <DropdownCheckRow label="All layers" checked={filters.layers.length === 0}
              onChange={() => set({ layers: [] })} />
            <Box my={4} className={classes.c2} />
            {layers.map(({ layer, count }) => (
              <DropdownCheckRow key={layer === NO_LAYER ? '\u0000no-layer' : layer}
                label={layer === NO_LAYER ? 'No layer' : layer} count={count}
                checked={filters.layers.includes(layer)}
                onChange={() => set({ layers: toggleValue(filters.layers, layer) })} />
            ))}
          </>
        )}
      </FilterDropdown>

      <Text component="span" display="inline-flex" className={classes.c3}>
        <Text component="span" tt="uppercase" className={classes.c4}>Quick</Text>
        {QUICK_LINKS.map((q) => (
          <Anchor key={q.app} component="button" type="button" size="xs" fw={600}
            onClick={() => set({ apps: [q.app] })}
            c={filters.apps.length === 1 && filters.apps[0] === q.app ? 'var(--mantine-color-text)' : undefined}
            underline={filters.apps.length === 1 && filters.apps[0] === q.app ? 'always' : 'hover'}
            title={`Show only polygons used by ${APP_META[q.app].label}`}>
            {q.label}
          </Anchor>
        ))}
      </Text>

      <Box flex={1} />

      <Text component="span" display="inline-flex" bdrs="sm" bd="1px solid var(--dd-outline-variant)" className={classes.c5} role="group" aria-label="Others">
        <Text component="span" px={8} tt="uppercase" className={classes.c4}>Others</Text>
        {(['faded', 'hidden'] as const).map((m) => (
          <UnstyledButton key={m} type="button" aria-pressed={filters.others === m}
            onClick={() => set({ others: m })}
            className={`${classes.c8} ${filters.others === m ? classes.c6 : classes.c7}`}
            title={m === 'faded'
              ? 'Draw polygons that do not match as thin grey outlines you cannot click'
              : 'Do not draw polygons that do not match'}>
            {m === 'faded' ? 'Faded' : 'Hidden'}
          </UnstyledButton>
        ))}
      </Text>

      <UnstyledButton type="button" aria-pressed={filters.showPostcodes}
        onClick={() => set({ showPostcodes: !filters.showPostcodes })}
        className={`${classes.c11} ${filters.showPostcodes
          ? classes.c9
          : classes.c10}`}
        title={filters.showPostcodes
          ? `${zipShortLower} boundaries are shown and auto-load as you pan. Click to hide them and stop loading more.`
          : `${zipShortLower} boundaries are hidden. Click to show them again.`}>
        {filters.showPostcodes ? '✓ ' : ''}{postcodeLabel}
      </UnstyledButton>

      <Text data-testid="pb-filter-count" component="span" className={classes.c12}>
        <strong className={classes.c13}>{matchCount}</strong> of {polygons.length}
      </Text>
      <Anchor component="button" type="button" size="xs" fw={600} onClick={onZoomToResults} disabled={matchCount === 0}
        className={classes.c14}>
        {/* Same wording as the Design B mock: nothing narrowed = "all". */}
        {isFilterActive(filters) ? 'Zoom to results' : 'Zoom to all'}
      </Anchor>
      {isFilterActive(filters) && (
        <Anchor component="button" type="button" size="xs" fw={600} c="grape" onClick={() => onChange(clearFilters(filters))}
          title="Reset search, Used by and Layer (keeps Others and the postcode lines switch)">
          Clear
        </Anchor>
      )}
    </Group>
  );
}
