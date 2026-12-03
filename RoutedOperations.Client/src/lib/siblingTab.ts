// Related-jobs tab click in the Route Viewer "Detail for Job" panel (#1134).
//
// Legacy homeControl.js:368-385 selectRelatedJob renders the clicked sibling
// straight from its payload and leaves the run list / grid selection alone
// ("purely local to the panel"). It never looks the sibling up in the run's
// rows, which matters because the parent of a routed family is never a run
// row (RVW_stpBulkRunJobs hides jobs with live children).
//
// So every tab shows the sibling payload ('sibling'), except the tab of the
// row already selected in the grid, which goes back to that row ('row').

export type SiblingPick = 'sibling' | 'row';

export function pickSiblingAction(
  sibling: { jobId: number },
  selectedRowJobId: number | null,
): SiblingPick {
  return selectedRowJobId != null && sibling.jobId === selectedRowJobId ? 'row' : 'sibling';
}
