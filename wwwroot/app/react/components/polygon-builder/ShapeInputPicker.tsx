import { IconLasso, IconRect, IconCircle } from './DrawingToolsMenu';
import { Box, Text } from '@mantine/core';
import classes from './ShapeInputPicker.module.css';

export interface ShapeInputPickerProps {
  value: 'freehand' | 'rect' | 'circle';
  onChange: (v: 'freehand' | 'rect' | 'circle') => void;
}

export function ShapeInputPicker({ value, onChange }: ShapeInputPickerProps) {
  const options: Array<{
    key: 'freehand' | 'rect' | 'circle';
    label: string;
    hint: string;
    icon: React.ReactNode;
  }> = [
    { key: 'freehand', label: 'Freehand', hint: 'Freehand lasso - drag to trace any shape (L).', icon: <IconLasso /> },
    { key: 'rect',     label: 'Rectangle', hint: 'Rectangle - drag from corner to corner (R).',    icon: <IconRect /> },
    { key: 'circle',   label: 'Circle',    hint: 'Circle - drag from centre outward (C).',         icon: <IconCircle /> },
  ];
  return (
    <Box display="inline-flex" className={classes.c1} role="radiogroup" aria-label="Input shape">
      <Text component="span" mr={4} className={classes.c2}>Shape:</Text>
      {options.map((opt) => {
        const active = opt.key === value;
        return (
          <button
            key={opt.key}
            type="button"
            role="radio"
            aria-checked={active}
            onClick={() => onChange(opt.key)}
            title={opt.hint}
            className={`${classes.c5} ${
              active
                ? classes.c3
                : classes.c4
            }`}
          >
            <Text component="span" w={16} h={16} display="inline-flex" className={classes.c6}>{opt.icon}</Text>
            <span>{opt.label}</span>
          </button>
        );
      })}
    </Box>
  );
}

// ─── DrawingToolsMenu ("New Drawing") ───────────────────────────────────
// Consolidates the 3 drag-based draw modes (Lasso, Rect, Circle) behind
// a single "New Drawing" button + dropdown - each option starts a fresh
// coverage polygon. Once the initial shape is drawn the operator can
// refine it in pending mode using the same Add / Cut / Clip / Split
// tools that saved polygons offer. Click-outside + Esc dismiss the
// dropdown. Keyboard shortcuts (L / R / C) still fire independently.
// Renamed 2026-08-06 from "Drawing Tools" (unclear to first-time users).
