# Route Viewer: click the Courier / Agent cell to assign (same as dispatch web)

**For:** Kevin
**Date:** 16 December 2026
**Raised by:** a Routed Operations user via George. On Route Viewer they clicked the empty Courier
cell ("-") on a Run List row, nothing happened, and they assumed assigning was broken. Assigning
only works from the right-click menu (Assign Route), which they did not know about.
**Repo:** routed-operations, develop `93df843`
**Front end only.** No API, SP or migration change.

## What dispatch web does

In dispatch web the assign picker is opened by a plain click, not only from a menu:

- Job detail: the **Courier** field is clickable (`JobFieldsSection.tsx` `onCourierClick` ->
  `useJobActions.handleCourierClick`) and opens the universal `DispatchDialog` on the Courier tab,
  with Agent / Network Partner (and DFRNT Partner) as the other options.
- Job list: select rows and press the toolbar **Dispatch** button (`JobListPanel.tsx`
  `handleBulkDispatchClick`), same dialog in bulk mode.
- The right-click menu still has Dispatch / Re-dispatch, so the menu is an extra route in, not the
  only one.

## What Route Viewer does today

- `RvRunList.tsx` (Run List): the Agent/NP and Courier cells (around lines 326-344) are plain text.
  A left click only selects the row. Assign Route is in `RvRunContextMenu`, reached by right-click
  (`RunViewer.tsx` `onContextMenu`, line ~414).
- `RvRunListLite.tsx` (Pre Assigned / Returns / Exceptions): same, Courier cell is plain text
  (line ~160).
- `RvJobDetail.tsx` (Detail): the Agent and Courier info cards (lines ~374-388) are read-only.
- The dialog we need already exists: `AssignRouteDialog.tsx` is the 3-way Courier / Agent /
  Network Partner picker (courier only for NP users). It is just not reachable without right-click.

## The change

### A1. Make the Courier and Agent/NP cells clickable in the Run List

In `RvRunList.tsx`, render both cells as a small button (unstyled, text-link look, pointer cursor,
underline or a pencil icon on hover, `title="Assign courier"` / `"Assign agent"`). Empty cells keep
the "-" but become an "Assign" affordance too, since that is exactly the case the user hit.

- Click must `stopPropagation()` so the row click does not also toggle the selection, then select
  the row (same as `onContextMenu` does: replace the selection with this row unless it is already
  in it) and open the assign dialog.
- Courier cell opens the dialog on the **Courier** tab, Agent/NP cell opens it on **Agent** (or
  **Network Partner** when `run.isNpAgent`).
- Keyboard: the button is focusable, Enter/Space opens it.

### A2. Same for Pre Assigned / Returns / Exceptions

`RvRunListLite.tsx` Courier cell, same behaviour as A1 (Courier tab).

### A3. Job Detail cards

In `RvJobDetail.tsx`, make the Courier card's Name row and the Agent card's Name row clickable
(dispatch web's job-detail behaviour). These assign the one job: `jobIds=[job.jobId]`,
`anchorJobId=job.jobId`, `runLabel="Job {jobNumber}"`. Respect the existing `readOnlyEdit` /
locked rules: no click when the job is read-only for this user.

### A4. Pull the run-assign logic out of the context menu

The scoping that makes Assign Route correct lives inside `RvRunContextMenu`
(`resolveScopedJobs`: visible grid rows when the run is on screen, otherwise one fetch per row with
the grid's filters, narrowed by `runRowJobFilters` for split-courier rows, plus `matchesViewMode`).
The cell click must use exactly the same job set, or it will reintroduce the Medical-Prod
"assigned jobs outside the current view" bug fixed on 2026-09-18 and the #1001 D4 / #323 fixes.

Move `resolveScopedJobs` + `doAssign` + the `AssignRouteDialog` render into a hook, e.g.
`useRunAssign({ rows, runId, runDate, viewMode, filters, visibleJobIds, visibleJobs, onDone })`
returning `{ openAssign(initialBucket), assignLoading, assignDialog }`. `RvRunContextMenu` and
`RunViewer.tsx` (for the cell clicks) both use it. `RunViewer` already computes `visibleJobIds` /
`visibleJobs` for the menu (`ctxMenuIsGridRow`), so pass the same values.

### A5. `AssignRouteDialog`: open on a chosen tab

Add `initialBucket?: 'courier' | 'agent' | 'np'` (default `'courier'`), ignored when only
`['courier']` is available (NP users, `courierAction`). Nothing else in the dialog changes: same
search endpoints, same toast text, same error handling.

### A6. Pre-assigned rows

On a pre-assigned row (`preAssigned === 1`) the menu offers Re-assign / Unassign driver via
`courierAction`. The Courier cell click on a pre-assigned row should open the dialog with that same
`courierAction` (title "Re-assign to another driver") rather than the plain assign, so the click
does what the menu does for that row.

## Keep as is

- Right-click menu stays, with all its items (Transfer Route, UnAssign, Release, etc.).
- Drag a courier from the Couriers box onto a run (`onDropCourier`) stays.
- NP users still only see the courier picker; label "Assign courier".

## Done when

1. On Route Viewer, left-click the "-" Courier cell of an unassigned Run List row: the Assign route
   dialog opens on the Courier tab, scoped to that row's jobs for the current view mode/filters;
   assigning shows the usual toast and the row updates.
2. Left-click the Agent/NP cell: same dialog on the Agent tab (NP tab if the run's agent is NP).
3. Same from the Pre Assigned / Returns / Exceptions Courier cell, and from the Job Detail Courier /
   Agent cards (single job).
4. Clicking the cell does not also toggle multi-select; clicking elsewhere on the row still selects.
5. A pre-assigned row's Courier cell opens Re-assign.
6. Right-click menu Assign Route still works and assigns the same jobs as the cell click for the
   same row (one shared hook).
7. Tests: extend `RvRunList.test.tsx`, `RvRunListLite.test.tsx`, `RvJobDetail.actions.test.tsx`,
   `AssignRouteDialog.test.tsx` (initialBucket) and `RvRunContextMenu.test.tsx` (still passes after
   the hook extraction).
