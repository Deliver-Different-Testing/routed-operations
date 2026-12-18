import type { ReactNode } from 'react';

/**
 * Column registry for the shared JobsTable (Part 6 R1).
 *
 * A host page builds one registry for its row type and passes it to
 * JobsTable together with an ordered list of visible column ids. The
 * registry is the catalogue; the id list is the layout. Column reorder,
 * hide and resize (Jacob, ported from DespatchWeb JobListColumnEditor)
 * only ever change the id list and the width map, never the definitions.
 *
 * Shape mirrors DespatchWeb `jobListColumns.ts` ColumnDef so its
 * orderColumns / editor / useColumnResize can be ported as-is:
 *   DespatchWeb key       -> id
 *   DespatchWeb width     -> width (px, the shipped default)
 *   DespatchWeb sortable  -> sortKey present
 *   DespatchWeb locked    -> locked
 * Prefs are the same three values: order (string[]), hidden (string[]),
 * widths (Record<string, number>).
 */
export interface JobsTableColumn<Row> {
  /** Stable id. Saved layouts reference it, so never rename one that has shipped. */
  id: string;
  /** Header text. */
  label: ReactNode;
  /** Shipped default width in px. Only applied when the host passes `columnWidths`. */
  width: number;
  /** Cell content. */
  render: (row: Row) => ReactNode;
  /**
   * Field name the host sorts by. Present = header is clickable and shows the
   * sort caret. Both hosts sort upstream of the table (Route Builder in
   * CockpitState via sortJobs and its saved filter presets, Route Viewer in
   * its run-jobs memo whose default key runOrder is not a column), so the
   * table only reports clicks and never reorders rows itself.
   */
  sortKey?: string;
  /** Shown when no saved layout exists. */
  defaultVisible: boolean;
  /** Column the user may not hide or move (DespatchWeb `locked`). */
  locked?: boolean;
  /** Extra class on the body cell (base padding is always applied). */
  cellClassName?: string;
  /** Native tooltip on the body cell. */
  cellTitle?: (row: Row) => string | undefined;
}

export type JobsTableSort = { key: string; dir: 'asc' | 'desc' };

/** Ids of the columns a registry shows when the user has no saved layout, in registry order. */
export function defaultVisibleColumnIds<Row>(columns: readonly JobsTableColumn<Row>[]): string[] {
  return columns.filter((c) => c.defaultVisible).map((c) => c.id);
}
