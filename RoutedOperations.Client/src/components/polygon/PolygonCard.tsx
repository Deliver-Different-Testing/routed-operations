import { useEffect, useRef } from 'react';
import { ActionIcon, Button, Box, Group, SimpleGrid, Text } from '@mantine/core';
import type { BulkPolygon, PolygonAppCode } from '../../services/bulkPolygonService';
import { appsOf, isPerimeter, zoneText, POLYGON_CARD_HINT } from '../../lib/polygonFilters';
import { PolygonUsedByToggles } from './PolygonUsedBy';
import classes from './PolygonCard.module.css';

interface PolygonCardProps {
  polygon: BulkPolygon;
  /** Swatch colour, the same one the list row and the map use. */
  colour: string;
  /** "Updated <date>" text, built by the page from its audit date format. */
  updatedText: string;
  updatedTitle?: string;
  saving: boolean;
  /** Set when Edit shape cannot start (too many vertices); used as title. */
  editDisabledReason?: string;
  onToggleApp: (app: PolygonAppCode, on: boolean) => void;
  onEditShape: () => void;
  onZoom: () => void;
  onClose: () => void;
}

/** Click-to-open polygon card over the map (review C6, Steve's mock):
 *  name, Layer, Zone, the Used by chips, Edit shape, Zoom and Updated. */
export function PolygonCard({
  polygon: p, colour, updatedText, updatedTitle, saving, editDisabledReason,
  onToggleApp, onEditShape, onZoom, onClose,
}: PolygonCardProps) {
  const perimeter = isPerimeter(p);
  const zone = zoneText(p);
  // Move focus to the card when it opens (or switches polygon) so keyboard
  // and screen reader users land on it. Leave focus alone if the operator is
  // typing in a box, such as the list search or the filter bar.
  const rootRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const active = document.activeElement as HTMLElement | null;
    if (active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA'
      || active.tagName === 'SELECT' || active.isContentEditable)) return;
    rootRef.current?.focus({ preventScroll: true });
  }, [p.polygonId]);
  return (
    <Box ref={rootRef} tabIndex={-1} data-testid="pb-polygon-card" role="region" aria-label={`Polygon ${p.name}`}
      pos="absolute" left={12} bottom={96} w={320} bdrs="sm" bd="1px solid var(--dd-outline-variant)" p="sm" fz="xs" className={classes.c1}>
      <Group gap={8} wrap="nowrap">
        <span data-testid="pb-polygon-card-swatch" data-perimeter={perimeter}
          className={`${classes.c3} ${perimeter ? classes.c2 : ''}`}
          style={perimeter
            ? { borderColor: colour, background: 'transparent' }
            : { background: colour }} />
        <h3 className={classes.c4} title={p.name}
          data-testid="pb-polygon-card-name">{p.name}</h3>
        <ActionIcon variant="subtle" color="gray" size="sm" aria-label="Close polygon card" onClick={onClose}>&times;</ActionIcon>
      </Group>
      <SimpleGrid cols={2} spacing={8}>
        <div data-testid="pb-polygon-card-layer" className={classes.c8}>
          <Text component="span" display="block" tt="uppercase" className={classes.c5}>Layer</Text>
          {p.layer ? <Text component="span" display="block" className={classes.c9}>{p.layer}</Text> : <i className={classes.c6}>No layer</i>}
        </div>
        <div data-testid="pb-polygon-card-zone" className={classes.c8}>
          <Text component="span" display="block" tt="uppercase" className={classes.c5}>Zone</Text>
          {zone ? <Text component="span" display="block" className={classes.c9} title={zone}>{zone}</Text> : <i className={classes.c6}>not in a zone</i>}
        </div>
      </SimpleGrid>
      <PolygonUsedByToggles
        variant="chip"
        apps={appsOf(p)}
        polygon={p}
        nameSuffix={p.name}
        disabled={saving}
        onToggle={onToggleApp}
      />
      <Box className={classes.c7}>{POLYGON_CARD_HINT}</Box>
      <Group gap={8} wrap="nowrap">
        <Button type="button" variant="outline" color="grape" size="compact-xs" className={classes.c10} onClick={onEditShape} disabled={editDisabledReason != null}
          title={editDisabledReason}>
          Edit shape
        </Button>
        <Button type="button" variant="default" size="compact-xs" className={classes.c10} onClick={onZoom}>
          Zoom
        </Button>
        <Text component="span" flex={1} />
        <Text component="span" className={`${classes.c7} ${classes.c11}`} title={updatedTitle}
          data-testid="pb-polygon-card-updated">{updatedText}</Text>
      </Group>
    </Box>
  );
}
