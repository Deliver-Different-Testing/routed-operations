import type { BulkPolygon } from '../../services/bulkPolygonService';
import type { ZipcodeLookup, ZipPolygonShape } from '../../services/recurringRouteService';
import type { LatLng } from './types';
import type { MutableRefObject, SetStateAction } from 'react';
import { INDIVIDUAL_PILL_MIN_ZOOM } from './constants';
import { Button } from '../common/Button';
import { signedRingArea } from './geometry';
import { ShapeInputPicker } from './ShapeInputPicker';
import { DrawingToolsMenu } from './DrawingToolsMenu';

export interface PolygonToolbarProps {
  PENDING_ID: -1;
  cancelCircle: () => void;
  cancelDraw: () => void;
  cancelLasso: () => void;
  cancelRect: () => void;
  clearAll: () => void;
  combineSelectedAsShape: () => Promise<void>;
  combining: boolean;
  currentZoom: number;
  discardPending: () => void;
  drawingVertices: LatLng[];
  editShapeInput: "freehand" | "rect" | "circle";
  editUndoStackRef: MutableRefObject<{ polygonId: number; rings: LatLng[][]; }[]>;
  editingId: number;
  finishDraw: (straight?: boolean) => void;
  loadedShapes: ZipPolygonShape[];
  mode: "view" | "drawing" | "lassoing" | "rectangling" | "circling" | "pending" | { edit: number; };
  openSaveForPending: () => void;
  pendingPolygon: LatLng[][];
  polygons: BulkPolygon[];
  selected: ZipcodeLookup[];
  selectedPolygons: Set<number>;
  setEditShapeInput: (value: SetStateAction<"freehand" | "rect" | "circle">) => void;
  setPolygonSaveOpen: (value: SetStateAction<boolean>) => void;
  setZipSaveOpen: (value: SetStateAction<boolean>) => void;
  setZonesDrawerOpen: (value: SetStateAction<boolean>) => void;
  startBooleanOp: (op: "add" | "cut" | "keep" | "split") => void;
  startCircle: () => void;
  startLasso: () => void;
  startPoints: () => void;
  startRect: () => void;
  stopEdit: () => void;
  undoLastBooleanOp: () => Promise<void>;
  undoVersion: number;
  undoVertex: () => void;
  visibleCentroidCount: number;
  zipCentroidsReady: boolean;
  zipCentroidsRef: MutableRefObject<ZipcodeLookup[]>;
  zipLongLower: string;
  zipShortLower: string;
}

export function PolygonToolbar({
  PENDING_ID,
  cancelCircle,
  cancelDraw,
  cancelLasso,
  cancelRect,
  clearAll,
  combineSelectedAsShape,
  combining,
  currentZoom,
  discardPending,
  drawingVertices,
  editShapeInput,
  editUndoStackRef,
  editingId,
  finishDraw,
  loadedShapes,
  mode,
  openSaveForPending,
  pendingPolygon,
  polygons,
  selected,
  selectedPolygons,
  setEditShapeInput,
  setPolygonSaveOpen,
  setZipSaveOpen,
  setZonesDrawerOpen,
  startBooleanOp,
  startCircle,
  startLasso,
  startPoints,
  startRect,
  stopEdit,
  undoLastBooleanOp,
  undoVersion,
  undoVertex,
  visibleCentroidCount,
  zipCentroidsReady,
  zipCentroidsRef,
  zipLongLower,
  zipShortLower,
}: PolygonToolbarProps) {
  return (
    <div className="flex items-center gap-2 px-3 py-1.5 bg-[color:var(--dd-surface-container)] border-b border-[color:var(--dd-outline-variant)] text-xs">
        <span className="text-[color:var(--mantine-color-dimmed)]">
          {(() => {
            const total = zipCentroidsRef.current.length;
            if (!zipCentroidsReady) return `loading ${zipLongLower}s...`;
            if (total === 0) return `no ${zipLongLower}s on this tenant`;
            const totalFmt = total.toLocaleString();
            if (currentZoom < INDIVIDUAL_PILL_MIN_ZOOM) {
              return `${totalFmt} ${zipLongLower}s available (clustered - zoom in for detail)`;
            }
            return `${visibleCentroidCount.toLocaleString()} of ${totalFmt} ${zipLongLower}s in view`;
          })()}
          , {loadedShapes.length} loaded, {selected.length} selected, {polygons.length} coverage, {selectedPolygons.size} coverage selected
        </span>
        <div className="flex-1" />
        {mode === 'drawing' ? (
          <>
            <span className="text-[color:var(--mantine-color-dimmed)]">
              Click to add points ({drawingVertices.length}). The cursor snaps to {zipShortLower} boundaries and other polygons; two clicks on the same boundary follow it (hold Alt for a straight line). Click the first point or press Enter to finish (Alt for a straight close). Esc cancels, Del undoes the last click.
            </span>
            <Button variant="neutral" size="sm" onClick={undoVertex} disabled={drawingVertices.length === 0}>Undo</Button>
            <Button variant="neutral" size="sm" onClick={cancelDraw}>Cancel</Button>
            <Button variant="secondary" size="sm" onClick={(e) => finishDraw(e.altKey)} disabled={drawingVertices.length < 3}>
              Finish ({drawingVertices.length})
            </Button>
          </>
        ) : mode === 'lassoing' ? (
          <>
            <span className="text-[color:var(--mantine-color-dimmed)]">
              Hold mouse and drag around an area, release to save. Esc cancels.
            </span>
            <Button variant="neutral" size="sm" onClick={cancelLasso}>Cancel</Button>
          </>
        ) : mode === 'rectangling' ? (
          <>
            <span className="text-[color:var(--mantine-color-dimmed)]">
              Click and drag to draw a rectangle. Release to save. Esc cancels.
            </span>
            <Button variant="neutral" size="sm" onClick={cancelRect}>Cancel</Button>
          </>
        ) : mode === 'circling' ? (
          <>
            <span className="text-[color:var(--mantine-color-dimmed)]">
              Click the centre and drag out to set the radius. Release to save. Esc cancels.
            </span>
            <Button variant="neutral" size="sm" onClick={cancelCircle}>Cancel</Button>
          </>
        ) : mode === 'pending' ? (
          <>
            <span className="text-[color:var(--mantine-color-dimmed)]">
              {(() => {
                const totalVerts = (pendingPolygon ?? []).reduce((n, r) => n + r.length, 0);
                const pieceCount = (pendingPolygon ?? []).filter((r) => signedRingArea(r) > 0).length || 1;
                const pieceLabel = pieceCount === 1 ? '1 piece' : `${pieceCount} pieces`;
                return `Drag the purple squares to refine (${totalVerts} vertices, ${pieceLabel}). Click white circles to insert, right-click a square to delete. Pick a shape below to Add / Cut / Clip / Split. Click "Finish drawing" to name + save.`;
              })()}
            </span>
            {/* Same tool-set as edit mode - Shape picker + Add / Cut /
                Clip / Split + Undo. Both surfaces share applyBooleanOp
                and the undo stack; the pending draft is targeted via
                the PENDING_ID sentinel so no server round-trips happen
                until the operator clicks "Finish drawing". */}
            <ShapeInputPicker
              value={editShapeInput}
              onChange={setEditShapeInput}
            />
            <div className="inline-flex items-center gap-1">
              {(() => {
                const shapeLabel = editShapeInput === 'freehand'
                  ? 'freehand region'
                  : editShapeInput === 'rect'
                  ? 'rectangle'
                  : 'circle';
                return (
                  <>
                    <Button variant="neutral" size="sm" onClick={() => startBooleanOp('add')}
                      title={`Draw a ${shapeLabel} to grow the polygon into it (union).`}>
                      Add
                    </Button>
                    <Button variant="neutral" size="sm" onClick={() => startBooleanOp('cut')}
                      title={`Draw a ${shapeLabel} to subtract from the polygon (may split it into pieces or carve a hole).`}>
                      Cut
                    </Button>
                    <Button variant="neutral" size="sm" onClick={() => startBooleanOp('keep')}
                      title={`Draw a ${shapeLabel} to trim the polygon down to only the parts inside it (intersection).`}>
                      Clip
                    </Button>
                  </>
                );
              })()}
              <Button variant="neutral" size="sm" onClick={() => startBooleanOp('split')}
                title="Drag a freehand line that crosses the polygon boundary at both ends to split it into two pieces. Always uses freehand (rectangle / circle can't split a polygon).">
                Split
              </Button>
              {(() => {
                const undoableCount = editUndoStackRef.current.filter(
                  (s) => s.polygonId === PENDING_ID,
                ).length;
                return (
                  <Button variant="neutral" size="sm" onClick={undoLastBooleanOp}
                    disabled={undoableCount === 0}
                    title={undoableCount === 0
                      ? 'Nothing to undo yet - make an edit first.'
                      : `Revert the last edit (Add / Cut / Clip / Split / drag / insert / delete). ${undoableCount} step${undoableCount === 1 ? '' : 's'} available.`}
                    data-undo-version={undoVersion}>
                    {undoableCount > 1 ? `Undo (${undoableCount})` : 'Undo'}
                  </Button>
                );
              })()}
            </div>
            <Button variant="neutral" size="sm" onClick={discardPending}>Discard</Button>
            <Button variant="secondary" size="sm" onClick={openSaveForPending}
              disabled={!pendingPolygon || pendingPolygon.length === 0 || pendingPolygon[0].length < 3}>
              Finish drawing
            </Button>
          </>
        ) : editingId != null ? (
          <>
            <span className="text-[color:var(--mantine-color-dimmed)]">
              Drag squares to reshape; click a white circle to insert a vertex; right-click a square to delete it. Pick a shape below, then use Add / Cut / Clip to reshape by drawn region; Split cuts the polygon in two with a freehand line.
            </span>
            {/* Shape-input picker: the boolean-op buttons below use this
                to decide what tool to hand the operator when they click
                Add / Cut / Clip. Freehand covers the widest range; the
                picker persists across ops so an operator carving multiple
                rectangular chunks doesn't have to re-pick each time.
                Split always overrides to freehand (rect / circle don't
                yield a polyline that can split a polygon in two). */}
            <ShapeInputPicker
              value={editShapeInput}
              onChange={setEditShapeInput}
            />
            <div className="inline-flex items-center gap-1">
              {(() => {
                const shapeLabel = editShapeInput === 'freehand'
                  ? 'freehand region'
                  : editShapeInput === 'rect'
                  ? 'rectangle'
                  : 'circle';
                return (
                  <>
                    <Button variant="neutral" size="sm" onClick={() => startBooleanOp('add')}
                      title={`Draw a ${shapeLabel} to grow the polygon into it (union).`}>
                      Add
                    </Button>
                    <Button variant="neutral" size="sm" onClick={() => startBooleanOp('cut')}
                      title={`Draw a ${shapeLabel} to subtract from the polygon (may split it into pieces or carve a hole).`}>
                      Cut
                    </Button>
                    <Button variant="neutral" size="sm" onClick={() => startBooleanOp('keep')}
                      title={`Draw a ${shapeLabel} to trim the polygon down to only the parts inside it (intersection).`}>
                      Clip
                    </Button>
                  </>
                );
              })()}
              <Button variant="neutral" size="sm" onClick={() => startBooleanOp('split')}
                title="Drag a freehand line that crosses the polygon boundary at both ends to split it into two pieces. Always uses freehand (rectangle / circle can't split a polygon).">
                Split
              </Button>
              {/* Multi-step Undo. Depth is refreshed via undoVersion so
                  React re-evaluates disabled + label when the stack
                  changes (ref updates don't trigger renders on their
                  own). Stack only counts entries pointing at the
                  current polygon; orphan entries from a prior edit
                  target are silently discarded on click. */}
              {(() => {
                const undoableCount = editUndoStackRef.current.filter(
                  (s) => s.polygonId === editingId,
                ).length;
                return (
                  <Button variant="neutral" size="sm" onClick={undoLastBooleanOp}
                    disabled={undoableCount === 0}
                    title={undoableCount === 0
                      ? 'Nothing to undo yet - make an edit first.'
                      : `Revert the last edit (Add / Cut / Clip / drag / insert / delete). ${undoableCount} step${undoableCount === 1 ? '' : 's'} available.`}
                    data-undo-version={undoVersion}>
                    {undoableCount > 1 ? `Undo (${undoableCount})` : 'Undo'}
                  </Button>
                );
              })()}
            </div>
            <Button variant="secondary" size="sm" onClick={stopEdit}>Done editing</Button>
          </>
        ) : (
          <>
            <Button variant="neutral" size="sm" onClick={() => setZonesDrawerOpen(true)}
              title="Open the rating postcode / ZIP drawer (read-only Client Manager data).">
              View Zones
            </Button>
            <Button variant="neutral" size="sm" onClick={clearAll}
              disabled={loadedShapes.length === 0 && selected.length === 0}>
              Clear {zipShortLower}s
            </Button>
            <Button variant="secondary" size="sm" onClick={() => setZipSaveOpen(true)} disabled={selected.length === 0}
              title={selected.length === 0 ? `Select some ${zipLongLower}s first` : 'Persist the selection as a recurring route'}>
              Save as Route ({selected.length})
            </Button>
            <Button variant="secondary" size="sm" onClick={combineSelectedAsShape}
              disabled={selected.length < 2 || combining}
              title={selected.length < 2
                ? `Select 2+ ${zipShortLower}s to combine them into a single editable coverage shape`
                : 'Union the selected zip polygons into one coverage shape (adjacent zips merge; disjoint ones become multi-piece) and open it in edit mode'}>
              {combining ? 'Combining…' : `Combine ${selected.length} as shape`}
            </Button>
            <Button variant="secondary" size="sm" onClick={() => setPolygonSaveOpen(true)} disabled={selectedPolygons.size === 0}
              title={selectedPolygons.size === 0 ? 'Select some coverage polygons first' : 'Persist the coverage-polygon selection as a recurring route'}>
              Save coverage as Route ({selectedPolygons.size})
            </Button>
            <DrawingToolsMenu
              onStartLasso={startLasso}
              onStartRect={startRect}
              onStartCircle={startCircle}
              onStartPoints={startPoints}
            />
          </>
        )}
      </div>
  );
}
