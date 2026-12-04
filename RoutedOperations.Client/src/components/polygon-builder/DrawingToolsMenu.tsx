import { IconCircle as TablerCircle, IconLasso as TablerLasso, IconPencil as TablerPencil, IconPolygon as TablerPolygon, IconRectangle as TablerRectangle, IconShape as TablerShape } from '@tabler/icons-react';
import { Icon } from '../common/icon/Icon';
import { useEffect, useRef, useState } from 'react';
import { Button } from '../common/Button';
import { Box, Text } from '@mantine/core';
import classes from './DrawingToolsMenu.module.css';
import { DropdownChevron } from '../common/DropdownChevron';

export interface DrawingToolsMenuProps {
  onStartLasso: () => void;
  onStartRect: () => void;
  onStartCircle: () => void;
  onStartPoints: () => void;
}

export function DrawingToolsMenu({ onStartLasso, onStartRect, onStartCircle, onStartPoints }: DrawingToolsMenuProps) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onClick = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    // Delay-add so the same click that opened the dropdown doesn't dismiss it.
    const t = setTimeout(() => {
      document.addEventListener('mousedown', onClick);
      document.addEventListener('keydown', onKey);
    }, 0);
    return () => {
      clearTimeout(t);
      document.removeEventListener('mousedown', onClick);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const fire = (fn: () => void) => { setOpen(false); fn(); };

  // 2026-08-05 (George feedback): "Vertex polygon" (click-to-add-vertex)
  // dropped from the toolbar as slower than the drag-based tools.
  // 2026-11-12 (Steve): back as "Draw by points". It is the only tool that
  // snaps to postcode boundaries and other polygons, and it now follows a
  // boundary between two clicks, which the drag tools cannot do.
  const items: Array<{ label: string; shortcut: string; onClick: () => void; icon: React.ReactNode; primary?: boolean }> = [
    { label: 'Freehand lasso', shortcut: 'L', onClick: onStartLasso, icon: <IconLasso />, primary: true },
    { label: 'Rectangle',      shortcut: 'R', onClick: onStartRect,   icon: <IconRect /> },
    { label: 'Circle',         shortcut: 'C', onClick: onStartCircle, icon: <IconCircle /> },
    { label: 'Draw by points (snaps to boundaries)', shortcut: 'P', onClick: onStartPoints, icon: <IconPolygon /> },
  ];
  return (
    <Box ref={wrapRef} pos="relative">
      <Button variant="primary" size="sm" onClick={() => setOpen((o) => !o)}
        title="Start a new coverage polygon - pick a drawing tool to lay down the initial shape, then refine with Add / Cut / Clip / Split before saving.">
        <Text component="span" display="inline-flex" className={classes.c1}>
          <IconNewDrawing />
          New Drawing
          <DropdownChevron open={open} size={14} />
        </Text>
      </Button>
      {open && (
        <Box pos="absolute" right={0} mt={4} bd="1px solid var(--dd-outline-variant)" bdrs="sm" py={4} fz="xs" className={classes.c2}>
          {items.map((it) => (
            <button
              key={it.label}
              type="button"
              onClick={() => fire(it.onClick)}
              className={`${classes.c5} ${it.primary ? classes.c3 : classes.c4} ${classes.c6}`}
            >
              <Text component="span" w={20} h={20} display="flex" className={classes.c7}>{it.icon}</Text>
              <Text component="span" flex={1}>{it.label}</Text>
              <Text component="span" bd="1px solid var(--dd-outline-variant)" bdrs="sm" px={4} py={2} className={classes.c8}>{it.shortcut}</Text>
            </button>
          ))}
        </Box>
      )}
    </Box>
  );
}

// Inline SVG glyphs. Kept simple (16x16 viewBox, currentColor stroke) so
// they inherit the surrounding text colour without an image asset load.
export const IconLasso = () => (
  <Icon tabler={TablerLasso} size={16} aria-hidden />
);
export const IconRect = () => (
  <Icon tabler={TablerRectangle} size={16} aria-hidden />
);
export const IconCircle = () => (
  <Icon tabler={TablerCircle} size={16} aria-hidden />
);
export const IconPolygon = () => (
  <Icon tabler={TablerPolygon} size={16} aria-hidden />
);
export const IconPencil = () => (
  <Icon tabler={TablerPencil} size={14} aria-hidden />
);
// Icon for the "New Drawing" toolbar button: a coverage-polygon outline
// with a small filled "+" badge in the top-right corner. Reads as
// "start a new shape" at a glance without needing to squint at the
// label. Uses currentColor so it inherits the surrounding button
// palette (primary variant = light on dark).
export const IconNewDrawing = () => (
  <Icon tabler={TablerShape} size={16} aria-hidden />
);
