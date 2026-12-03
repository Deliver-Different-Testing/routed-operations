import { useQuery } from '@tanstack/react-query';
import { routeViewerService } from '../../services/routeViewerService';
import { tenantTime } from '../../lib/tenantDate';
import { useAuth } from '../../context/AuthContext';
import { RvBox } from './RvBox';
import { Box, Group, Text, Table } from '@mantine/core';
import classes from './RvScanDetailBox.module.css';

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
    queryKey: byBulk ? ['rv-scan-detail', selectedJobId, runDate] : ['rv-scan-detail', 'job', jobNumber, runDate],
    queryFn: () => (byBulk
      ? routeViewerService.getScanDetail(selectedJobId!, runDate)
      : routeViewerService.getScanDetail({ scan: jobNumber!, runDate })),
    enabled: hasSelection,
    staleTime: 5_000,
  });

  const rows = query.data ?? [];
  const tzOpts = { isUsTenant: user.isUsTenant, timeZone: user.timeZone };

  return (
    <RvBox title="Scan Detail">
      {!hasSelection && (
        <Box p="sm" fz="xs" className={classes.c1}>
          Select a job to see its scan history.
        </Box>
      )}
      {hasSelection && (
        <Table className={classes.c2}>
          <Table.Thead className={classes.c3}>
            <Table.Tr className={classes.c4}>
              <Table.Th className={classes.c5}>Time</Table.Th>
              <Table.Th className={classes.c5}>Scan</Table.Th>
              <Table.Th className={classes.c5}>Location</Table.Th>
              <Table.Th className={classes.c5}>Courier</Table.Th>
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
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
                <Table.Tr key={s.scanId ?? i} className={classes.c6}>
                  <Table.Td className={classes.c7}>
                    {s.scanDateTime ? tenantTime(s.scanDateTime, tzOpts) : (s.time ?? '-')}
                  </Table.Td>
                  <Table.Td className={classes.c5}>
                    <Group gap={4}>
                      <span>{scanText}</span>
                      {leg && (
                        <Text
                          data-testid="rv-scan-leg-badge"
                          component="span" display="inline-block" c="white" px={4} bdrs="sm" tt="uppercase" className={classes.c8}
                        >
                          {leg}
                        </Text>
                      )}
                      {items.map((label, idx) => (
                        <Text
                          key={`${label}-${idx}`}
                          data-testid="rv-scan-item-chip"
                          component="span" display="inline-block" px={4} bdrs="sm" bd="1px solid var(--dd-outline-variant)" className={classes.c9}
                        >
                          {label}
                        </Text>
                      ))}
                    </Group>
                    {(tote || run) && (
                      <Box
                        data-testid="rv-scan-toterun"
                        mt={2} className={classes.c10}
                      >
                        {tote && <span>Tote {tote}</span>}
                        {tote && run && <span> &middot; </span>}
                        {run && <span>Run {run}</span>}
                      </Box>
                    )}
                  </Table.Td>
                  <Table.Td className={classes.c11} title={location ?? undefined}>
                    {location ?? '-'}
                  </Table.Td>
                  <Table.Td className={classes.c12}>
                    <div>
                      {courier}
                      {s.isNpAgent && (
                        <Text component="span" ml={4} display="inline-block" c="white" px={4} bdrs="sm" className={classes.c13}>
                          NP
                        </Text>
                      )}
                    </div>
                    {role && (
                      <Box
                        data-testid="rv-scan-role"
                        className={classes.c10}
                      >
                        {role}
                      </Box>
                    )}
                  </Table.Td>
                </Table.Tr>
              );
            })}
            {rows.length === 0 && !query.isLoading && (
              <Table.Tr>
                <Table.Td className={classes.c14} colSpan={4}>
                  No scans for this job yet.
                </Table.Td>
              </Table.Tr>
            )}
            {query.isLoading && (
              <Table.Tr>
                <Table.Td className={classes.c14} colSpan={4}>
                  Loading...
                </Table.Td>
              </Table.Tr>
            )}
          </Table.Tbody>
        </Table>
      )}
    </RvBox>
  );
}
