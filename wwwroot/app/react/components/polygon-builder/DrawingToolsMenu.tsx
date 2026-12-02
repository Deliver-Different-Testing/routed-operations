import { useEffect, useRef, useState } from 'react';
import { Button } from '../common/Button';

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
    <div ref={wrapRef} className="relative">
      <Button variant="primary" size="sm" onClick={() => setOpen((o) => !o)}
        title="Start a new coverage polygon - pick a drawing tool to lay down the initial shape, then refine with Add / Cut / Clip / Split before saving.">
        <span className="inline-flex items-center gap-1">
          <IconNewDrawing />
          New Drawing
          <svg xmlns="http://www.w3.org/2000/svg" width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
            <path d="M2 3 L5 7 L8 3" fill="none" stroke="currentColor" strokeWidth="1.5" />
          </svg>
        </span>
      </Button>
      {open && (
        <div className="absolute right-0 mt-1 z-[3000] min-w-[220px] bg-[color:var(--dd-surface-container)] border border-[color:var(--dd-outline-variant)] rounded shadow-lg py-1 text-xs">
          {items.map((it) => (
            <button
              key={it.label}
              type="button"
              onClick={() => fire(it.onClick)}
              className={`w-full text-left px-3 py-2 flex items-center gap-2 ${it.primary ? 'text-[color:var(--mantine-color-grape-text)] font-semibold' : 'text-[color:var(--mantine-color-text)]'} hover:bg-[color:var(--dd-surface)]`}
            >
              <span className="w-5 h-5 flex items-center justify-center text-[color:var(--mantine-color-text)]">{it.icon}</span>
              <span className="flex-1">{it.label}</span>
              <span className="text-[10px] text-[color:var(--mantine-color-dimmed)] font-mono border border-[color:var(--dd-outline-variant)] rounded px-1 py-0.5">{it.shortcut}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

// Inline SVG glyphs. Kept simple (16x16 viewBox, currentColor stroke) so
// they inherit the surrounding text colour without an image asset load.
export const IconLasso = () => (
  <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <ellipse cx="8" cy="6.5" rx="5.5" ry="3.5" />
    <path d="M4.5 9.5 Q5 12 7.5 12.5" strokeDasharray="1.5 1.5" />
  </svg>
);
export const IconRect = () => (
  <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
    <rect x="2.5" y="3.5" width="11" height="9" />
  </svg>
);
export const IconCircle = () => (
  <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
    <circle cx="8" cy="8" r="5.5" />
  </svg>
);
export const IconPolygon = () => (
  <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" aria-hidden="true">
    <polygon points="8,2 14,6 12,13 4,13 2,6" />
    <circle cx="8" cy="2" r="1.1" fill="currentColor" />
    <circle cx="14" cy="6" r="1.1" fill="currentColor" />
    <circle cx="12" cy="13" r="1.1" fill="currentColor" />
    <circle cx="4" cy="13" r="1.1" fill="currentColor" />
    <circle cx="2" cy="6" r="1.1" fill="currentColor" />
  </svg>
);
export const IconPencil = () => (
  <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M2 14 L3 10 L11 2 L14 5 L6 13 Z" />
    <path d="M10 3 L13 6" />
  </svg>
);
// Icon for the "New Drawing" toolbar button: a coverage-polygon outline
// with a small filled "+" badge in the top-right corner. Reads as
// "start a new shape" at a glance without needing to squint at the
// label. Uses currentColor so it inherits the surrounding button
// palette (primary variant = light on dark).
export const IconNewDrawing = () => (
  <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
    <polygon
      points="6,4 10.5,4.5 11.5,9.5 8.5,13 3.5,11 3.5,6.5"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinejoin="round"
    />
    <circle cx="12.5" cy="3.5" r="2.75" fill="currentColor" />
    <path
      d="M 12.5 2 L 12.5 5 M 11 3.5 L 14 3.5"
      stroke="white"
      strokeWidth="1.2"
      strokeLinecap="round"
    />
  </svg>
);
