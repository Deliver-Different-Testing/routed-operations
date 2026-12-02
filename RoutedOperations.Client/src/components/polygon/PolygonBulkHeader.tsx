import { POLYGON_APPS, type PolygonAppCode } from '../../services/bulkPolygonService';
import { APP_META, everyHasApp, someHaveApp } from '../../lib/polygonFilters';
import { DropdownCheckRow, FilterDropdown } from './FilterDropdown';
import { Anchor, Group, Text, Box } from '@mantine/core';
import classes from './PolygonBulkHeader.module.css';

interface BulkHeaderProps {
  /** Polygons that pass the filter (what "Select all" ticks). */
  matchingIds: number[];
  /** Ticked polygons the filter shows, with their apps. Bulk Used by acts
   *  on these only. */
  selected: { polygonId: number; apps?: PolygonAppCode[] | null }[];
  /** Ticked polygons the filter hides. Counted in the header, never written. */
  hiddenCount?: number;
  onSelectAll: () => void;
  onClearSelection: () => void;
  /** Add (on) or remove (off) one app on every selected polygon. */
  onSetApp: (app: PolygonAppCode, on: boolean) => void;
  busy?: boolean;
}

/** List header (spec 4.4.2): "Select all N", or with one or more ticked,
 *  "N selected · Used by: Set… ▾ · Clear". Each app is a tick box that is
 *  on when every selected polygon has it. The same tick boxes feed
 *  "Save coverage as Route". */
export function PolygonBulkHeader({ matchingIds, selected, hiddenCount = 0, onSelectAll, onClearSelection, onSetApp, busy = false }: BulkHeaderProps) {
  const total = selected.length + hiddenCount;
  if (total === 0) {
    return (
      <Group gap={0} justify="flex-end" wrap="nowrap" data-testid="pb-bulk-header">
        <Anchor component="button" type="button" size="xs" fw={600} onClick={onSelectAll} disabled={matchingIds.length === 0}
          className={classes.c1}>
          Select all {matchingIds.length}
        </Anchor>
      </Group>
    );
  }
  return (
    <Group gap={6} px={4} py={4} bdrs="sm" className={classes.c2} data-testid="pb-bulk-header">
      <Text component="span" fw={600} className={classes.c3}>
        {hiddenCount > 0 ? `${total} selected (${hiddenCount} hidden by filters)` : `${total} selected`}
      </Text>
      {/* With every ticked row hidden there is nothing Used by could act on. */}
      {selected.length > 0 && (
        <>
          <Text aria-hidden="true" component="span" className={classes.c4}>·</Text>
          <FilterDropdown caption="Used by" value={busy ? 'Saving…' : 'Set…'} width={220} testId="pb-bulk-usedby">
            {() => (
              <>
                {POLYGON_APPS.map((a) => {
                  const all = everyHasApp(selected, a);
                  return (
                    <DropdownCheckRow key={a} label={APP_META[a].label} colour={APP_META[a].colour}
                      checked={all} indeterminate={!all && someHaveApp(selected, a)}
                      onChange={() => { if (!busy) onSetApp(a, !all); }} />
                  );
                })}
              </>
            )}
          </FilterDropdown>
        </>
      )}
      <Text aria-hidden="true" component="span" className={classes.c4}>·</Text>
      <Anchor component="button" type="button" size="xs" fw={600} c="grape" onClick={onClearSelection}>
        Clear
      </Anchor>
    </Group>
  );
}

/** Map legend, bottom left (spec 4.4.4). */
export function PolygonMapLegend() {
  return (
    <Box data-testid="pb-map-legend"
      pos="absolute" left={12} bottom={24} bdrs="sm" bd="1px solid var(--dd-outline-variant)" px="xs" py={6} className={classes.c5}>
      <Group gap={6} wrap="nowrap">
        <Text component="span" display="inline-block" w={16} h={10} bdrs="xs" className={classes.c6} style={{ borderColor: '#3bc7f4', background: 'rgba(59,199,244,0.2)' }} />
        Matches filter
      </Group>
      <Group gap={6} wrap="nowrap">
        <Text component="span" display="inline-block" w={16} h={10} bdrs="xs" bd="1px solid var(--dd-outline-variant)" style={{ borderColor: '#9ca3af' }} />
        Doesn't match (faded)
      </Group>
      <Group gap={6} wrap="nowrap">
        <Text component="span" display="inline-block" w={16} h={10} bdrs="xs" className={classes.c7} style={{ borderColor: '#ef4444' }} />
        City boundary
      </Group>
    </Box>
  );
}
