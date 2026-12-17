# Routed Ops: edit, move and resize columns inside widgets (Route Viewer + Route Builder) (Jacob)

**Date:** 18 Dec 2026
**Owner:** Jacob
**Raised by:** Steve, from the Cheetah Route Builder session with Dallin on 18 Dec 2026. Maria (Cheetah customer service) wants run, driver and status first in the jobs list.
**Baseline:** routed-operations `develop` 5103c67 (GitLab, 17 Dec 2026); DespatchWeb `develop` ee0b590a4 (GitLab, 17 Dec 2026)
**Related:** Kevin's Route Builder spec, Part 6 (shared jobs table), on routed-operations branch `docs/kevin-route-builder-gps-print-2026-12-18`.

## Why
Dispatch lets each user choose, reorder and resize the columns in its job lists. Routed Ops doesn't.
- In Routed Ops, **Edit columns** (Layouts menu → Edit columns, `BoxShell` / `LayoutsMenu`) moves and resizes **whole widgets** (boxes).
- It cannot change the columns **inside** a widget.

Maria works CAPS routes. In the jobs list she only needs run, driver and status, and she wants them first. Today she can't move them. Steve: users who get this in one app expect it in every app.

## What exists today
**Dispatch (DespatchWeb.Client) already has the pattern. Reuse it, don't reinvent it.**

| File | What it does |
|---|---|
| `components/job-list/JobListColumnEditor.tsx` | An inline "edit columns" mode above the table: drag handle (and arrow keys) to reorder, exact width, show/hide toggle. Locked structural columns are not listed. |
| `components/job-list/jobListPreferences.ts` | `JobListColumnPreferences { columnOrder: string[]; columnWidths: Record<string, number>; hiddenColumns: string[] }`, saved as one StaffPreference blob per list (`StaffPreferenceKey.JobListColumns*`). Fire-and-forget server sync, with a local copy. |
| `components/job-list/useJobListColumnPrefs.ts` | Hook that merges saved prefs with the column set (new columns appear, removed ones drop). |

The file header says its drag/keyboard reorder already "mirrors the panel shell (BoxShell + BoxHeader)", so it fits Routed Ops' look.

**Routed Ops (RoutedOperations.Client):**
- Layouts are saved per person per page in `StaffDispatchLayouts` (`BoxLayoutService`, `PUT /api/box-layouts`, `LayoutJson` up to 100,000 chars, 50 layouts per page).
- Pages: `RouteBuilder` (`pages/cockpitBoxes.ts`) and `RouteViewer` (`pages/route-viewer/runViewerBoxes.ts`).
- Column sets are hard-coded per widget. For example, `components/cockpit/JobsList.tsx` has a fixed `columns` array; `RunViewer.tsx` hard-codes the run jobs grid headers.
- `components/common/DataTable.tsx` is the shared table, with no column prefs.

## Scope: widgets with a table

| Page | Widget (box name) | Table today |
|---|---|---|
| Route Builder | Jobs (`jobs`) | `cockpit/JobsList.tsx` |
| Route Builder | Runs (`runs`) | `cockpit/RunList.tsx` |
| Route Builder | Run Builder (`runBuilder`) | stops on the selected run |
| Route Builder | Groups (`groups`) | jobs grouped by suburb/ZIP/time |
| Route Builder | Fleets (`fleets`) | fleets and couriers |
| Route Viewer | Run List (`runList`) | `route-viewer/RvRunList.tsx` |
| Route Viewer | Run (`runJobs`) | run jobs grid in `RunViewer.tsx` |
| Route Viewer | Pre Assigned / Returns / Exceptions | `RvRunListLite.tsx` |
| Route Viewer | Couriers (`couriers`) | couriers for the day |
| Route Viewer | Scan Detail (`scanDetail`) | `RvScanDetailBox.tsx` |

**Do first:** Route Builder Jobs, Route Viewer Run (`runJobs`), and Run Builder. That's what Maria and Dallin use. Then the rest.

Kevin's Part 6 makes Route Builder's Jobs list and Route Viewer's Run grid one shared `JobsTable` with a column registry. Build the column editor so it plugs into that registry. If Kevin's M15 isn't merged when you start, build the editor and persistence against `DataTable` and the Route Viewer run jobs grid first, then switch to `JobsTable` when it lands. Agree the column registry shape with Kevin at M0.

## Requirements
**R1 - Column registry per widget.**
- Each table widget declares its columns: stable `id`, label, accessor, default width, min width, sortable, and `locked` (structural columns such as the select checkbox and drag handle).
- Default order = today's order, so nothing changes for users who never edit.
- Tables can offer **more columns than they show by default**: the user can add a hidden column. Examples: Driver, Status and Run on the Route Builder Jobs widget; Pickup/Delivery and the status dot from Kevin's Parts 4-5.

**R2 - Edit mode inside the widget.**
- In the existing **Edit columns** mode (Layouts menu), each table widget's header shows a **Columns** button. Also add a small columns icon in each widget header, so users can edit one widget without entering layout edit mode.
- It opens the column editor, ported from Dispatch's `JobListColumnEditor`:
  - drag handle and arrow keys to reorder;
  - a show/hide toggle;
  - a width box;
  - Reset to default;
  - Done.
- Also allow dragging a column header to move it, and dragging the header's edge to resize, as Dispatch does.

**R3 - Saved with the layout.**
- Store each widget's `{ columnOrder, columnWidths, hiddenColumns }` **inside that layout's `LayoutJson`**, under the box: `boxes[].columns`. Then "Dallin" and "Maria" layouts each keep their own columns, and switching layout switches columns.
- Use the existing `PUT /api/box-layouts` save. No new table.
- Merge rules are the same as `useJobListColumnPrefs`: new registry columns appear (hidden or appended by default), and unknown ids are dropped.
- Old layouts with no `columns` keep today's defaults.

**R4 - Same look as Dispatch and the Routed Ops shell.**
- Use the Dispatch editor's look and keyboard behaviour, inside Routed Ops' `BoxShell` styling (Mantine, DFRNT design).
- Drawers don't blur the background (rule 2 Dec).
- Check against Marcus's DFRNT Usability Rules before review.

**R5 - Sorting keeps working.** Sorting follows the column, not its position. Hidden columns can't be the sort key: fall back to the default sort.

**R6 - No tenant or permission changes.** This is a personal layout preference. It needs no role action and no tenant setting.

## Decisions for Steve
| # | Question | Recommendation |
|---|---|---|
| D1 | Save columns per layout (in `LayoutJson`) or per user per widget (StaffPreference, as Dispatch does)? | **Per layout.** Routed Ops users already save named layouts, and a column set belongs with the layout. |
| D2 | Should a tenant admin set a default column layout for all their staff? | Not now. A later spec if tenants ask. |
| D3 | Reorder fields inside the Job Detail widget too (not a table)? | Not in this spec. Tables only. |

## Tests
1. Route Builder Jobs widget: move Run, Driver and Status to the front, hide Suburb, and widen Address. Reload the page: all kept.
2. Switch to another saved layout: its own columns show. Switch back: the edited columns return.
3. Route Viewer Run widget: same as test 1.
4. Reset to default: today's columns and order are back.
5. Keyboard only: reorder with arrow keys on the drag handle.
6. Sort by a moved column. Then hide the sort column: the sort falls back to the default.
7. A layout saved before this release opens with today's columns.
8. A new registry column added in a later release appears without breaking saved layouts.
9. Two users on the same tenant: each sees only their own columns.
10. Vitest for the merge rules and the `LayoutJson` round-trip; xUnit unaffected (no API change).

## Milestones

| # | Title | Done when |
|---|---|---|
| M0 | Reply + agree with Kevin | Jacob confirms the approach, D1-D3 answered, column registry shape agreed with Kevin (Part 6 R1) |
| M1 | Column editor + persistence | Editor ported from Dispatch into a shared Routed Ops component; `LayoutJson` `boxes[].columns` saved and merged; vitest for merge rules |
| M2 | First widgets | Route Builder Jobs, Route Viewer Run, and Run Builder use it, with the extra columns (Driver, Status, Run) available |
| M3 | Remaining widgets | Runs, Groups, Fleets, Run List, Pre Assigned / Returns / Exceptions, Couriers, Scan Detail |
| M4 | Staging test | Tests 1-9 pass on Cheetah staging; Steve or Kenneth ticks |
| M5 | Production | Released; Maria has run, driver and status first on her CAPS layout |
