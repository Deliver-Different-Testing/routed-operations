import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useToast } from '../context/ToastContext';
import { useConfirm } from '../context/ConfirmContext';
import { useAuth } from '../context/AuthContext';
import {
  Box, FileInput, Group, NativeSelect, Progress, SimpleGrid, Stack, Table, Text, TextInput, Textarea,
} from '@mantine/core';
import { AlertCircle, CheckCircle2, Clock } from 'lucide-react';
import { Button } from '../components/common/Button';
import { Panel } from '../components/common/Panel';
import { Card } from '../components/common/Card';
import { NoData } from '../components/common/no-data';
import { Icon } from '../components/common/icon/Icon';
import { Inbox } from 'lucide-react';
import { ClientTypeahead } from '../components/bulk-import/shared/ClientTypeahead';
import { clientsService, type ClientDto, type SpeedDto } from '../services/clientsService';
import { vehicleSizeService } from '../services/vehicleSizeService';
import {
  quoteService,
  type QuoteSetSummary,
  type QuoteSetResults,
  type QuoteSimulateResult,
} from '../services/quoteService';
import type { VehicleSize } from '../types';
import { analyseQuoteCsvHeader, parseQuoteCsv } from '../lib/quoteCsv';
import { downloadCsv } from '../lib/csvExport';
import { formatCurrency } from '../lib/formatters';
import { defaultRateAt, progressText, resultsToCsvRows, sortFailuresFirst } from '../lib/quoteResults';
import classes from './Quoting.module.css';

const POLL_MS = 2000;

/**
 * Quoting page. Upload a CSV of jobs, pick a customer, service, vehicle size
 * and the time to rate at, and every job is priced through the same DFRNT API
 * /rates call the booking page uses. Pricing runs on the server; this page
 * polls for progress and shows the results with failures first.
 * Jobs live in shadow tables (tblQuoteJob) and never reach dispatch.
 */
export default function Quoting() {
  const toast = useToast();
  const confirm = useConfirm();
  const user = useAuth();
  const money = (n: number) => formatCurrency(n, user.isUsTenant);
  const [sets, setSets] = useState<QuoteSetSummary[]>([]);
  const [selectedSet, setSelectedSet] = useState<string | null>(null);
  const [csvText, setCsvText] = useState('');
  const [csvSetCode, setCsvSetCode] = useState('');
  const [uploading, setUploading] = useState(false);

  const [client, setClient] = useState<ClientDto | null>(null);
  const [speeds, setSpeeds] = useState<SpeedDto[]>([]);
  const [speedId, setSpeedId] = useState('');
  const [vehicleSizes, setVehicleSizes] = useState<VehicleSize[]>([]);
  const [vehicleSizeId, setVehicleSizeId] = useState('');
  const [rateAt, setRateAt] = useState(() => defaultRateAt(new Date()));
  const [starting, setStarting] = useState(false);

  const [results, setResults] = useState<QuoteSetResults | null>(null);
  const [polling, setPolling] = useState(false);
  const pollTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // The set the page is showing now; a response for any other set is stale and dropped.
  const activeSet = useRef<string | null>(null);

  const [maxStops, setMaxStops] = useState(25);
  const [estimate, setEstimate] = useState<QuoteSimulateResult | null>(null);

  const loadSets = useCallback(async () => {
    try {
      const res = await quoteService.getSets();
      setSets(res.response ?? []);
      setSelectedSet((cur) => cur ?? res.response?.[0]?.quoteSetCode ?? null);
    } catch (e) {
      toast.show((e as Error).message, 'error');
    }
  }, [toast]);
  useEffect(() => { void loadSets(); }, [loadSets]);

  useEffect(() => {
    vehicleSizeService.getAll()
      .then((r) => setVehicleSizes(r.response ?? []))
      .catch(() => setVehicleSizes([]));
  }, []);

  // The services on offer depend on the customer.
  useEffect(() => {
    setSpeeds([]);
    setSpeedId('');
    if (!client) return;
    let cancelled = false;
    clientsService.getSettings(client.id)
      .then((r) => { if (!cancelled) setSpeeds(r.response.settings.speeds ?? []); })
      .catch((e) => toast.show((e as Error).message, 'error'));
    return () => { cancelled = true; };
  }, [client, toast]);

  const stopPolling = useCallback(() => {
    if (pollTimer.current) clearTimeout(pollTimer.current);
    pollTimer.current = null;
    setPolling(false);
  }, []);

  // Fetch results; keep polling while a run is in flight (also resumes after a reload).
  // Rows that were never priced are not a run, so they never keep the poll going.
  const refreshResults = useCallback(async (code: string) => {
    if (pollTimer.current) clearTimeout(pollTimer.current);
    pollTimer.current = null;
    try {
      const res = await quoteService.getJobs(code);
      if (activeSet.current !== code) return;
      setResults(res.response);
      if (res.response.summary.running > 0) {
        setPolling(true);
        pollTimer.current = setTimeout(() => void refreshResults(code), POLL_MS);
      } else {
        stopPolling();
      }
    } catch (e) {
      if (activeSet.current !== code) return;
      stopPolling();
      toast.show((e as Error).message, 'error');
    }
  }, [stopPolling, toast]);

  useEffect(() => {
    stopPolling();
    activeSet.current = selectedSet;
    setResults(null);
    setEstimate(null);
    if (selectedSet) void refreshResults(selectedSet);
    return () => { activeSet.current = null; stopPolling(); };
  }, [selectedSet, refreshResults, stopPolling]);

  const parsedRows = useMemo(() => parseQuoteCsv(csvText), [csvText]);
  const headerCheck = useMemo(() => analyseQuoteCsvHeader(csvText, user.isUsTenant), [csvText, user.isUsTenant]);
  const speedName = speeds.find((s) => String(s.id) === speedId)?.name ?? '';
  const selectedCount = sets.find((s) => s.quoteSetCode === selectedSet)?.jobCount ?? 0;
  const canPrice = !!selectedSet && !!client && !!speedId && !!rateAt && !starting && !polling;

  const doUpload = async () => {
    if (!csvSetCode.trim()) { toast.show('Enter a quote set code.', 'error'); return; }
    if (parsedRows.length === 0) { toast.show('No jobs found. Check the file has a header row and at least one job.', 'error'); return; }
    if (headerCheck.missingRequired.length > 0) {
      toast.show(`The file is missing ${headerCheck.missingRequired.join(', ')}. Add those columns and upload again.`, 'error');
      return;
    }
    setUploading(true);
    try {
      const res = await quoteService.upload({ quoteSetCode: csvSetCode.trim(), rows: parsedRows });
      toast.show(`Uploaded ${res.response.rowsUploaded} job${res.response.rowsUploaded === 1 ? '' : 's'} to "${res.response.quoteSetCode}"`, 'success');
      setSelectedSet(res.response.quoteSetCode);
      setCsvText('');
      await loadSets();
    } catch (e) {
      toast.show((e as Error).message, 'error');
    } finally {
      setUploading(false);
    }
  };

  const doPrice = async (retryFailedOnly: boolean) => {
    if (!selectedSet || !client || !speedId) return;
    setStarting(true);
    try {
      const res = await quoteService.price({
        quoteSetCode: selectedSet,
        clientId: client.id,
        speedId: Number(speedId),
        vehicleSizeId: vehicleSizeId ? Number(vehicleSizeId) : null,
        rateAt: `${rateAt}:00`,
        retryFailedOnly,
      });
      if (res.response.total === 0) toast.show('No jobs need pricing.', 'info');
      await refreshResults(selectedSet);
    } catch (e) {
      toast.show((e as Error).message, 'error');
    } finally {
      setStarting(false);
    }
  };

  const doEstimate = async () => {
    if (!selectedSet) return;
    try {
      const res = await quoteService.simulate({ quoteSetCode: selectedSet, maxStopsPerRun: maxStops, targetUtilisationPct: 80 });
      setEstimate(res.response);
    } catch (e) {
      toast.show((e as Error).message, 'error');
    }
  };

  const doDelete = async (code: string) => {
    const proceed = await confirm({
      title: 'Delete quote set',
      message: `Delete "${code}" and its ${sets.find((s) => s.quoteSetCode === code)?.jobCount ?? '?'} jobs? This can't be undone.`,
      confirmLabel: 'Delete',
      danger: true,
    });
    if (!proceed) return;
    try {
      await quoteService.deleteSet(code);
      toast.show(`Quote set "${code}" deleted`, 'success');
      if (selectedSet === code) setSelectedSet(null);
      await loadSets();
    } catch (e) {
      toast.show((e as Error).message, 'error');
    }
  };

  const onFileChange = async (file: File | null) => {
    if (!file) return;
    try {
      setCsvText(await file.text());
      if (!csvSetCode.trim()) setCsvSetCode(file.name.replace(/\.[^.]+$/, ''));
    } catch (err) {
      toast.show((err as Error).message, 'error');
    }
  };

  const summary = results?.summary;
  const sortedJobs = useMemo(() => sortFailuresFirst(results?.jobs ?? []), [results]);

  return (
    <Stack gap={0} h="100%">
      <Group gap={8} wrap="nowrap" px="sm" py={6} fz="xs" style={{ background: 'var(--dd-surface-container)' }}>
        <span style={{ color: 'var(--mantine-color-dimmed)' }}>{sets.length} set{sets.length === 1 ? '' : 's'}</span>
        <Box flex={1} />
        <Button variant="neutral" size="sm" onClick={loadSets}>Refresh</Button>
      </Group>

      <SimpleGrid cols={{ base: 1, md: 2 }} spacing="sm" p="sm">
        <Panel title="1. Upload jobs">
          <Stack gap="xs" p="sm">
            <TextInput
              label="Quote set code" size="xs" value={csvSetCode} placeholder="e.g. Crisis-Sydney-Dec"
              onChange={(e) => setCsvSetCode(e.target.value)}
            />
            <FileInput
              label="CSV file" size="xs" accept=".csv,text/csv" placeholder="Choose a CSV" clearable
              onChange={(f) => void onFileChange(f)}
            />
            <Textarea
              label="Or paste CSV" size="xs" minRows={4} autosize maxRows={8} value={csvText}
              onChange={(e) => setCsvText(e.target.value)}
              description="Columns: Customer, FromAddress, ToAddress, FromPostCode, ToPostCode, FromSuburb, ToSuburb, FromState, ToState, ToCompany, ToContact, Items, Reference, WeightKg. Spaces, underscores and case are ignored (To Address works), and To City / To Zip are accepted for suburb and postcode."
            />
            {headerCheck.unrecognised.length > 0 && (
              <Text size="xs" c="dimmed" data-testid="quote-csv-unrecognised">
                Not recognised: {headerCheck.unrecognised.join(', ')}
              </Text>
            )}
            {headerCheck.missingRequired.length > 0 && (
              <Text size="xs" className={classes.warnText} data-testid="quote-csv-missing">
                Missing required: {headerCheck.missingRequired.join(', ')}. Prices can't be worked out without them.
              </Text>
            )}
            <Group justify="space-between">
              <Text size="xs" c="dimmed">{parsedRows.length} row{parsedRows.length === 1 ? '' : 's'} parsed</Text>
              <Button size="sm" onClick={doUpload} disabled={uploading || parsedRows.length === 0 || headerCheck.missingRequired.length > 0}>
                {uploading ? 'Uploading...' : 'Upload'}
              </Button>
            </Group>
          </Stack>
        </Panel>

        <Panel title="2. Price with the customer's rates">
          <Stack gap="xs" p="sm">
            <Box>
              <Text size="xs" mb={4}>Customer</Text>
              <ClientTypeahead value={client} onChange={setClient} />
            </Box>
            <NativeSelect
              label="Service" size="xs" value={speedId} disabled={!client}
              onChange={(e) => setSpeedId(e.target.value)}
              data={[{ value: '', label: client ? 'Choose a service' : 'Pick a customer first' },
                ...speeds.map((s) => ({ value: String(s.id), label: s.name }))]}
            />
            <NativeSelect
              label="Vehicle size" size="xs" value={vehicleSizeId}
              onChange={(e) => setVehicleSizeId(e.target.value)}
              data={[{ value: '', label: 'Any' },
                ...vehicleSizes.map((v) => ({ value: String(v.vehicleSizeId), label: v.vehicleName }))]}
            />
            <TextInput
              label="Date and time to rate at" size="xs" type="datetime-local" value={rateAt}
              onChange={(e) => setRateAt(e.target.value)}
              description="After-hours and holiday charges use this time."
            />
            <Group justify="flex-end">
              <Button size="sm" onClick={() => void doPrice(false)} disabled={!canPrice}>
                {starting ? 'Starting...' : `Price ${selectedCount || ''} job${selectedCount === 1 ? '' : 's'}`.replace('  ', ' ')}
              </Button>
            </Group>
          </Stack>
        </Panel>
      </SimpleGrid>

      <Box px="sm">
        <Panel title={selectedSet ? `Results: ${selectedSet}` : 'Results'}>
          <Stack gap="sm" p="sm">
            {/* One polite status line; mounted always so screen readers announce updates. */}
            <Text size="xs" role="status" aria-live="polite" c="dimmed" mih={18}>
              {summary && summary.total > 0 && (summary.pending > 0 || summary.priced + summary.failed > 0)
                ? progressText(summary) : ''}
            </Text>
            {summary && summary.pending > 0 && (
              <Progress
                value={((summary.total - summary.pending) / Math.max(1, summary.total)) * 100}
                aria-label="Pricing progress" animated
              />
            )}

            {summary && summary.priced + summary.failed + summary.pending > 0 && (
              <SimpleGrid cols={{ base: 2, sm: 5 }} spacing="xs">
                <Stat label="Jobs priced" value={String(summary.priced)} />
                <Stat label="Jobs with no price" value={String(summary.failed)} warn={summary.failed > 0} />
                <Stat label="Pending" value={String(summary.pending)} />
                <Stat label={user.isUsTenant ? 'Total before tax' : 'Total ex GST'} value={money(summary.totalAmount)} highlight />
                <Stat label="Average per job" value={money(summary.averageAmount)} />
              </SimpleGrid>
            )}

            {summary && summary.priced + summary.failed > 0 && (
              <Group gap="xs">
                <Button
                  variant="neutral" size="sm"
                  onClick={() => downloadCsv(resultsToCsvRows(results!.jobs, speedName), `quote-${selectedSet}.csv`)}
                >
                  Export CSV
                </Button>
                {summary.failed > 0 && (
                  <>
                    <Button
                      variant="neutral" size="sm"
                      onClick={() => downloadCsv(resultsToCsvRows(results!.jobs, speedName, true), `quote-${selectedSet}-failures.csv`)}
                    >
                      Export failures only
                    </Button>
                    <Button size="sm" onClick={() => void doPrice(true)} disabled={!canPrice}>
                      Retry {summary.failed} failed row{summary.failed === 1 ? '' : 's'}
                    </Button>
                  </>
                )}
              </Group>
            )}

            {!results || results.jobs.length === 0 ? (
              <NoData icon={<Icon lucide={Inbox} />} title="No jobs yet" message="Upload a CSV, then price it." />
            ) : (
              <Box style={{ overflowX: 'auto' }}>
                <Table striped withTableBorder fz="xs">
                  <Table.Thead>
                    <Table.Tr>
                      <Table.Th>Customer</Table.Th>
                      <Table.Th>To</Table.Th>
                      <Table.Th>Contact</Table.Th>
                      <Table.Th>Postcode</Table.Th>
                      <Table.Th>Service</Table.Th>
                      <Table.Th ta="right">Price</Table.Th>
                      <Table.Th>Status</Table.Th>
                    </Table.Tr>
                  </Table.Thead>
                  <Table.Tbody>
                    {sortedJobs.map((j) => (
                      <Table.Tr key={j.quoteJobId}>
                        <Table.Td>{j.customer}</Table.Td>
                        <Table.Td>{[j.toAddress, j.toSuburb].filter(Boolean).join(', ')}</Table.Td>
                        <Table.Td>{j.toContact}</Table.Td>
                        <Table.Td>{j.toPostCode}</Table.Td>
                        <Table.Td>{j.amount != null ? speedName : ''}</Table.Td>
                        <Table.Td ta="right">{j.amount != null ? money(j.amount) : ''}</Table.Td>
                        <Table.Td>
                          {j.error ? (
                            <Group gap={4} wrap="nowrap" c="red.8"><Icon lucide={AlertCircle} size={14} aria-hidden /><span>No price: {j.error}</span></Group>
                          ) : j.pending ? (
                            <Group gap={4} wrap="nowrap" c="dimmed"><Icon lucide={Clock} size={14} aria-hidden /><span>Pending</span></Group>
                          ) : (
                            <Group gap={4} wrap="nowrap"><Icon lucide={CheckCircle2} size={14} aria-hidden /><span>Priced</span></Group>
                          )}
                        </Table.Td>
                      </Table.Tr>
                    ))}
                  </Table.Tbody>
                </Table>
              </Box>
            )}
          </Stack>
        </Panel>
      </Box>

      <SimpleGrid cols={{ base: 1, md: 2 }} spacing="sm" p="sm">
        <Panel title="Quote sets">
          {sets.length === 0 ? (
            <NoData icon={<Icon lucide={Inbox} />} title="No quote sets" message="Upload a CSV to create one." />
          ) : (
            <Stack gap={4} p="sm">
              {sets.map((s) => (
                <Group key={s.quoteSetCode} justify="space-between" wrap="nowrap">
                  <Button
                    variant={s.quoteSetCode === selectedSet ? 'primary' : 'neutral'} size="sm"
                    onClick={() => setSelectedSet(s.quoteSetCode)}
                  >
                    {s.quoteSetCode} ({s.jobCount})
                  </Button>
                  <Button variant="neutral" size="sm" aria-label={`Delete quote set ${s.quoteSetCode}`} onClick={() => void doDelete(s.quoteSetCode)}>Delete</Button>
                </Group>
              ))}
            </Stack>
          )}
        </Panel>

        <Panel title="Staffing estimate">
          <Stack gap="xs" p="sm">
            <Text size="xs" c="dimmed">Estimate only. It doesn't change the prices.</Text>
            <TextInput
              label="Max stops per run" size="xs" type="number" min={1} value={maxStops}
              onChange={(e) => setMaxStops(Math.max(1, Number(e.target.value) || 1))}
            />
            <Group justify="space-between">
              <Text size="xs">{estimate ? `Drivers required (estimate): ${estimate.driversRequired}` : ''}</Text>
              <Button variant="neutral" size="sm" onClick={doEstimate} disabled={!selectedSet}>Estimate drivers</Button>
            </Group>
          </Stack>
        </Panel>
      </SimpleGrid>

      <Box px="sm" py={8}>
        <Card>
          <Box fz="xs" style={{ color: 'var(--mantine-color-dimmed)' }}>
            Prices come from the DFRNT rating API, the same call the booking page makes, using the chosen
            customer's rates, fuel and surcharges. Jobs are stored in a shadow table and never reach dispatch.
          </Box>
        </Card>
      </Box>
    </Stack>
  );
}

function Stat({ label, value, highlight, warn }: { label: string; value: string; highlight?: boolean; warn?: boolean }) {
  return (
    <Box p="xs" style={{ border: '1px solid var(--dd-outline-variant)', borderRadius: 6 }}>
      <Box tt="uppercase" fz={10} style={{ color: 'var(--mantine-color-dimmed)' }}>{label}</Box>
      <Box
        fz="sm" fw={600}
        style={{ color: warn ? 'var(--mantine-color-red-8)' : highlight ? 'var(--mantine-primary-color-light-color)' : 'var(--mantine-color-text)' }}
      >
        {value}
      </Box>
    </Box>
  );
}
