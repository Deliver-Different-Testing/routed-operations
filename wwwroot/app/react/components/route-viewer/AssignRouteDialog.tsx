import { useEffect, useRef, useState } from 'react';
import { Radio, TextInput } from '@mantine/core';
import { Modal } from '../common/Modal';
import { Button } from '../common/Button';
import { useAuth } from '../../context/AuthContext';
import { routeViewerService } from '../../services/routeViewerService';
import { formatAssignmentToast, type AssignmentOutcome } from '../../lib/assignmentToast';
import { ApiError } from '../../services/api';

// Route Viewer Assign Route dialog (master Section 13.1 + P6). Unified
// 3-way picker: Courier / Agent / Network Partner. NP users see courier
// only. Typeahead is debounced 250ms with an anti-race `searchToken`
// (rapid typing does not let an earlier response overwrite a later one).
//
// The assign endpoint currently accepts either courierId / agentId /
// npAgentId - the picker fills exactly one and clears the others so
// there is no ambiguity server-side. Success callback receives the
// human-readable rollup ("Assigned Kerran Tetley to 12 jobs on run
// #204") which the caller toasts.
//
// Bucket search endpoints:
//   Courier  -> GET /runviewer/couriers/search?q=            (legacy,
//               NP-scoped server-side; returns { courierId, code, name })
//   Agent/NP -> GET /runviewer/jobs/{jobId}/assignable-targets/agents
//               ?q=&isNetworkPartner=&limit=  (returns { id, name, hint })
//
// The agent endpoint needs an anchor jobId for its NP scope guard.
// Callers that open the dialog from a job context (RvJobContextMenu)
// pass `anchorJobId`; callers with only a run in hand (RvRunContextMenu)
// leave it undefined, and we pass 0 - the scope guard no-ops for admin
// scope, and admin is the only scope that ever sees the Agent + NP tabs
// (NP users are locked to the courier-only variant just below).

interface Props {
  /** tucJob.UcjbId list pre-filtered by the caller. This is the
   *  legacy Run Viewer pattern (assignRouteDialogController.js: dialog
   *  is dumb, caller owns scope). Refactored 2026-09-18 out of the
   *  fetch-at-submit-with-hardcoded-Combined shape after George's
   *  Medical-Prod report - see lib/runViewerViewMode.ts. Callers must
   *  ensure ids are non-zero (assign endpoint keys off ucjbID and
   *  rejects 0s server-side). Empty list surfaces an inline error. */
  jobIds: number[];
  /** Human label used in the success toast: "run #204", "Job P123LHP",
   *  "12 selected jobs", etc. Whatever reads well in the toast. */
  runLabel: string;
  /** Optional anchor job id used by the Agent + NP search endpoint's
   *  NP scope guard. Callers with a selected job (job context menu)
   *  should pass it; run-scoped callers can omit and we default to 0. */
  anchorJobId?: number;
  /** #816: courier-only picker for the run menu's Pre-assign / Re-assign.
   *  The dialog does not assign jobs; it hands the picked courier's code
   *  to `onPick`, which returns the success summary. A thrown error (for
   *  example the SP's "not a current courier") shows inline. */
  courierAction?: {
    title: string;
    submitLabel: string;
    onPick: (courierCode: string) => Promise<string>;
  };
  onClose: () => void;
  onSuccess: (summary: string) => void;
}

type Bucket = 'courier' | 'agent' | 'np';

interface PickerRow {
  id: number;
  label: string;
  subtitle?: string;
  code?: string | null;
}

export function AssignRouteDialog({ jobIds, runLabel, anchorJobId, courierAction, onClose, onSuccess }: Props) {
  const user = useAuth();
  const [bucket, setBucket] = useState<Bucket>('courier');
  const [query, setQuery] = useState('');
  const [rows, setRows] = useState<PickerRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [picked, setPicked] = useState<PickerRow | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const tokenRef = useRef(0);
  const debounceRef = useRef<number | null>(null);

  // NP users (and the courier-only run actions) are locked to the
  // courier picker.
  const availableBuckets: Bucket[] = user.isNetworkPartner || courierAction
    ? ['courier']
    : ['courier', 'agent', 'np'];

  useEffect(() => {
    if (debounceRef.current) window.clearTimeout(debounceRef.current);
    debounceRef.current = window.setTimeout(() => runSearch(query), 250);
    return () => { if (debounceRef.current) window.clearTimeout(debounceRef.current); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, bucket]);

  const runSearch = async (q: string) => {
    const token = ++tokenRef.current;
    setLoading(true);
    setError(null);
    try {
      let nextRows: PickerRow[];
      if (bucket === 'courier') {
        const results = await routeViewerService.searchCouriers(q);
        if (tokenRef.current !== token) return;
        nextRows = results.map((c) => ({
          id: c.courierId,
          // Legacy tenants (medical-prod in particular) have couriers
          // with a null tucCourier.Code - render just the name so we
          // don't emit "George Test (null)" in the picker.
          label: c.code ? `${c.name} (${c.code})` : c.name,
          code: c.code,
        }));
      } else {
        // Agent + NP share one endpoint distinguished by the
        // isNetworkPartner flag. Backend requires an anchor jobId for
        // its NP scope guard; run-only callers pass 0 which is a no-op
        // for admin scope (see Props.anchorJobId).
        const isNp = bucket === 'np';
        const results = await routeViewerService.searchAgents(
          anchorJobId ?? 0,
          q,
          isNp,
          200,
        );
        if (tokenRef.current !== token) return;
        nextRows = results.map((a) => ({
          id: a.id,
          label: a.name ?? `#${a.id}`,
          subtitle: a.hint ?? undefined,
        }));
      }
      setRows(nextRows);
    } catch (e) {
      if (tokenRef.current === token) setError((e as Error).message);
    } finally {
      if (tokenRef.current === token) setLoading(false);
    }
  };

  const submit = async () => {
    if (!picked) return;
    setSubmitting(true);
    setError(null);
    try {
      if (courierAction) {
        // The run-level SPs key on the courier code, so a courier without
        // one cannot be pre-assigned.
        if (!picked.code) {
          setError('This courier has no code and cannot be pre-assigned.');
          return;
        }
        onSuccess(await courierAction.onPick(picked.code));
        return;
      }
      // Legacy Run Viewer pattern (assignRouteDialogController.js:210):
      // dialog is dumb, caller supplies JobIds. The assign endpoint
      // (POST /api/runviewer/jobs/assign) requires an explicit JobIds
      // list; the backend AssignAsync treats those ids as tucJob.UcjbId
      // (per-job scope guard + DES_stpJob_AutoDespatch SPs both key off
      // ucjbID). Callers filter ids > 0 up front - matches legacy
      // homeControl.js:2196 (`j.jobID`) and keeps synthetic Recurring
      // Route runs assignable (they carry real tucJob rows even though
      // tblBulkJob is empty). Empty list = caller bug; surface inline.
      if (jobIds.length === 0) {
        setError('No jobs to assign in the current selection.');
        return;
      }
      const targetType = bucket === 'courier'
        ? 'Courier' as const
        : bucket === 'agent'
          ? 'Agent' as const
          : 'NetworkPartner' as const;
      const result = await routeViewerService.assignRoute({
        jobIds, targetType, targetId: picked.id,
      });
      const label = bucket === 'courier' ? 'courier' : bucket === 'agent' ? 'agent' : 'network partner';
      if (result.failed > 0 && result.succeeded === 0) {
        // Every job failed - surface the first error verbatim so the
        // operator can act (FK violations, scope guard rejects, etc.).
        setError(result.errors[0] ?? `All ${result.failed} jobs failed to assign.`);
        return;
      }
      // Cheetah R1: a courier assign that took jobs off another driver, or
      // skipped completed jobs, says so ("Moved 3 jobs from 22 to 2.").
      // F3: a job that failed after it came off the old driver is named.
      const summary = bucket === 'courier' && ((result.moved ?? 0) > 0 || (result.rejected?.length ?? 0) > 0
        || (result.failedJobs?.length ?? 0) > 0)
        ? formatAssignmentToast(result)
        : result.failed > 0
        ? `Assigned ${picked.label} as ${label} to ${result.succeeded} of ${jobIds.length} jobs on ${runLabel} (${result.failed} failed).`
        : `Assigned ${picked.label} as ${label} to ${runLabel} (${result.succeeded} jobs).`;
      onSuccess(summary);
    } catch (e) {
      // F3: when every job failed the server answers 500 with the result in
      // the body; name the jobs now on nobody's phone instead of "HTTP 500".
      const body = e instanceof ApiError ? (e.body as { response?: AssignmentOutcome } | null) : null;
      setError(body?.response?.failedJobs?.length ? formatAssignmentToast(body.response) : (e as Error).message);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      open
      onClose={onClose}
      title={courierAction?.title ?? (user.isNetworkPartner ? 'Assign courier' : 'Assign route')}
      size="md"
      footer={
        <div className="flex justify-end gap-2">
          <Button variant="neutral" onClick={onClose}>Cancel</Button>
          <Button variant="primary" onClick={submit} disabled={!picked || submitting}>
            {submitting
              ? (courierAction ? 'Saving...' : 'Assigning...')
              : (courierAction?.submitLabel ?? 'Assign')}
          </Button>
        </div>
      }
    >
      {availableBuckets.length > 1 && (
        <div className="flex gap-2 mb-2 text-sm">
          {availableBuckets.map((b) => (
            <Radio
              key={b}
              size="sm"
              label={<span className="capitalize">{b === 'np' ? 'Network Partner' : b}</span>}
              checked={bucket === b}
              onChange={() => { setBucket(b); setPicked(null); }}
            />
          ))}
        </div>
      )}

      <TextInput
        size="sm"
        mb="xs"
        placeholder={`Search ${bucket === 'np' ? 'network partners' : bucket + 's'}...`}
        value={query}
        onChange={(e) => setQuery(e.currentTarget.value)}
        autoFocus
      />

      <div className="max-h-72 overflow-auto border border-[color:var(--mantine-color-default-border)] rounded">
        {loading && <div className="p-2 text-xs text-[color:var(--mantine-color-dimmed)]">Searching...</div>}
        {!loading && rows.length === 0 && (
          <div className="p-2 text-xs text-[color:var(--mantine-color-dimmed)]">
            No matches - type to search.
          </div>
        )}
        {rows.map((r) => (
          <button
            key={r.id}
            type="button"
            onClick={() => setPicked(r)}
            className={`w-full text-left px-2 py-1.5 text-sm border-b border-[color:color-mix(in_srgb,var(--mantine-color-default-border)_50%,transparent)] ${
              picked?.id === r.id ? 'bg-[color:var(--mantine-primary-color-light)]' : 'hover:bg-[color:var(--dd-surface-container)]'
            }`}
          >
            <div className="font-medium">{r.label}</div>
            {r.subtitle && <div className="text-xs text-[color:var(--mantine-color-dimmed)]">{r.subtitle}</div>}
          </button>
        ))}
      </div>

      {error && <div className="mt-2 text-xs text-error">{error}</div>}
    </Modal>
  );
}
