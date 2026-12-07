// Toast text after a roster add / remove or a route default change. The server
// puts the roster driver on the route's jobs from tomorrow and returns how many
// changed (jobsUpdated). null means that step failed or timed out: the roster
// entry is still saved and the overnight run puts the driver on the jobs instead.
// jobsPending > 0 means the server stopped at its time budget and the nightly
// run does the rest.

export function rosterJobsToast(
  prefix: string,
  jobsUpdated: number | null | undefined,
  jobsPending?: number | null,
): {
  message: string;
  kind: 'success' | 'info';
} {
  if (jobsUpdated == null) {
    return { message: `${prefix}. Jobs will update on the overnight run.`, kind: 'info' };
  }
  const updated = `${prefix}. ${jobsUpdated} job${jobsUpdated === 1 ? '' : 's'} updated`;
  if (jobsPending != null && jobsPending > 0) {
    return { message: `${updated}, ${jobsPending} more will update on the overnight run.`, kind: 'info' };
  }
  return { message: updated, kind: 'success' };
}

// Route edit save / pause. The server sends job counts only when the default
// target or Active changed (the only edits that move jobs); otherwise the plain
// message stands.
export function routeSaveToast(
  prefix: string,
  res: { jobsUpdated?: number | null; jobsPending?: number | null } | object,
): { message: string; kind: 'success' | 'info' } {
  if ('jobsUpdated' in res) {
    const r = res as { jobsUpdated?: number | null; jobsPending?: number | null };
    return rosterJobsToast(prefix, r.jobsUpdated, r.jobsPending);
  }
  return { message: prefix, kind: 'success' };
}
