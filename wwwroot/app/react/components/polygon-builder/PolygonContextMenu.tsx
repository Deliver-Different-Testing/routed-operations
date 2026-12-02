import { useEffect, useRef } from 'react';
import type { ZipcodeLookup, ZipPolygonShape } from '../../services/recurringRouteService';
import type { BulkPolygon } from '../../services/bulkPolygonService';
import type { ContextMenuState } from './types';

// ─── PolygonContextMenu ─────────────────────────────────────────────────
// Positioned overlay rendered at (x, y) with items tailored to the target
// kind. Dismisses on outside-click or Escape (Escape handled by the page-
// level keyboard effect). Constrains position so the menu doesn't overflow
// the right / bottom edge.

export interface PolygonContextMenuProps {
  state: ContextMenuState;
  onClose: () => void;
  onSelectZipShape: (s: ZipPolygonShape) => void;
  onUseZipAsStartingShape: (z: ZipcodeLookup) => void;
  onLoadZip: (z: ZipcodeLookup) => void;
  onZoomToShape: (s: ZipPolygonShape) => void;
  onZoomToPolygon: (p: BulkPolygon) => void;
  onEditPolygon: (p: BulkPolygon) => void;
  onRemovePolygon: (p: BulkPolygon) => void;
  onStartLasso: () => void;
  onStartRect: () => void;
  onStartCircle: () => void;
  onStartPoints: () => void;
  maxEditVertices: number;
}

export function PolygonContextMenu(props: PolygonContextMenuProps) {
  const { state, onClose } = props;
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) onClose();
    };
    // Delay-add so the same right-click that opened the menu doesn't dismiss it.
    const t = setTimeout(() => document.addEventListener('mousedown', onClick), 0);
    return () => { clearTimeout(t); document.removeEventListener('mousedown', onClick); };
  }, [onClose]);

  const clamped = {
    left: Math.min(state.x, window.innerWidth - 240),
    top: Math.min(state.y, window.innerHeight - 220),
  };

  return (
    <div
      ref={menuRef}
      data-testid="polygon-context-menu"
      className="fixed z-[3000] min-w-[200px] bg-[color:var(--dd-surface-container)] border border-[color:var(--dd-outline-variant)] rounded shadow-lg py-1 text-xs"
      style={{ left: clamped.left, top: clamped.top }}
      onContextMenu={(e) => e.preventDefault()}
    >
      {state.target.kind === 'zipCentroid' && (
        <>
          <MenuItem label={`Load boundary for ${state.target.zip.zip}`}
            onClick={() => props.onLoadZip((state.target as { kind: 'zipCentroid'; zip: ZipcodeLookup }).zip)} />
          <MenuItem label="Use as starting shape"
            onClick={() => props.onUseZipAsStartingShape((state.target as { kind: 'zipCentroid'; zip: ZipcodeLookup }).zip)} />
        </>
      )}
      {state.target.kind === 'zipShape' && (
        <>
          <MenuItem label="Toggle selection"
            onClick={() => props.onSelectZipShape((state.target as { kind: 'zipShape'; shape: ZipPolygonShape }).shape)} />
          <MenuItem label="Use as starting shape"
            onClick={() => props.onUseZipAsStartingShape({
              zipPolygonId: (state.target as { kind: 'zipShape'; shape: ZipPolygonShape }).shape.zipPolygonId,
              zip: (state.target as { kind: 'zipShape'; shape: ZipPolygonShape }).shape.zip,
              latitude: (state.target as { kind: 'zipShape'; shape: ZipPolygonShape }).shape.latitude,
              longitude: (state.target as { kind: 'zipShape'; shape: ZipPolygonShape }).shape.longitude,
            })} />
          <MenuItem label="Zoom to fit"
            onClick={() => props.onZoomToShape((state.target as { kind: 'zipShape'; shape: ZipPolygonShape }).shape)} />
        </>
      )}
      {state.target.kind === 'polygon' && (
        <>
          <MenuItem label="Zoom to fit"
            onClick={() => props.onZoomToPolygon((state.target as { kind: 'polygon'; polygon: BulkPolygon }).polygon)} />
          <MenuItem
            label={state.target.polygon.points.length > props.maxEditVertices
              ? `Edit shape (disabled: ${state.target.polygon.points.length} vertices, simplify first)`
              : 'Edit shape'}
            disabled={state.target.polygon.points.length > props.maxEditVertices}
            onClick={() => props.onEditPolygon((state.target as { kind: 'polygon'; polygon: BulkPolygon }).polygon)} />
          <MenuItem label="Remove" danger
            onClick={() => props.onRemovePolygon((state.target as { kind: 'polygon'; polygon: BulkPolygon }).polygon)} />
        </>
      )}
      {state.target.kind === 'mapBackground' && (
        <>
          <MenuItem label="Freehand lasso (L)" onClick={props.onStartLasso} />
          <MenuItem label="Draw rectangle (R)" onClick={props.onStartRect} />
          <MenuItem label="Draw circle (C)" onClick={props.onStartCircle} />
          <MenuItem label="Draw by points, snaps to boundaries (P)" onClick={props.onStartPoints} />
        </>
      )}
    </div>
  );
}

export function MenuItem({ label, onClick, disabled, danger }: {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  danger?: boolean;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className={`w-full text-left px-3 py-1.5 ${disabled ? 'text-[color:var(--mantine-color-dimmed)] cursor-not-allowed' : danger ? 'text-error hover:bg-error/10' : 'text-[color:var(--mantine-color-text)] hover:bg-[color:var(--dd-surface)]'}`}
    >
      {label}
    </button>
  );
}

// ─── ShapeInputPicker (edit-mode) ───────────────────────────────────────
// Segmented button row that picks which drawing tool the boolean-op
// buttons (Add / Cut / Clip) hand to the operator. Only rendered inside
// edit mode - view mode uses DrawingToolsMenu below for creating new
// polygons. Split doesn't consult this picker: rect / circle can't
