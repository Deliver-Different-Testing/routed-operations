// Historic Archive Upload drill-down modal. Opens when the operator
// clicks a batch row on the Import history table.
//
// Two tabs:
//   'jobs'   - paged list of tucJobArchive rows produced by the batch
//              (via GET /api/historic-archive/batches/{id}/jobs). Empty
//              tab body when the batch had 0 inserts.
//   'errors' - persisted per-row rejection reasons (via GET
//              /api/historic-archive/batches/{id}). Empty tab body when
//              the batch had 0 rejections.
//
// The initial tab defaults to whichever side has content:
//   - inserted > 0 -> 'jobs'
//   - inserted = 0 AND rejected > 0 -> 'errors'
//   - inserted = 0 AND rejected = 0 -> 'jobs' (empty state)
//
// Jobs are fetched lazily on first render of the 'jobs' tab; errors
// arrive with the initial batch-detail GET so no separate fetch is
// needed there.
//
// Both fetches share the operator-visible "Loading..." state; render
// per-row errors + jobs as compact tables mirroring the history-view
// table style so the UI is instantly familiar.

import { useCallback, useEffect, useMemo, useState } from 'react';
import { Modal } from '../common/Modal';
import { Button } from '../common/Button';
import { useToast } from '../../context/ToastContext';
import { downloadCsv } from '../../lib/csvExport';
import {
  historicArchiveService,
  type HistoricArchiveBatch,
  type HistoricArchiveBatchDetail,
  type HistoricArchiveJob,
} from '../../services/historicArchiveService';
import { Box, Group, Text, SimpleGrid, Table } from '@mantine/core';
import styles from './BatchDetailModal.module.css';

type Tab = 'jobs' | 'errors';

interface Props {
  batch: HistoricArchiveBatch | null;
  open: boolean;
  onClose: () => void;
}

const PAGE_SIZE = 50;

export function BatchDetailModal({ batch, open, onClose }: Props) {
  const toast = useToast();

  const [detail, setDetail] = useState<HistoricArchiveBatchDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);

  const [jobs, setJobs] = useState<HistoricArchiveJob[]>([]);
  const [jobsTotal, setJobsTotal] = useState(0);
  const [jobsOffset, setJobsOffset] = useState(0);
  const [jobsLoading, setJobsLoading] = useState(false);
  const [jobsFetched, setJobsFetched] = useState(false);

  const initialTab: Tab = useMemo(() => {
    if (!batch) return 'jobs';
    if (batch.insertedCount === 0 && batch.rejectedCount > 0) return 'errors';
    return 'jobs';
  }, [batch]);
  const [tab, setTab] = useState<Tab>(initialTab);

  // Fetch batch detail (for the errors payload) once the modal opens on
  // a real batch. Batch-detail read is cheap; the Jobs fetch happens
  // only when the 'jobs' tab is actually rendered.
  useEffect(() => {
    if (!open || !batch) {
      setDetail(null);
      setJobs([]);
      setJobsTotal(0);
      setJobsOffset(0);
      setJobsFetched(false);
      return;
    }
    setTab(initialTab);
    setDetailLoading(true);
    historicArchiveService
      .getBatch(batch.id)
      .then(setDetail)
      .catch((e) => toast.show((e as Error).message ?? 'Failed to load batch detail.', 'error'))
      .finally(() => setDetailLoading(false));
  }, [open, batch, initialTab, toast]);

  const loadJobs = useCallback(
    async (offset: number) => {
      if (!batch) return;
      setJobsLoading(true);
      try {
        const page = await historicArchiveService.getBatchJobs(batch.id, PAGE_SIZE, offset);
        setJobs(page.rows);
        setJobsTotal(page.total);
        setJobsOffset(offset);
        setJobsFetched(true);
      } catch (e) {
        toast.show((e as Error).message ?? 'Failed to load imported jobs.', 'error');
      } finally {
        setJobsLoading(false);
      }
    },
    [batch, toast],
  );

  // Lazy fetch the first jobs page on the first render of the 'jobs' tab
  // for a batch that actually has inserted rows.
  useEffect(() => {
    if (!open || !batch) return;
    if (tab !== 'jobs') return;
    if (jobsFetched) return;
    if (batch.insertedCount === 0) return;
    void loadJobs(0);
  }, [open, batch, tab, jobsFetched, loadJobs]);

  const downloadErrors = () => {
    if (!detail || detail.errors.length === 0) return;
    const rows: (string | number)[][] = [
      ['RowIndex', 'JobNumber', 'Message'],
      ...detail.errors.map((e) => [e.rowIndex, e.jobNumber ?? '', e.message]),
    ];
    downloadCsv(rows, `historic-archive-batch-${detail.id}-errors.csv`);
  };

  if (!batch) return null;

  const title = `Batch #${batch.id} - ${batch.fileName}`;
  const inserted = batch.insertedCount;
  const rejected = batch.rejectedCount;

  return (
    <Modal open={open} onClose={onClose} title={title} size="5xl">
      <Box fz="sm" className={styles.s1}>
        <BatchSummaryHeader batch={batch} />

        <Group gap={8} align="stretch" wrap="nowrap" className={styles.s2}>
          <TabButton active={tab === 'jobs'} onClick={() => setTab('jobs')}>
            Imported jobs {inserted > 0 && <Text component="span" ml={4} className={styles.s3}>({inserted})</Text>}
          </TabButton>
          <TabButton active={tab === 'errors'} onClick={() => setTab('errors')}>
            Rejected rows {rejected > 0 && <Text component="span" ml={4} c="orange">({rejected})</Text>}
          </TabButton>
        </Group>

        {tab === 'jobs' && (
          <JobsTab
            batch={batch}
            jobs={jobs}
            total={jobsTotal}
            offset={jobsOffset}
            loading={jobsLoading}
            onReload={() => loadJobs(jobsOffset)}
            onPage={(newOffset) => loadJobs(newOffset)}
          />
        )}

        {tab === 'errors' && (
          <ErrorsTab
            detail={detail}
            loading={detailLoading}
            expectedCount={rejected}
            onDownload={downloadErrors}
          />
        )}
      </Box>
    </Modal>
  );
}

function TabButton({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`${styles.tab} ${active ? styles.tabOn : ''}`}
    >
      {children}
    </button>
  );
}

function BatchSummaryHeader({ batch }: { batch: HistoricArchiveBatch }) {
  const d = new Date(batch.uploadedAt);
  const when = Number.isNaN(d.getTime()) ? batch.uploadedAt : d.toLocaleString();
  const idRange =
    batch.importedIdStart != null && batch.importedIdEnd != null
      ? `${batch.importedIdStart} - ${batch.importedIdEnd}`
      : '-';
  return (
    <SimpleGrid cols={{ base: 1, sm: 2 }} spacing={0} fz="xs" className={styles.s4}>
      <div>
        <Text component="span" className={styles.s3}>Uploaded at:</Text>{' '}
        <Text component="span" fw={500}>{when}</Text>
      </div>
      <div>
        <Text component="span" className={styles.s3}>Uploaded by:</Text>{' '}
        <Text component="span" fw={500}>
          {batch.uploadedByName?.trim() || `#${batch.uploadedByContact}`}
        </Text>
      </div>
      <div>
        <Text component="span" className={styles.s3}>Client code(s):</Text>{' '}
        <Text component="span" className={styles.s5}>{batch.clientCodes || '-'}</Text>
      </div>
      <div>
        <Text component="span" className={styles.s3}>ID range:</Text>{' '}
        <Text component="span" className={styles.s5}>{idRange}</Text>
      </div>
      {batch.notes && (
        <Box className={styles.s6}>
          <Text component="span" className={styles.s3}>Notes:</Text>{' '}
          <span>{batch.notes}</span>
        </Box>
      )}
    </SimpleGrid>
  );
}

function JobsTab({
  batch,
  jobs,
  total,
  offset,
  loading,
  onReload,
  onPage,
}: {
  batch: HistoricArchiveBatch;
  jobs: HistoricArchiveJob[];
  total: number;
  offset: number;
  loading: boolean;
  onReload: () => void;
  onPage: (offset: number) => void;
}) {
  if (batch.insertedCount === 0) {
    return (
      <Box bdrs="sm" bd="1px solid var(--dd-outline-variant)" p={24} ta="center" fz="sm" className={styles.s3}>
        This batch imported no rows.
      </Box>
    );
  }

  const from = total === 0 ? 0 : offset + 1;
  const to = Math.min(offset + jobs.length, total);
  const canPrev = offset > 0;
  const canNext = offset + jobs.length < total;

  return (
    <Box className={styles.s7}>
      <Group gap={0} justify="space-between" wrap="nowrap" fz="xs" className={styles.s3}>
        <span>
          Showing {from}-{to} of {total.toLocaleString()} imported rows.
        </span>
        <Group gap={8} align="stretch" wrap="nowrap">
          <Button size="sm" variant="neutral" onClick={onReload} disabled={loading}>
            {loading ? 'Loading...' : 'Reload'}
          </Button>
          <Button
            size="sm"
            variant="neutral"
            onClick={() => onPage(Math.max(0, offset - PAGE_SIZE))}
            disabled={loading || !canPrev}
          >
            Prev
          </Button>
          <Button
            size="sm"
            variant="neutral"
            onClick={() => onPage(offset + PAGE_SIZE)}
            disabled={loading || !canNext}
          >
            Next
          </Button>
        </Group>
      </Group>

      {loading && jobs.length === 0 ? (
        <Text component="p" py={24} ta="center" fz="sm" className={styles.s3}>Loading imported jobs...</Text>
      ) : jobs.length === 0 ? (
        <Text component="p" py={24} ta="center" fz="sm" className={styles.s3}>No imported jobs to show.</Text>
      ) : (
        <Box bdrs="sm" bd="1px solid var(--dd-outline-variant)" className={styles.s8}>
          <Table className={styles.s9}>
            <Table.Thead className={styles.s10}>
              <Table.Tr>
                <Table.Th className={styles.s11}>Archive id</Table.Th>
                <Table.Th className={styles.s11}>Job number</Table.Th>
                <Table.Th className={styles.s11}>Client</Table.Th>
                <Table.Th className={styles.s11}>Date</Table.Th>
                <Table.Th className={styles.s12}>Amount</Table.Th>
                <Table.Th className={styles.s12}>Courier pay</Table.Th>
                <Table.Th className={styles.s11}>POD name</Table.Th>
                <Table.Th className={styles.s11}>Delivery</Table.Th>
                <Table.Th className={styles.s11}>Suburb / city</Table.Th>
                <Table.Th className={styles.s11}>Post code</Table.Th>
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {jobs.map((j) => (
                <Table.Tr key={j.ucjbId} className={styles.s13}>
                  <Table.Td className={styles.s14}>{j.ucjbId}</Table.Td>
                  <Table.Td className={styles.s14}>{j.jobNumber ?? ''}</Table.Td>
                  <Table.Td className={styles.s14}>{j.clientCode ?? ''}</Table.Td>
                  <Table.Td className={styles.s15}>{formatDate(j.jobDate)}</Table.Td>
                  <Table.Td className={styles.s12}>{fmtMoney(j.amount)}</Table.Td>
                  <Table.Td className={styles.s12}>{fmtMoney(j.courierPayment)}</Table.Td>
                  <Table.Td className={styles.s16} title={j.podName ?? ''}>
                    {j.podName ?? ''}
                  </Table.Td>
                  <Table.Td className={styles.s17} title={j.deliveryCompany ?? ''}>
                    {j.deliveryCompany ?? ''}
                  </Table.Td>
                  <Table.Td className={styles.s16} title={j.deliveryCity ?? ''}>
                    {j.deliveryCity ?? ''}
                  </Table.Td>
                  <Table.Td className={styles.s18}>{j.deliveryPostCode ?? ''}</Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        </Box>
      )}
    </Box>
  );
}

function ErrorsTab({
  detail,
  loading,
  expectedCount,
  onDownload,
}: {
  detail: HistoricArchiveBatchDetail | null;
  loading: boolean;
  expectedCount: number;
  onDownload: () => void;
}) {
  if (expectedCount === 0) {
    return (
      <Box bdrs="sm" bd="1px solid var(--dd-outline-variant)" p={24} ta="center" fz="sm" className={styles.s3}>
        This batch had no rejected rows.
      </Box>
    );
  }

  if (loading) {
    return <Text component="p" py={24} ta="center" fz="sm" className={styles.s3}>Loading errors...</Text>;
  }

  const errors = detail?.errors ?? [];
  if (errors.length === 0) {
    // Batch was created before the Errors column existed (batch id 1
    // pre-2026-08-19), so the reasons weren't persisted.
    return (
      <Box bdrs="sm" bd="1px solid var(--dd-outline-variant)" p={24} ta="center" fz="sm" className={styles.s3}>
        <p>Row-level reasons were not persisted for this batch.</p>
        <Text component="p" mt={4} fz="xs">
          The reason column was added on 2026-08-19; batches uploaded before that
          only carry their rejected-count.
        </Text>
      </Box>
    );
  }

  return (
    <Box className={styles.s7}>
      <Group gap={0} justify="space-between" wrap="nowrap" fz="xs">
        <Text component="span" c="orange" fw={500}>{errors.length} rows rejected</Text>
        <Button size="sm" variant="secondary" onClick={onDownload}>
          Download error CSV
        </Button>
      </Group>
      <Box bdrs="sm" bd="1px solid var(--dd-outline-variant)" className={styles.s8}>
        <Table className={styles.s9}>
          <Table.Thead className={styles.s10}>
            <Table.Tr>
              <Table.Th className={styles.s11}>Row</Table.Th>
              <Table.Th className={styles.s11}>Job number</Table.Th>
              <Table.Th className={styles.s11}>Reason</Table.Th>
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {errors.map((e) => (
              <Table.Tr key={`${e.rowIndex}-${e.jobNumber ?? ''}`} className={styles.s19}>
                <Table.Td className={styles.s18}>{e.rowIndex}</Table.Td>
                <Table.Td className={styles.s14}>{e.jobNumber ?? ''}</Table.Td>
                <Table.Td className={styles.s18}>{e.message}</Table.Td>
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
      </Box>
    </Box>
  );
}

function formatDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString();
}

function fmtMoney(n: number | null): string {
  if (n == null) return '';
  return n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
