import { useQuery } from '@tanstack/react-query';
import { routeViewerService } from '../../services/routeViewerService';
import { tenantTime } from '../../lib/tenantDate';
import { useAuth } from '../../context/AuthContext';
import { RvBox } from './RvBox';

// Scan detail box (master Section 7.13.1). Renders Time / Scan / Location /
// Courier columns for the currently selected job. Loads via
// GET /api/runviewer/scans/detail?jobId= on selectJob.
//
// Extended context per legacy scanList.tpl (2026-07-02 Steve mockup):
//  - Leg badge chip next to Scan Type (e.g. LH1, DEL).
//  - Item chips strip (parsed from ItemLabels JSON string).
//  - Tote/Run subline under the Scan cell.
//  - Location column (4th column).
//  - Courier role subtitle (e.g. Driver, Handler) under courier name.
//  - NP chip stays right of the courier name when the scan came from an
//    NP driver.

interface Props {
  selectedJobId: number | null;
  /** Used when there is no bulk job to key on (linehaul master job, LH
   *  legs with no tblBulkJob row): scans are looked up by job number. */
  jobNumber?: string | null;
  runDate?: string;
}

// Parse ItemLabels (JSON string array of barcodes). Returns [] on any
// parse error so bad server data cannot crash the panel.
function parseItemLabels(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return parsed.filter((x): x is string => typeof x === 'string' && x.length > 0);
    }
    return [];
  } catch {
    return [];
  }
}

export function RvScanDetailBox({ selectedJobId, jobNumber, runDate }: Props) {
  const user = useAuth();
  // Job number only wins when there is no real bulk job id; other pages
  // (Run Viewer, Print Manager) pass selectedJobId alone, unchanged.
  const byNumber = !!jobNumber && (selectedJobId == null || selectedJobId <= 0);
  const byBulk = !byNumber && selectedJobId != null;
  const hasSelection = byBulk || byNumber;
  const query = useQuery({
    queryKey: byBulk ? ['rv-scan-detail', selectedJobId] : ['rv-scan-detail', 'job', jobNumber, runDate],
    queryFn: () => routeViewerService.getScanDetail(
      byBulk ? selectedJobId! : { scan: jobNumber!, runDate },
    ),
    enabled: hasSelection,
    staleTime: 5_000,
  });

  const rows = query.data ?? [];
  const tzOpts = { isUsTenant: user.isUsTenant, timeZone: user.timeZone };

  return (
    <RvBox title="Scan Detail">
      {!hasSelection && (
        <div className="p-3 text-xs text-[color:var(--mantine-color-dimmed)]">
          Select a job to see its scan history.
        </div>
      )}
      {hasSelection && (
        <table className="w-full text-xs">
          <thead className="sticky top-0 bg-[color:var(--mantine-color-body)] border-b border-[color:var(--mantine-color-default-border)]">
            <tr className="text-left text-[color:var(--mantine-color-dimmed)] uppercase text-[10px]">
              <th className="px-2 py-1">Time</th>
              <th className="px-2 py-1">Scan</th>
              <th className="px-2 py-1">Location</th>
              <th className="px-2 py-1">Courier</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((s: any, i: number) => {
              const items = parseItemLabels(s.itemLabels);
              const leg = s.leg ?? null;
              const tote = s.tote ?? null;
              const run = s.run ?? null;
              const location = s.location ?? null;
              const role = s.role ?? null;
              const courier = s.courier ?? s.courierName ?? '-';
              const scanText = s.scanDetail ?? s.scanType ?? '-';
              return (
                <tr key={s.scanId ?? i} className="border-b border-[color:color-mix(in_srgb,var(--mantine-color-default-border)_50%,transparent)] align-top">
                  <td className="px-2 py-1 font-mono whitespace-nowrap">
                    {s.scanDateTime ? tenantTime(s.scanDateTime, tzOpts) : (s.time ?? '-')}
                  </td>
                  <td className="px-2 py-1">
                    <div className="flex items-center gap-1 flex-wrap">
                      <span>{scanText}</span>
                      {leg && (
                        <span
                          data-testid="rv-scan-leg-badge"
                          className="inline-block bg-[color:var(--mantine-primary-color-filled)] text-white text-[10px] px-1 rounded uppercase"
                        >
                          {leg}
                        </span>
                      )}
                      {items.map((label, idx) => (
                        <span
                          key={`${label}-${idx}`}
                          data-testid="rv-scan-item-chip"
                          className="inline-block bg-[color:var(--dd-surface-container)] text-[color:var(--mantine-color-text)] text-[10px] px-1 rounded border border-[color:var(--mantine-color-default-border)]"
                        >
                          {label}
                        </span>
                      ))}
                    </div>
                    {(tote || run) && (
                      <div
                        data-testid="rv-scan-toterun"
                        className="mt-0.5 text-[10px] text-[color:var(--mantine-color-dimmed)]"
                      >
                        {tote && <span>Tote {tote}</span>}
                        {tote && run && <span> &middot; </span>}
                        {run && <span>Run {run}</span>}
                      </div>
                    )}
                  </td>
                  <td className="px-2 py-1 max-w-[180px] truncate" title={location ?? undefined}>
                    {location ?? '-'}
                  </td>
                  <td className="px-2 py-1 whitespace-nowrap">
                    <div>
                      {courier}
                      {s.isNpAgent && (
                        <span className="ml-1 inline-block bg-[color:var(--mantine-color-orange-filled)] text-white text-[10px] px-1 rounded">
                          NP
                        </span>
                      )}
                    </div>
                    {role && (
                      <div
                        data-testid="rv-scan-role"
                        className="text-[10px] text-[color:var(--mantine-color-dimmed)]"
                      >
                        {role}
                      </div>
                    )}
                  </td>
                </tr>
              );
            })}
            {rows.length === 0 && !query.isLoading && (
              <tr>
                <td className="px-3 py-4 text-center text-[color:var(--mantine-color-dimmed)]" colSpan={4}>
                  No scans for this job yet.
                </td>
              </tr>
            )}
            {query.isLoading && (
              <tr>
                <td className="px-3 py-4 text-center text-[color:var(--mantine-color-dimmed)]" colSpan={4}>
                  Loading...
                </td>
              </tr>
            )}
          </tbody>
        </table>
      )}
    </RvBox>
  );
}
