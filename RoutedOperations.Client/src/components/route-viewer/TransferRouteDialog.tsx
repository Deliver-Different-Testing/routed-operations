import { useEffect, useMemo, useState } from 'react';
import { LoadingState } from '../common/LoadingState';
import { Checkbox, NativeSelect, Group, Box, Text, Table } from '@mantine/core';
import { Modal } from '../common/Modal';
import { Button } from '../common/Button';
import { routeViewerService } from '../../services/routeViewerService';
import classes from './TransferRouteDialog.module.css';

// Route Viewer Transfer Route dialog (master Section 13.2 + P6). Two-step
// flow: (1) pick a target route from the tenant's active-route list
// (current run's route excluded) + choose whether to cascade the transfer
// to the recurring booking and to the route's zipcode polygon; (2)
// confirm banner with from -> to counts, plus a per-job preview table
// (legacy transfer-route-dialog.tpl.html lines 219-251) so the operator
// can eyeball the exact jobs / from-addresses / from-route colouring
// before pressing Transfer.
//
// Success rollup surfaces the number of jobs / bookings / zipcodes moved
// (master Section S.5 J7 - legacy only console.logs this, Route Viewer
// toasts it).

/** Minimal per-job shape the confirm-step preview table needs. Callers
 *  that already have BulkJob[] just map into this. */
export interface TransferJobPreview {
  jobId: number;
  jobNumber: string | null;
  fromAddress: string | null;
  /** Current run/route label shown in red. Null = unassigned. */
  currentRouteName: string | null;
}

interface Props {
  runId: number;
  onClose: () => void;
  onSuccess: (summary: string) => void;
  /** Optional pre-supplied job preview rows (job-scoped caller path,
   *  RvJobContextMenu). If omitted and runDate is set the dialog fetches
   *  the run's jobs on mount for the run-scoped caller path. */
  jobs?: TransferJobPreview[];
  /** Run date used to fetch the run's jobs when `jobs` is not supplied
   *  (yyyy-MM-dd). Ignored when `jobs` is provided. */
  runDate?: string;
  /** Run Jobs grid filters for the fetch path (#1001 D4), so the preview
   *  and the transfer cover what the operator sees, not the whole run. */
  filters?: {
    group?: string;
    regionIds?: number[];
    speedIds?: number[];
    clientIds?: number[];
    courierId?: number | null;
  };
}

type Step = 'pick' | 'confirm';

export function TransferRouteDialog({ runId, onClose, onSuccess, jobs, runDate, filters }: Props) {
  const [step, setStep] = useState<Step>('pick');
  const [routes, setRoutes] = useState<Array<{ routeId: number; label: string }>>([]);
  const [loading, setLoading] = useState(true);
  const [toRouteId, setToRouteId] = useState<number | ''>('');
  const [transferBooking, setTransferBooking] = useState(false);
  const [transferZipcodes, setTransferZipcodes] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fetchedJobs, setFetchedJobs] = useState<TransferJobPreview[] | null>(null);
  const [jobsLoading, setJobsLoading] = useState(false);

  // #1134 N3: a job-scoped dialog anchors on its first job, like legacy
  // transferRouteDialogController (anchorJobId = jobIds[0]); the server then
  // reports that job's own route, which holds when several runs are selected
  // and there is no single run id to derive it from.
  const anchorJobId = jobs && jobs.length > 0 && jobs[0].jobId > 0 ? jobs[0].jobId : undefined;

  useEffect(() => {
    setLoading(true);
    setError(null);
    routeViewerService.getTransferContext(anchorJobId).then((ctx) => {
      // Exclude the current route so the operator cannot transfer a run to
      // itself. A synthetic route run's id is -RouteId (RVW_stpBulkRuns_2),
      // so the current route is -runId; a real bulk run (id >= 0) is not a
      // route and excludes nothing. (Before #1004 this compared the run id
      // itself, which never matched a route run and could hide an unrelated
      // route whose id equalled a bulk run id.) The anchor job's route wins.
      const currentRouteId = ctx.currentRouteId ?? (runId < 0 ? -runId : null);
      setRoutes(ctx.routes.filter((r) => r.routeId !== currentRouteId));
    }).catch((e) => setError((e as Error).message))
      .finally(() => setLoading(false));
  }, [runId, anchorJobId]);

  // Run-scoped preview: when the caller (RvRunContextMenu) does not
  // hand us a jobs array, hydrate one from the run's job list so the
  // step-2 table still shows something meaningful.
  const filtersKey = JSON.stringify(filters ?? null);
  // #1001 D4: fetched with the grid filters. Not gated on runId > 0: a
  // synthetic route run has a negative id and is the common case.
  useEffect(() => {
    if (jobs || !runDate || runId === 0) return;
    setJobsLoading(true);
    routeViewerService.getRunJobs(runId, runDate, filters).then((rows) => {
      setFetchedJobs(rows.map((r) => ({
        jobId: r.jobId,
        jobNumber: r.jobNumber,
        fromAddress: r.fromAddress,
        currentRouteName: r.runName,
      })));
    }).catch(() => {
      // Preview is decorative; do not block the transfer flow if the
      // per-job fetch fails - fall back to the banner-only view.
      setFetchedJobs([]);
    }).finally(() => setJobsLoading(false));
    // filtersKey stands in for `filters` so an inline object from the
    // caller does not refetch on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jobs, runDate, runId, filtersKey]);

  const previewJobs: TransferJobPreview[] = useMemo(
    () => jobs ?? fetchedJobs ?? [],
    [jobs, fetchedJobs],
  );

  const toRoute = useMemo(
    () => routes.find((r) => r.routeId === toRouteId) ?? null,
    [routes, toRouteId],
  );

  // The ids sent are exactly the rows in the preview table: the caller's
  // `jobs`, or the filtered fetch. The server does NOT derive a run set
  // from an empty list; it rejects it with 400 (RunViewerRouteTransferController
  // Transfer guard), which is what the run menu used to hit.
  const transferIds = useMemo(
    () => previewJobs.map((j) => j.jobId).filter((id) => id > 0),
    [previewJobs],
  );

  const doTransfer = async () => {
    if (!toRoute) return;
    if (transferIds.length === 0) {
      setError('No jobs to transfer for the current filters.');
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const result = await routeViewerService.transferRoute({
        jobIds: transferIds,
        toRouteId: toRoute.routeId,
        transferBooking,
        transferZipcodes,
      });
      // Response field names come from the backend TransferRouteResult
      // (RouteTransferDto.cs:55): `succeeded` = jobs moved,
      // `bookingsAffected` = recurring templates re-stamped,
      // `zipCodesMoved` = zips moved with the cascade opt-in.
      const bits: string[] = [`${result.succeeded} jobs`];
      if (transferBooking && result.bookingsAffected > 0) bits.push(`${result.bookingsAffected} bookings`);
      if (transferZipcodes && result.zipCodesMoved > 0) bits.push(`${result.zipCodesMoved} zipcodes`);
      // #1004: anchors the proc did not move (status other than OK /
      // NoChange) are reported, not folded into the success count.
      const notMoved = result.failed > 0
        ? ` ${result.failed} not moved: ${(result.errors ?? []).join('; ')}`
        : '';
      onSuccess(`Transferred ${bits.join(', ')} from run #${runId} to ${toRoute.label}.${notMoved}`);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      open
      onClose={onClose}
      title="Transfer route"
      size="lg"
      footer={
        <Group gap={0} align="stretch" justify="space-between" wrap="nowrap" w="100%">
          <div>
            {step === 'confirm' && (
              <Button variant="ghost" onClick={() => setStep('pick')}>← Back</Button>
            )}
          </div>
          <Group gap={8} align="stretch" wrap="nowrap">
            <Button variant="neutral" onClick={onClose}>Cancel</Button>
            {step === 'pick' ? (
              <Button
                variant="primary"
                onClick={() => setStep('confirm')}
                disabled={!toRoute}
              >
                Next
              </Button>
            ) : (
              <Button
                variant="warning"
                onClick={doTransfer}
                disabled={submitting || (jobsLoading && !jobs) || transferIds.length === 0}
              >
                {submitting ? 'Transferring...' : 'Transfer'}
              </Button>
            )}
          </Group>
        </Group>
      }
    >
      {step === 'pick' && (
        <>
          <Box fz="sm" mb={8} className={classes.c1}>
            Target route
          </Box>
          {loading && <LoadingState>Loading routes...</LoadingState>}
          {!loading && (
            <NativeSelect
              size="sm"
              value={toRouteId}
              onChange={(e) => setToRouteId(e.currentTarget.value ? Number(e.currentTarget.value) : '')}
              data={[
                { value: '', label: '-- pick a route --' },
                ...routes.map((r) => ({ value: String(r.routeId), label: r.label })),
              ]}
            />
          )}

          <Box mt="sm" fz="sm" className={classes.c3}>
            <Checkbox
              size="sm"
              checked={transferBooking}
              onChange={(e) => setTransferBooking(e.currentTarget.checked)}
              label={
                <span>
                  Also transfer the recurring booking template
                  <Text component="span" className={classes.c2}> (cascade parent + children)</Text>
                </span>
              }
            />
            <Checkbox
              size="sm"
              checked={transferZipcodes}
              onChange={(e) => setTransferZipcodes(e.currentTarget.checked)}
              label={
                <span>
                  Also transfer the zipcode polygon
                  <Text component="span" className={classes.c2}> (RouteZipcodes rows)</Text>
                </span>
              }
            />
          </Box>
        </>
      )}

      {step === 'confirm' && toRoute && (
        <div>
          <Box bd="1px solid var(--dd-outline-variant)" bdrs="sm" p="sm" mb={8} fz="sm" className={classes.c4}>
            <Box fz="xs" className={classes.c2}>From</Box>
            <Box fw={500}>Run #{runId}</Box>
            <Box my={4} ta="center" className={classes.c2}>↓</Box>
            <Box fz="xs" className={classes.c2}>To</Box>
            <Box fw={500}>{toRoute.label}</Box>
          </Box>
          <Box fz="xs" mb={8} className={classes.c2}>
            {transferBooking ? '- Recurring booking template will move with the jobs.' : '- Recurring booking stays on the source route.'}
            <br />
            {transferZipcodes ? '- Zipcode polygon moves with the route.' : '- Zipcode polygon stays on the source route.'}
          </Box>

          {/* Per-job preview table (legacy dialog lines 219-251). One row
              per selected job; the From Route cell is red and the To
              Route cell is green so the eye picks up the transfer
              direction at a glance. */}
          <Box bd="1px solid var(--dd-outline-variant)" bdrs="sm" mah={256} className={classes.c5}>
            <Table
              className={classes.c6}
              data-testid="transfer-preview-table"
            >
              <Table.Thead className={classes.c7}>
                <Table.Tr className={classes.c8}>
                  <Table.Th className={classes.c9}>Job #</Table.Th>
                  <Table.Th className={classes.c9}>From Address</Table.Th>
                  <Table.Th className={classes.c9}>From Route</Table.Th>
                  <Table.Th className={classes.c9}>To Route</Table.Th>
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {jobsLoading && !jobs && (
                  <Table.Tr>
                    <Table.Td colSpan={4} className={classes.c10}>
                      Loading jobs...
                    </Table.Td>
                  </Table.Tr>
                )}
                {!jobsLoading && previewJobs.length === 0 && (
                  <Table.Tr>
                    <Table.Td colSpan={4} className={classes.c10}>
                      No jobs to display
                    </Table.Td>
                  </Table.Tr>
                )}
                {previewJobs.map((row) => (
                  <Table.Tr key={row.jobId} className={classes.c11}>
                    <Table.Td className={classes.c12}>
                      {row.jobNumber || `#${row.jobId}`}
                    </Table.Td>
                    <Table.Td className={classes.c13}>{row.fromAddress || '-'}</Table.Td>
                    <Table.Td data-route="from" className={classes.c14}>
                      {row.currentRouteName || 'unassigned'}
                    </Table.Td>
                    <Table.Td data-route="to" className={classes.c15}>
                      {toRoute.label}
                    </Table.Td>
                  </Table.Tr>
                ))}
              </Table.Tbody>
            </Table>
          </Box>
        </div>
      )}

      {error && <Box mt={8} fz="xs" c="red">{error}</Box>}
    </Modal>
  );
}
