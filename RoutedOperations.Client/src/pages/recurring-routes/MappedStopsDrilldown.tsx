import { useCallback, useEffect, useMemo, useState } from 'react';
import { LoadingState } from '../../components/common/LoadingState';
import { SpeedChip } from '@/components/tenant/SpeedChip';
import { ModalCloseButton } from '@/components/common/ModalCloseButton';
import { bulkJobService, BulkJobListItem, BulkJobDetail, JobSource } from '@/services/bulkJobService';
import { extractLinehaulError } from '@/services/linehaulService';
import { rateScheduleService, ReportingSpeed } from '@/services/rateScheduleService';
import { NativeSelect, TextInput, Group, Box, Stack, Text, SimpleGrid, Table } from '@mantine/core';
import { Button } from '../../components/common/Button';
import { Modal } from '../../components/common/Modal';
import styles from './MappedStopsDrilldown.module.css';

// Mapped Stops drill-down (Recurring Routes spec 5). Right-side panel listing
// the jobs on a linehaul run OR a recurring route; each row opens the
// Job-detail modal where Speed is the only editable field.
//
// `tab` decides the API path:
//   - 'run'   -> GET /api/recurring-linehaul-runs/{id}/jobs (Linehaul tab)
//   - 'route' -> GET /api/recurring-routes/{id}/jobs        (Routes tab)
//
// Not to be confused with a row's `source`, which is the TABLE the row came
// from (bulk / tuc / archive) and is what the detail + speed endpoints need
// alongside the id.
/** Matches the server's default. Kept here so the pager arithmetic and the
 *  request agree. */
const PAGE_SIZE = 50;

export function MappedStopsDrilldown({
  run,
  tab = 'run',
  onClose,
}: {
  run: { id: number; runName: string; fromDepotName: string; toDepotName: string };
  // Renamed from `source` when Bug 3 gave each ROW a `source` (which table it
  // came from). Two different things called source in one component was going
  // to get one of them passed to the wrong place.
  tab?: 'run' | 'route';
  onClose: () => void;
}) {
  const [jobs, setJobs] = useState<BulkJobListItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  // Debounced copy of `search`. The run tab sends it to the server, so typing
  // must not fire a request per keystroke.
  const [appliedSearch, setAppliedSearch] = useState('');
  const [page, setPage] = useState(1);
  // Total across the whole run, not the loaded page. null on the route tab, which
  // is not paged.
  const [total, setTotal] = useState<number | null>(null);
  // id alone is not unique across the three sources, so the selection carries
  // both. Same reason applySaved below matches on the pair.
  const [selectedJob, setSelectedJob] = useState<{ id: number; source: JobSource } | null>(null);

  useEffect(() => {
    const t = setTimeout(() => {
      setAppliedSearch(search);
      setPage(1);
    }, 300);
    return () => clearTimeout(t);
  }, [search]);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      if (tab === 'route') {
        // The Routes tab endpoint is not paged (it reads one table and the stop
        // counts there are small), so it keeps the whole-list + client-filter
        // behaviour.
        const list = await bulkJobService.listForRoute(run.id);
        setJobs(list);
        setTotal(null);
      } else {
        const result = await bulkJobService.listForLinehaulRun(run.id, page, PAGE_SIZE, appliedSearch);
        setJobs(result.entries);
        setTotal(result.total);
      }
    } catch (e: unknown) {
      setError(extractLinehaulError(e, 'Failed to load jobs'));
    } finally {
      setLoading(false);
    }
  }, [run.id, tab, page, appliedSearch]);

  useEffect(() => { load(); }, [load]);

  // The run tab filters on the server so the search covers every page; the route
  // tab still has the whole list in memory, so it filters here.
  const filtered = useMemo(() => {
    if (tab !== 'route') return jobs;
    const q = search.trim().toLowerCase();
    return q ? jobs.filter((j) => j.jobNumber.toLowerCase().includes(q)) : jobs;
  }, [jobs, search, tab]);

  const pageCount = total === null ? 1 : Math.max(1, Math.ceil(total / PAGE_SIZE));
  const firstOnPage = total === null || total === 0 ? 0 : (page - 1) * PAGE_SIZE + 1;
  const lastOnPage = total === null ? jobs.length : (page - 1) * PAGE_SIZE + jobs.length;

  const applySaved = (d: BulkJobDetail) => {
    setJobs((js) => js.map((j) => j.id === d.id && j.source === d.source
      ? { ...j, speedId: d.speedId, speedShortName: d.speedShortName, speedName: d.speedName, speedGroupingId: d.speedGroupingId, speedGroupingName: d.speedGroupingName }
      : j));
  };

  return (
    <Group gap={0} align="stretch" justify="flex-end" wrap="nowrap" pos="fixed" inset={0} className={styles.s1}>
      <Box pos="absolute" inset={0} className={styles.s2} onClick={onClose} />
      <Stack gap={0} pos="relative" w="100%" maw="48rem" h="100%" className={styles.s3}>
        <Group gap={0} align="flex-start" justify="space-between" wrap="nowrap" px={24} py="md" className={styles.s4}>
          <div>
            <h2 className={styles.s5}>Mapped Stops - {run.runName}</h2>
            <Text component="p" mt={2} className={styles.s6}>{run.fromDepotName || '-'} to {run.toDepotName || '-'}</Text>
          </div>
          <ModalCloseButton onClose={onClose} />
        </Group>

        <Box px={24} py="sm" className={styles.s4}>
          <TextInput w="100%" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search job #..." />
        </Box>

        <Box flex={1} className={styles.s7}>
          {error && <Box m="md" bdrs="sm" bd="1px solid var(--dd-outline-variant)" px="md" py="sm" fz="sm" className={styles.s8}>{error}</Box>}
          {loading ? (
            <LoadingState>Loading jobs...</LoadingState>
          ) : filtered.length === 0 ? (
            <Box p={40} ta="center" fz="sm" className={styles.s9}>
              {(tab === 'route' ? search.trim() : appliedSearch.trim())
                ? 'No jobs match your search.'
                : 'No jobs mapped to this run yet.'}
            </Box>
          ) : (
            <Table className={styles.s10}>
              <Table.Thead className={styles.s11}>
                <Table.Tr className={styles.s12}>
                  <Table.Th className={styles.s13}>Job #</Table.Th>
                  <Table.Th className={styles.s13}>Pickup</Table.Th>
                  <Table.Th className={styles.s13}>Drop</Table.Th>
                  <Table.Th className={styles.s13}>Speed</Table.Th>
                  <Table.Th className={styles.s13}>Despatch</Table.Th>
                  <Table.Th className={styles.s13}>Status</Table.Th>
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {filtered.map((j) => (
                  <Table.Tr key={`${j.source}:${j.id}`} className={styles.s14} onClick={() => setSelectedJob({ id: j.id, source: j.source })}>
                    <Table.Td className={styles.s15}>{j.jobNumber || '-'}</Table.Td>
                    <Table.Td className={styles.s16}>{j.pickup || '-'}</Table.Td>
                    <Table.Td className={styles.s16}>{j.drop || '-'}</Table.Td>
                    <Table.Td className={styles.s13}><SpeedChip shortName={j.speedShortName} name={j.speedName} groupingName={j.speedGroupingName} /></Table.Td>
                    <Table.Td className={styles.s17}>{[j.bookDate, j.bookTime].filter(Boolean).join(' ') || '-'}</Table.Td>
                    <Table.Td className={styles.s17}>{j.statusName || '-'}</Table.Td>
                  </Table.Tr>
                ))}
              </Table.Tbody>
            </Table>
          )}
        </Box>

        {total !== null && total > 0 && (
          <Group gap={0} justify="space-between" wrap="nowrap" px={24} py="sm" fz="xs" className={styles.s18}>
            <span>
              Showing {firstOnPage}-{lastOnPage} of {total}
              {appliedSearch.trim() ? ' matching' : ''}
            </span>
            <Group gap={8} wrap="nowrap">
              <Button variant="neutral" size="sm"
                type="button"
                disabled={page <= 1 || loading}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
              >
                Prev
              </Button>
              <span>Page {page} of {pageCount}</span>
              <Button variant="neutral" size="sm"
                type="button"
                disabled={page >= pageCount || loading}
                onClick={() => setPage((p) => p + 1)}
              >
                Next
              </Button>
            </Group>
          </Group>
        )}
      </Stack>

      {selectedJob !== null && (
        <JobDetailModal
          jobId={selectedJob.id}
          jobSource={selectedJob.source}
          onClose={() => setSelectedJob(null)}
          onSaved={applySaved}
        />
      )}
    </Group>
  );
}

// Job detail modal - Speed is the only editable field (spec 5.2).
function JobDetailModal({
  jobId,
  jobSource,
  onClose,
  onSaved,
}: {
  jobId: number;
  jobSource: JobSource;
  onClose: () => void;
  onSaved: (d: BulkJobDetail) => void;
}) {
  const [detail, setDetail] = useState<BulkJobDetail | null>(null);
  const [speeds, setSpeeds] = useState<ReportingSpeed[]>([]);
  const [speedId, setSpeedId] = useState<number>(0);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    (async () => {
      setLoading(true);
      setErr(null);
      try {
        const [d, s] = await Promise.all([bulkJobService.getDetail(jobId, jobSource), rateScheduleService.getSpeeds()]);
        if (!alive) return;
        setDetail(d);
        setSpeedId(d.speedId);
        setSpeeds(s.data);
      } catch (e: unknown) {
        if (alive) setErr(extractLinehaulError(e, 'Failed to load job'));
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => { alive = false; };
  }, [jobId, jobSource]);

  const grouped = useMemo(() => {
    const m = new Map<string, ReportingSpeed[]>();
    for (const s of speeds) {
      const key = s.groupingName ?? 'Other';
      (m.get(key) ?? m.set(key, []).get(key)!).push(s);
    }
    return [...m.entries()];
  }, [speeds]);

  const save = async () => {
    if (!detail) return;
    setSaving(true);
    setErr(null);
    try {
      const updated = await bulkJobService.updateSpeed(detail.id, speedId, detail.source);
      setDetail(updated);
      onSaved(updated);
    } catch (e: unknown) {
      setErr(extractLinehaulError(e, 'Failed to update speed'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open
      onClose={onClose}
      title={detail ? `Job ${detail.jobNumber}` : 'Job'}
      size="lg"
      footer={
        <>
          <Button variant="neutral" size="md" onClick={onClose}>Close</Button>
          {detail?.speedEditable && (
            <Button variant="primary" size="md" onClick={save} disabled={saving || speedId === detail.speedId}>
              {saving ? 'Saving...' : 'Save Speed'}
            </Button>
          )}
        </>
      }
    >
        <Box className={styles.s19}>
          {err && <Box bdrs="sm" bd="1px solid var(--dd-outline-variant)" px="sm" py={8} fz="sm" className={styles.s8}>{err}</Box>}
          {loading || !detail ? (
            <LoadingState>Loading...</LoadingState>
          ) : (
            <>
              <SimpleGrid cols={2} spacing={0} fz="sm" className={styles.s20}>
                <Field label="Customer" value={detail.customer} />
                <Field label="Status" value={detail.statusName} />
                <Field label="Pickup" value={detail.pickupAddress} />
                <Field label="Drop" value={detail.dropAddress} />
                <Field label="Despatch" value={[detail.bookDate, detail.bookTime].filter(Boolean).join(' ')} />
                <Field label="Linehaul run" value={detail.linehaulRunName ?? '-'} />
              </SimpleGrid>

              <div>
                <label className={styles.s21}>Speed (service level)</label>
                {detail.speedEditable ? (
                  <NativeSelect w="100%" value={speedId} onChange={(e) => setSpeedId(Number(e.target.value))}>
                    {grouped.map(([groupName, items]) => (
                      <optgroup key={groupName} label={groupName}>
                        {items.map((s) => <option key={s.id} value={s.id}>{s.shortName} - {s.name}</option>)}
                      </optgroup>
                    ))}
                  </NativeSelect>
                ) : (
                  <Group gap={8} wrap="nowrap">
                    <SpeedChip shortName={detail.speedShortName} name={detail.speedName} groupingName={detail.speedGroupingName} />
                    <Text component="span" className={styles.s6}>Locked - job is {detail.statusName.toLowerCase()}.</Text>
                  </Group>
                )}
              </div>

              {detail.notes && (
                <div>
                  <label className={styles.s21}>Notes</label>
                  <Text component="p" className={styles.s22}>{detail.notes}</Text>
                </div>
              )}
            </>
          )}
        </Box>
    </Modal>
  );
}

function Field({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <Box fz="xs" mb={2} className={styles.s9}>{label}</Box>
      <Box fz="sm" className={styles.s23}>{value || '-'}</Box>
    </div>
  );
}
