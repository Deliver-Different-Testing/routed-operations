# Route Viewer: clicking the parent job tab shows no detail or price

**For:** Kevin · **From:** Steve · **Date:** 1 Dec 2026 · **Priority:** High (seen on Medical prod the day before the Medical demo)
**Repo:** gitlab.com/deliver-different/routed-operations · **Baseline:** develop `bf22383` (1 Dec 2026) · **Ticket:** Urgent Connection #1134 (screenshot attached there)

## What happens

Routed Operations > Run the day > Route Viewer. Select a run, select a job. The "Detail for Job" panel shows a tab for every job in the family: parent, `*LHP`, `*LH1` ... `*DEL`.

Click the parent tab. The panel shows no detail and no price. The leg tabs load.

On a routed pickup run the rows are the `*LHP` legs, and a leg's Pricing tile is $0.00. The price sits on the parent, so the parent tab is the only place an operator can see it from Route Viewer.

**Example (Medical prod, Tenant 8):** date 01/12/2026, region Hayward Response Center (Neo), run SFO10, row P6941LHP (3092 Good Samaritan Hospital, San Jose). Click tab `P6941`.

**It works elsewhere:** Dispatch > Job search, same day. Open P7036LHP, click tab `P7036`: the parent loads with Pricing $45.81.

## Cause (read from develop, not yet proven in a browser)

`wwwroot/app/react/pages/route-viewer/RunViewer.tsx`, the `onPickSibling` handler on `<RvJobDetail>` (about line 1132):

```tsx
onPickSibling={(sib) => {
  if (sib.bulkJobId > 0 && sib.job) {
    setSelectedJobId(sib.jobId ?? null);
    setSiblingOverride(null);
  } else {
    setSiblingOverride(sib);
  }
}}
```

The parent has a real `tblBulkJob` row, so it takes the first branch: the override is cleared and `selectedJobId` becomes the parent's `jobId`. `selectedRow` is then looked up in the current run's rows (about line 613):

```tsx
const selectedRow = selectedJobId != null
  ? runJobs.find((j) => j.jobId === selectedJobId) ?? null
  : null;
```

The parent is not a row on the run (the run lists the `*LHP` legs), so `selectedRow` is `null`. `RvJobDetail` then gets `initialJob={null}` and `bulkJobId={null}`, and its fallback query is disabled (`bulkJobId != null && bulkJobId > 0`). Nothing renders.

`Linehaul.tsx` (about line 746) does not have the fault: it passes `bulkJobId={siblingOverride?.bulkJobId ?? focusedJobId}` and sets `focusedJobId` to the sibling's `bulkJobId`, so the single-job fetch runs.

## Requirements

**R1. The parent tab loads in Route Viewer.** When the picked sibling is not a row in the current run's `runJobs`, keep it as the override so the panel renders from the sibling payload:

```tsx
onPickSibling={(sib) => {
  const onThisRun = sib.jobId != null && runJobs.some((j) => j.jobId === sib.jobId);
  if (sib.bulkJobId > 0 && sib.job && onThisRun) {
    setSelectedJobId(sib.jobId);
    setSiblingOverride(null);
  } else {
    setSiblingOverride(sib);
  }
}}
```

Check first that `sib.job` is populated for the parent by `getJobSiblings` (RVW_stpJobSiblings). If the parent comes back with `job: null`, the override has nothing to render either; in that case pass `bulkJobId={sib.bulkJobId}` and let the single-job fetch run, the way `Linehaul.tsx` does.

**R2. The Pricing tile on the parent shows the parent's price.** Same value Dispatch > Job search shows for that parent (P7036 = $45.81 on Medical prod on 1 Dec). Network-partner sessions still get no Pricing tile.

**R3. The run row stays selected.** Clicking the parent tab must not clear the highlighted row in the run's job list, and clicking any leg tab afterwards must still work. Clicking a different row in the list clears the override, as it does today.

**R4. Scan Detail and Client Intel follow the tab.** With the parent showing, the Scan Detail box and Client Intel use the parent, not the leg that was selected before. Today they are keyed on `selectedRowBulkJobId` / `selectedJobDetail`; make sure they read the override when one is set.

**R5. Same check on the other Route Viewer pages.** Customer Services and Print Manager pass a no-op `onPickSibling`. Confirm what clicking the parent tab does there and either make it load or hide tabs that cannot load. Do not leave a tab that does nothing.

**Not in this change:** Dispatch > Job search keeps the old leg in its panel headings after the parent tab is clicked ("Detail - P7036LHP", "Scan detail - P7036LHP" while P7036 is showing). That is DespatchWeb, noted on ticket #1134.

## Tests

- `RunViewer` render test: run with one `*LHP` row, siblings include a parent with `bulkJobId > 0` that is not in `runJobs`. Click the parent tab: the detail renders the parent's job number and price; the list row stays selected.
- Click parent, then `*LH1` (bulkJobId 0), then the parent again: each renders its own job (guards the cache collision the existing comment describes).
- Parent that IS a row on the run: behaviour unchanged (selection moves to that row, no override).
- NP session: no Pricing tile on the parent.

## Milestones

| # | Title | Done when |
|---|---|---|
| M0 | Read and reproduce | Reproduced on Medical staging or prod (SFO10 / P6941LHP, or any routed pickup run); cause above confirmed or corrected; questions back to Steve in the Slack channel |
| M1 | Parent tab loads (R1, R2) | Clicking the parent tab in Route Viewer shows the parent's detail and price |
| M2 | Selection, Scan Detail, Client Intel (R3, R4) | Run row stays selected; Scan Detail and Client Intel follow the tab |
| M3 | Other pages (R5) | Customer Services and Print Manager checked; no tab that does nothing |
| M4 | Tests | The four tests above pass; route-viewer suite green |
| M5 | Staging | Checked on Medical staging by Dane or Kenneth |
| M6 | Production | Released; ticket #1134 set to Released |
