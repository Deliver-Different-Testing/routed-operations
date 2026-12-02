import { IconLasso, IconRect, IconCircle } from './DrawingToolsMenu';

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
    <div className="inline-flex items-center gap-1" role="radiogroup" aria-label="Input shape">
      <span className="text-[color:var(--mantine-color-dimmed)] mr-1">Shape:</span>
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
            className={`px-2 py-1 rounded border inline-flex items-center gap-1 text-xs transition-colors ${
              active
                ? 'border-[color:var(--mantine-color-grape-filled)] bg-[color:var(--mantine-color-grape-filled)] text-[color:var(--mantine-color-white)]'
                : 'border-[color:var(--dd-outline-variant)] bg-[color:var(--dd-surface-container)] text-[color:var(--mantine-color-text)] hover:bg-[color:var(--dd-surface)]'
            }`}
          >
            <span className="w-4 h-4 inline-flex items-center justify-center">{opt.icon}</span>
            <span>{opt.label}</span>
          </button>
        );
      })}
    </div>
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
