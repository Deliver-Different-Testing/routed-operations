// Historic Archive Upload. Internal-only feature so ops can load legacy
// OTG (or any tenant) job-history spreadsheets straight into
// tucJobArchive without a developer running raw SSMS scripts. Uploaded
// rows are stamped with the billing-sentinel recipe server-side and can
// never be picked up by billing / BCTI / settlement processes.
//
// Page stages (single-page, no modal chain):
//   'list'   - landing view; shows past HistoricArchiveImportBatch rows
//              with a summary card + a table. New Upload button here.
//   'upload' - drag/drop a .csv / .xls / .xlsx
//   'map'    - operator maps each header to a canonical archive field;
//              required fields are highlighted
//   'result' - shows success banner + batch id + downloadable error CSV
//              if any rows were rejected. Back to history button returns
//              to the list view and refreshes.
//
// Not shipped in this first slice (see plan file "deferred" list):
//   auto-suggest heuristics, template save/reuse, courier-code lookup,
//   HERE geocoding fallback. Operator maps every column manually.

import { LoadingState } from '../components/common/LoadingState';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { NativeSelect, Textarea, Box, Text, Group, SimpleGrid, Table } from '@mantine/core';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { Button } from '../components/common/Button';
import { Panel } from '../components/common/Panel';
import FileUploadZone from '../components/import/FileUploadZone';
import { BatchDetailModal } from '../components/historic-archive/BatchDetailModal';
import { downloadCsv } from '../lib/csvExport';
import {
  autoMapHeaders,
  labelForCanonicalField,
  FIELD_GROUPS,
  GROUP_ORDER,
} from '../lib/historicArchiveAutoMap';
import {
  historicArchiveService,
  type HistoricArchiveUploadResponse,
  type HistoricArchiveCommitResponse,
  type HistoricArchiveBatch,
} from '../services/historicArchiveService';
import styles from './HistoricArchive.module.css';

type Step = 'list' | 'upload' | 'map' | 'result';

export default function HistoricArchive() {
  const auth = useAuth();
  const toast = useToast();

  const [step, setStep] = useState<Step>('list');
  const [uploading, setUploading] = useState(false);
  const [committing, setCommitting] = useState(false);

  const [parsed, setParsed] = useState<HistoricArchiveUploadResponse | null>(null);
  const [file, setFile] = useState<File | null>(null);

  // header -> canonical field. Unmapped headers stay unset.
  const [mapping, setMapping] = useState<Record<string, string>>({});
  const [notes, setNotes] = useState('');

  const [commitResult, setCommitResult] = useState<HistoricArchiveCommitResponse | null>(null);

  const [batches, setBatches] = useState<HistoricArchiveBatch[]>([]);
  const [loadingBatches, setLoadingBatches] = useState(false);

  // Drill-down modal: null = closed, populated batch = open.
  const [selectedBatch, setSelectedBatch] = useState<HistoricArchiveBatch | null>(null);

  const loadBatches = useCallback(async () => {
    setLoadingBatches(true);
    try {
      const rows = await historicArchiveService.getBatches(100, 0);
      setBatches(rows);
    } catch (e) {
      toast.show((e as Error).message ?? 'Failed to load import history.', 'error');
    } finally {
      setLoadingBatches(false);
    }
  }, [toast]);

  // Fetch on mount for internal users.
  useEffect(() => {
    if (auth.isInternal) void loadBatches();
  }, [auth.isInternal, loadBatches]);

  if (!auth.isInternal) {
    return (
      <Box p={24}>
        <Panel title="Historic Archive Upload">
          <Text component="p" fz="sm" className={styles.s1}>
            This tool is only available for internal staff.
          </Text>
        </Panel>
      </Box>
    );
  }

  const canonicalMapped = new Set(Object.values(mapping).filter(Boolean));
  const missingRequired = useMemo(
    () => (parsed?.requiredFields ?? []).filter((r) => !canonicalMapped.has(r)),
    [parsed?.requiredFields, canonicalMapped],
  );

  const resetWizard = () => {
    setParsed(null);
    setFile(null);
    setMapping({});
    setNotes('');
    setCommitResult(null);
  };

  const backToList = () => {
    resetWizard();
    setStep('list');
    void loadBatches();
  };

  const startNewUpload = () => {
    resetWizard();
    setStep('upload');
  };

  const onFileSelected = async (chosen: File) => {
    setUploading(true);
    setFile(chosen);
    try {
      const response = await historicArchiveService.uploadFile(chosen);
      setParsed(response);
      // Auto-select via the normalized + alias-table heuristic. Operator
      // can override any suggestion on the Map step. See
      // lib/historicArchiveAutoMap.ts for the alias table.
      setMapping(autoMapHeaders(response.headers, response.canonicalFields));
      setStep('map');
      toast.show(`Parsed ${response.rows.length} rows from ${response.fileName}.`, 'success');
    } catch (e) {
      toast.show((e as Error).message ?? 'Upload failed', 'error');
    } finally {
      setUploading(false);
    }
  };

  const onCommit = async () => {
    if (!parsed) return;
    if (missingRequired.length > 0) {
      toast.show(
        `Missing required mapping: ${missingRequired.map(labelForCanonicalField).join(', ')}`,
        'warning',
      );
      return;
    }
    setCommitting(true);
    try {
      const response = await historicArchiveService.commit({
        fileName: parsed.fileName,
        mapping,
        rows: parsed.rows,
        notes: notes.trim() || null,
      });
      setCommitResult(response);
      setStep('result');
      if (response.rejectedCount > 0) {
        toast.show(
          `Imported ${response.insertedCount} rows, ${response.rejectedCount} rejected.`,
          'warning',
        );
      } else {
        toast.show(`Imported ${response.insertedCount} rows.`, 'success');
      }
      // Refresh the history list in the background so it's ready when
      // the operator clicks "Back to history".
      void loadBatches();
    } catch (e) {
      toast.show((e as Error).message ?? 'Commit failed', 'error');
    } finally {
      setCommitting(false);
    }
  };

  const downloadErrors = () => {
    if (!commitResult || commitResult.errors.length === 0) return;
    const rows: (string | number)[][] = [
      ['RowIndex', 'JobNumber', 'Message'],
      ...commitResult.errors.map((e) => [e.rowIndex, e.jobNumber ?? '', e.message]),
    ];
    downloadCsv(rows, `historic-archive-batch-${commitResult.batchId}-errors.csv`);
  };

  return (
    // Container class matches the RecurringRoutes page-content standard
    // (h-full overflow-y-auto p-4 space-y-3): fills the layout region,
    // scrolls independently, uses the compact section rhythm every other
    // module in Routed Operations uses.
    <Box h="100%" p="md" className={styles.s2}>
      {/* Page title lives in the top-of-app Header (see components/Layout/
          Header.tsx PAGE_NAMES). This strip carries only the tagline +
          the step-contextual action button. */}
      <Group gap={0} justify="space-between" wrap="nowrap">
        <Text component="p" fz="xs" className={styles.s1}>
          Loads legacy job history into <code>tucJobArchive</code>. Rows land as
          completed historical jobs and are never selected by any billing / BCTI /
          settlement process.
        </Text>
        <Group gap={8} wrap="nowrap">
          {step === 'list' && (
            <Button
              variant="primary"
              onClick={startNewUpload}
              disabled={loadingBatches || uploading || committing}
            >
              New upload
            </Button>
          )}
          {(step === 'upload' || step === 'map') && (
            <Button
              variant="neutral"
              onClick={backToList}
              disabled={uploading || committing}
            >
              Back to history
            </Button>
          )}
        </Group>
      </Group>

      {step === 'list' && (
        <BatchHistory
          batches={batches}
          loading={loadingBatches}
          onRefresh={loadBatches}
          onNewUpload={startNewUpload}
          onSelect={setSelectedBatch}
        />
      )}
      <BatchDetailModal
        batch={selectedBatch}
        open={selectedBatch != null}
        onClose={() => setSelectedBatch(null)}
      />

      {step === 'upload' && (
        <Panel title="Step 1. Upload a spreadsheet">
          <Box p="sm">
            <FileUploadZone
              onFileSelected={onFileSelected}
              isLoading={uploading}
              fileName={file?.name ?? null}
              fileSize={file?.size ?? null}
            />
            <Text component="p" mt="sm" fz="xs" className={styles.s1}>
              Accepted: <code>.csv</code>, <code>.xls</code>, <code>.xlsx</code>. The file is
              parsed server-side; no rows are written until you confirm on step 3.
            </Text>
          </Box>
        </Panel>
      )}

      {step === 'map' && parsed && (
        <MapAndPreview
          parsed={parsed}
          mapping={mapping}
          setMapping={setMapping}
          notes={notes}
          setNotes={setNotes}
          missingRequired={missingRequired}
          onCommit={onCommit}
          committing={committing}
        />
      )}

      {step === 'result' && commitResult && (
        <Panel title="Import result">
          <Box p="sm" fz="sm" className={styles.s3}>
            <SimpleGrid cols={{ base: 2, sm: 4 }} spacing={8}>
              <Stat label="Batch id" value={commitResult.batchId} />
              <Stat label="Inserted" value={commitResult.insertedCount} />
              <Stat label="Rejected" value={commitResult.rejectedCount} />
              <Stat
                label="ID range"
                value={
                  commitResult.importedIdStart != null
                    ? `${commitResult.importedIdStart} - ${commitResult.importedIdEnd}`
                    : '-'
                }
              />
            </SimpleGrid>
            {commitResult.errors.length > 0 && (
              <div>
                <Group gap={0} justify="space-between" wrap="nowrap" mb={8}>
                  <Text component="span" c="orange" fw={500}>
                    {commitResult.errors.length} rows rejected
                  </Text>
                  <Button size="sm" variant="secondary" onClick={downloadErrors}>
                    Download error CSV
                  </Button>
                </Group>
                <Box mah={256} bdrs="sm" bd="1px solid var(--dd-outline-variant)" className={styles.s4}>
                  <Table className={styles.s5}>
                    <Table.Thead className={styles.s6}>
                      <Table.Tr>
                        <Table.Th className={styles.s7}>Row</Table.Th>
                        <Table.Th className={styles.s7}>Job number</Table.Th>
                        <Table.Th className={styles.s7}>Reason</Table.Th>
                      </Table.Tr>
                    </Table.Thead>
                    <Table.Tbody>
                      {commitResult.errors.map((e) => (
                        <Table.Tr key={`${e.rowIndex}-${e.jobNumber ?? ''}`} className={styles.s8}>
                          <Table.Td className={styles.s9}>{e.rowIndex}</Table.Td>
                          <Table.Td className={styles.s9}>{e.jobNumber ?? ''}</Table.Td>
                          <Table.Td className={styles.s9}>{e.message}</Table.Td>
                        </Table.Tr>
                      ))}
                    </Table.Tbody>
                  </Table>
                </Box>
              </div>
            )}
            <Group gap={8} justify="flex-end" wrap="nowrap" pt={8}>
              <Button variant="secondary" onClick={startNewUpload}>
                Upload another file
              </Button>
              <Button variant="primary" onClick={backToList}>
                Back to history
              </Button>
            </Group>
          </Box>
        </Panel>
      )}
    </Box>
  );
}

function Stat({ label, value }: { label: string; value: string | number }) {
  return (
    <Box bdrs="sm" bd="1px solid var(--dd-outline-variant)" px="sm" py={8} className={styles.s10}>
      <Box tt="uppercase" className={styles.s11}>{label}</Box>
      <Box fz="md" fw={600} className={styles.s1}>{value}</Box>
    </Box>
  );
}

// -------- Landing view: batch history --------

interface BatchHistoryProps {
  batches: HistoricArchiveBatch[];
  loading: boolean;
  onRefresh: () => void;
  onNewUpload: () => void;
  onSelect: (batch: HistoricArchiveBatch) => void;
}

function BatchHistory({ batches, loading, onRefresh, onNewUpload, onSelect }: BatchHistoryProps) {
  const summary = useMemo(() => {
    const totalBatches = batches.length;
    const totalInserted = batches.reduce((s, b) => s + b.insertedCount, 0);
    const totalRejected = batches.reduce((s, b) => s + b.rejectedCount, 0);
    const successfulBatches = batches.filter((b) => b.insertedCount > 0).length;
    const latest = batches[0]?.uploadedAt ?? null;
    return { totalBatches, totalInserted, totalRejected, successfulBatches, latest };
  }, [batches]);

  return (
    <Box className={styles.s3}>
      <Panel title="Summary">
        <Box p="sm">
          <SimpleGrid cols={{ base: 2, sm: 4 }} spacing={8}>
            <Stat label="Total imports" value={summary.totalBatches} />
            <Stat label="Successful" value={summary.successfulBatches} />
            <Stat label="Rows inserted" value={summary.totalInserted.toLocaleString()} />
            <Stat label="Rows rejected" value={summary.totalRejected.toLocaleString()} />
          </SimpleGrid>
          {summary.latest && (
            <Text component="p" mt="sm" fz="xs" className={styles.s1}>
              Latest import: <Text component="span" fw={500}>{formatDateTime(summary.latest)}</Text>
            </Text>
          )}
        </Box>
      </Panel>

      <Panel title="Import history">
        <Box p="sm">
        <Group gap={0} justify="space-between" wrap="nowrap" mb={8}>
          <Text component="p" fz="xs" className={styles.s1}>
            Every historic archive upload the tenant has run. Most recent first.
          </Text>
          <Button size="sm" variant="neutral" onClick={onRefresh} disabled={loading}>
            {loading ? 'Refreshing...' : 'Refresh'}
          </Button>
        </Group>

        {loading && batches.length === 0 ? (
          <LoadingState>Loading import history...</LoadingState>
        ) : batches.length === 0 ? (
          <Box bdrs="sm" bd="1px solid var(--dd-outline-variant)" p={24} ta="center" fz="sm" className={styles.s1}>
            <p>No historic archive imports for this tenant yet.</p>
            <Box mt="sm">
              <Button variant="primary" onClick={onNewUpload}>
                Upload your first file
              </Button>
            </Box>
          </Box>
        ) : (
          <Box bdrs="sm" bd="1px solid var(--dd-outline-variant)" className={styles.s12}>
            <Table className={styles.s5}>
              <Table.Thead className={styles.s6}>
                <Table.Tr>
                  <Table.Th className={styles.s7}>Batch</Table.Th>
                  <Table.Th className={styles.s7}>Uploaded at</Table.Th>
                  <Table.Th className={styles.s7}>Uploaded by</Table.Th>
                  <Table.Th className={styles.s7}>Client code(s)</Table.Th>
                  <Table.Th className={styles.s7}>File</Table.Th>
                  <Table.Th className={styles.s13}>Rows</Table.Th>
                  <Table.Th className={styles.s13}>Inserted</Table.Th>
                  <Table.Th className={styles.s13}>Rejected</Table.Th>
                  <Table.Th className={styles.s7}>ID range</Table.Th>
                  <Table.Th className={styles.s7}>Status</Table.Th>
                  <Table.Th className={styles.s7}>Notes</Table.Th>
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {batches.map((b) => {
                  const status = batchStatus(b);
                  return (
                    <Table.Tr
                      key={b.id}
                      className={styles.s14}
                      onClick={() => onSelect(b)}
                      title="Click to see imported jobs / rejection reasons"
                    >
                      <Table.Td className={styles.s15}>#{b.id}</Table.Td>
                      <Table.Td className={styles.s16}>{formatDateTime(b.uploadedAt)}</Table.Td>
                      <Table.Td className={styles.s9} title={`Contact id ${b.uploadedByContact}`}>
                        {b.uploadedByName?.trim() || (
                          <Text component="span" className={styles.s1}>#{b.uploadedByContact}</Text>
                        )}
                      </Table.Td>
                      <Table.Td className={styles.s15} title={b.clientCodes ?? ''}>
                        {b.clientCodes || <Text component="span" className={styles.s1}>-</Text>}
                      </Table.Td>
                      <Table.Td className={styles.s17} title={b.fileName}>
                        {b.fileName}
                      </Table.Td>
                      <Table.Td className={styles.s13}>{b.rowCount.toLocaleString()}</Table.Td>
                      <Table.Td className={styles.s13}>{b.insertedCount.toLocaleString()}</Table.Td>
                      <Table.Td className={styles.s13}>
                        {b.rejectedCount > 0 ? (
                          <Text component="span" c="orange" fw={500}>{b.rejectedCount.toLocaleString()}</Text>
                        ) : (
                          '0'
                        )}
                      </Table.Td>
                      <Table.Td className={styles.s18}>
                        {b.importedIdStart != null
                          ? `${b.importedIdStart} - ${b.importedIdEnd}`
                          : '-'}
                      </Table.Td>
                      <Table.Td className={styles.s9}>
                        <span className={statusClass(status)}>{status}</span>
                      </Table.Td>
                      <Table.Td className={styles.s19} title={b.notes ?? ''}>
                        {b.notes ?? ''}
                      </Table.Td>
                    </Table.Tr>
                  );
                })}
              </Table.Tbody>
            </Table>
          </Box>
        )}
        </Box>
      </Panel>
    </Box>
  );
}

type BatchStatus = 'success' | 'partial' | 'failed';

function batchStatus(b: HistoricArchiveBatch): BatchStatus {
  if (b.insertedCount === 0 && b.rejectedCount > 0) return 'failed';
  if (b.rejectedCount > 0) return 'partial';
  return 'success';
}

function statusClass(s: BatchStatus): string {
  if (s === 'success') return `${styles.status} ${styles.statusSuccess}`;
  if (s === 'partial') return `${styles.status} ${styles.statusWarning}`;
  return `${styles.status} ${styles.statusError}`;
}

function formatDateTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

interface MapAndPreviewProps {
  parsed: HistoricArchiveUploadResponse;
  mapping: Record<string, string>;
  setMapping: (m: Record<string, string>) => void;
  notes: string;
  setNotes: (n: string) => void;
  missingRequired: string[];
  onCommit: () => void;
  committing: boolean;
}

function MapAndPreview({
  parsed,
  mapping,
  setMapping,
  notes,
  setNotes,
  missingRequired,
  onCommit,
  committing,
}: MapAndPreviewProps) {
  const preview = parsed.rows.slice(0, 10);
  const requiredSet = new Set(parsed.requiredFields);

  // Bucket the canonical field list by FIELD_GROUPS so the dropdown
  // renders as <optgroup>s. Any canonical field the group map does not
  // classify falls into "Other" so a newly-added server field always
  // shows up somewhere. GROUP_ORDER controls the visible section order;
  // fields inside each group keep the server-supplied order.
  const groupedFields = useMemo(() => {
    const buckets = new Map<string, string[]>();
    for (const f of parsed.canonicalFields) {
      const group = FIELD_GROUPS[f] ?? 'Other';
      const arr = buckets.get(group) ?? [];
      arr.push(f);
      buckets.set(group, arr);
    }
    const ordered: { group: string; fields: string[] }[] = [];
    for (const g of GROUP_ORDER) {
      const fields = buckets.get(g);
      if (fields && fields.length > 0) ordered.push({ group: g, fields });
    }
    // Any group not covered by GROUP_ORDER (defensive - GROUP_ORDER
    // already includes "Other") lands at the end.
    for (const [g, fields] of buckets) {
      if (!GROUP_ORDER.includes(g)) ordered.push({ group: g, fields });
    }
    return ordered;
  }, [parsed.canonicalFields]);

  return (
    <Box className={styles.s3}>
      <Panel title="Step 2. Map columns">
        <Box p="sm">
        <Text component="p" mb="sm" fz="xs" className={styles.s1}>
          Match each spreadsheet column to a canonical archive field. Fields marked
          <Text component="span" c="orange" fw={500}> required </Text>
          must be mapped before you can import.
        </Text>
        <SimpleGrid cols={{ base: 1, sm: 2 }} spacing={8}>
          {parsed.headers.map((header) => {
            const current = mapping[header] ?? '';
            const isRequired = requiredSet.has(current);
            return (
              <label key={header} className={styles.s20}>
                <Text component="span" w={192} truncate fz="xs" className={styles.s21} title={header}>
                  {header}
                </Text>
                <Text component="span" className={styles.s1}>-&gt;</Text>
                <NativeSelect
                  value={current}
                  onChange={(e) => setMapping({ ...mapping, [header]: e.currentTarget.value })}
                  size="xs"
                  style={{ flex: 1 }}
                  error={isRequired ? true : undefined}
                >
                  <option value="">(skip)</option>
                  {groupedFields.map(({ group, fields }) => (
                    <optgroup key={group} label={group}>
                      {fields.map((f) => (
                        <option key={f} value={f}>
                          {labelForCanonicalField(f)}
                          {requiredSet.has(f) ? ' *' : ''}
                        </option>
                      ))}
                    </optgroup>
                  ))}
                </NativeSelect>
              </label>
            );
          })}
        </SimpleGrid>
        {missingRequired.length > 0 && (
          <Box mt="sm" bdrs="sm" bd="1px solid var(--mantine-color-orange-filled)" bg="var(--mantine-color-orange-light)" p={8} fz="xs" c="orange">
            Missing required mapping: {missingRequired.map(labelForCanonicalField).join(', ')}
          </Box>
        )}
        </Box>
      </Panel>

      <Panel title="Preview (first 10 rows)">
        <Box p="sm">
        <Box mah={288} bdrs="sm" bd="1px solid var(--dd-outline-variant)" className={styles.s4}>
          <Table className={styles.s5}>
            <Table.Thead className={styles.s6}>
              <Table.Tr>
                {parsed.headers.map((h) => {
                  const target = mapping[h];
                  return (
                    <Table.Th key={h} className={styles.s22}>
                      <Box className={styles.s23}>{h}</Box>
                      {target && (
                        <Box fw={400} className={styles.s24}>
                          -&gt; {labelForCanonicalField(target)}
                        </Box>
                      )}
                    </Table.Th>
                  );
                })}
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {preview.map((row, i) => (
                <Table.Tr key={i} className={styles.s8}>
                  {parsed.headers.map((h) => (
                    <Table.Td key={h} className={styles.s9}>{row[h] ?? ''}</Table.Td>
                  ))}
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        </Box>
        <Text component="p" mt={8} className={styles.s25}>
          Showing {preview.length} of {parsed.rows.length} rows.
        </Text>
        </Box>
      </Panel>

      <Panel title="Step 3. Confirm and commit">
        <Box p="sm">
        <label className={styles.s26}>
          <Text component="span" className={styles.s1}>Batch notes (optional)</Text>
          <Textarea
            value={notes}
            onChange={(e) => setNotes(e.currentTarget.value)}
            rows={2}
            size="xs"
            placeholder='e.g. "OTG legacy 2024 export, Q4 batch"'
          />
        </label>
        <Group gap={8} justify="flex-end" wrap="nowrap">
          <Button
            variant="primary"
            onClick={onCommit}
            disabled={committing || missingRequired.length > 0}
          >
            {committing ? 'Committing...' : `Import ${parsed.rows.length} rows`}
          </Button>
        </Group>
        </Box>
      </Panel>
    </Box>
  );
}
