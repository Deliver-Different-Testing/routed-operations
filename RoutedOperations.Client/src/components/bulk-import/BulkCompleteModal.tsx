import { useEffect, useMemo, useState } from 'react';
import { Modal } from '../common/Modal';
import { Button } from '../common/Button';
import { useToast } from '../../context/ToastContext';
import { useAuth } from '../../context/AuthContext';
import {
  bulkImportService,
  type BulkJobFoundDto,
  type BulkJobSearchItem,
} from '../../services/bulkImportService';
import { clientsService, type ClientDto } from '../../services/clientsService';
import { ClientTypeahead } from './shared/ClientTypeahead';
import { Anchor, Checkbox, NativeSelect, Radio, Textarea, Group, Box, SimpleGrid, Text, Table } from '@mantine/core';
import classes from './BulkCompleteModal.module.css';
interface Props {
  open: boolean;
  onClose: () => void;
  onCompleted: () => void;
}

type JobType = 'routed' | 'ondemand';

/**
 * BulkCompleteModal - Bulk Complete flow ported from legacy
 * homeControl.js:4446-4685. Operator picks a client + job type, pastes a
 * list of job numbers (one per line, optionally CSV with `jobNumber,
 * bookDate, courierCode`), and hits Search. The matched jobs render in a
 * table with tick boxes; anything not found is surfaced separately. On
 * Complete Selected the server marks the ticked rows done via
 * UTL_stpJob_InsertFromRunBuilder (routed) or an in-place update (on-demand).
 *
 * Backend contract lives in BulkImportController.cs:291 (search-for-complete)
 * and 311 (bulk-complete) and mirrors legacy BulkController.cs:242,262.
 */
export function BulkCompleteModal({ open, onClose, onCompleted }: Props) {
  const toast = useToast();
  const { isInternal } = useAuth();

  // Client picker - internal staff get typeahead, others get dropdown.
  const [client, setClient] = useState<ClientDto | null>(null);
  const [clientList, setClientList] = useState<ClientDto[]>([]);
  const [clientsLoading, setClientsLoading] = useState(false);

  const [jobType, setJobType] = useState<JobType>('routed');
  const [jobNumbersText, setJobNumbersText] = useState('');
  const [searching, setSearching] = useState(false);
  const [completing, setCompleting] = useState(false);
  const [found, setFound] = useState<BulkJobFoundDto[]>([]);
  const [notFound, setNotFound] = useState<string[]>([]);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  // Freeze the flow once search returns a non-empty set so the operator
  // isn't tempted to edit the number list mid-review.
  const hasSearched = found.length > 0 || notFound.length > 0;

  useEffect(() => {
    if (!open) return;
    // Reset transient state each open so the modal doesn't leak between
    // sessions (e.g. after Complete + reopen for a different client).
    setJobNumbersText('');
    setFound([]);
    setNotFound([]);
    setSelected(new Set());
    if (!isInternal) {
      let cancelled = false;
      (async () => {
        setClientsLoading(true);
        try {
          const { response } = await clientsService.getClients();
          if (cancelled) return;
          const list = response.clients ?? [];
          setClientList(list);
          if (list.length === 1 && !client) setClient(list[0]);
        } catch (e) {
          if (!cancelled) toast.show(`Failed to load clients: ${(e as Error).message}`, 'error');
        } finally {
          if (!cancelled) setClientsLoading(false);
        }
      })();
      return () => {
        cancelled = true;
      };
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const parsedJobs: BulkJobSearchItem[] = useMemo(() => {
    // One line per job. Comma-separated tokens on the same line let the
    // operator supply `jobNumber, bookDate (yyyy-MM-dd), courierCode`
    // without leaving the textarea. Blank lines skipped.
    const lines = jobNumbersText.split(/\r?\n/);
    const items: BulkJobSearchItem[] = [];
    for (const raw of lines) {
      const line = raw.trim();
      if (!line) continue;
      const tokens = line.split(',').map((t) => t.trim()).filter(Boolean);
      if (tokens.length === 0) continue;
      const item: BulkJobSearchItem = { jobNumber: tokens[0] };
      if (tokens[1] && /^\d{4}-\d{2}-\d{2}$/.test(tokens[1])) {
        item.dateTime = tokens[1];
      }
      if (tokens[2]) item.courierCode = tokens[2];
      items.push(item);
    }
    return items;
  }, [jobNumbersText]);

  const searchDisabled =
    !client || parsedJobs.length === 0 || searching || completing;
  const completeDisabled =
    !client || selected.size === 0 || completing;

  async function handleSearch() {
    if (!client) return;
    setSearching(true);
    try {
      const { response } = await bulkImportService.searchForComplete({
        clientId: client.id,
        jobType,
        jobs: parsedJobs,
      });
      if (!response.success) {
        const msg = response.messages?.[0]?.message ?? 'Search failed.';
        toast.show(msg, 'error');
        return;
      }
      setFound(response.foundJobs ?? []);
      setNotFound(response.notFoundJobNumbers ?? []);
      // Pre-tick every completable row (matches legacy pattern of "select
      // all by default, operator un-ticks any they want to skip").
      const preTick = new Set<number>();
      for (const j of response.foundJobs ?? []) {
        if (j.canComplete) preTick.add(j.id);
      }
      setSelected(preTick);
    } catch (e) {
      toast.show(`Search failed: ${(e as Error).message}`, 'error');
    } finally {
      setSearching(false);
    }
  }

  async function handleComplete() {
    if (!client || selected.size === 0) return;
    setCompleting(true);
    try {
      const jobs = found
        .filter((j) => selected.has(j.id))
        .map((j) => ({
          jobId: j.id,
          jobNumber: j.jobNumber,
          courierCode: j.courierCode,
        }));
      const { response } = await bulkImportService.bulkComplete({
        clientId: client.id,
        jobType,
        jobs,
      });
      const msg = response.messages?.[0]?.message ?? (response.success ? 'Jobs completed.' : 'Bulk complete failed.');
      toast.show(msg, response.success ? 'success' : 'warning');
      if (response.success) {
        onCompleted();
        onClose();
      }
    } catch (e) {
      toast.show(`Bulk complete failed: ${(e as Error).message}`, 'error');
    } finally {
      setCompleting(false);
    }
  }

  function resetSearch() {
    setFound([]);
    setNotFound([]);
    setSelected(new Set());
  }

  function toggle(id: number) {
    const next = new Set(selected);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setSelected(next);
  }

  function toggleAll() {
    const completable = found.filter((j) => j.canComplete);
    if (selected.size === completable.length && completable.length > 0) {
      setSelected(new Set());
    } else {
      const next = new Set<number>();
      for (const j of completable) next.add(j.id);
      setSelected(next);
    }
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Bulk Complete"
      size="5xl"
      loading={searching || completing}
      loadingMessage={completing ? 'Completing selected jobs...' : 'Searching for jobs...'}
      footer={
        <Group gap={0} justify="space-between" wrap="nowrap">
          <Button variant="ghost" onClick={onClose}>
            Close
          </Button>
          <Group gap={8} align="stretch" wrap="nowrap">
            {hasSearched && (
              <Button variant="neutral" onClick={resetSearch} disabled={completing}>
                Clear Results
              </Button>
            )}
            {!hasSearched && (
              <Button variant="primary" onClick={handleSearch} disabled={searchDisabled}>
                {searching ? 'Searching...' : 'Search'}
              </Button>
            )}
            {hasSearched && (
              <Button variant="primary" onClick={handleComplete} disabled={completeDisabled}>
                {completing ? 'Completing...' : `Complete Selected (${selected.size})`}
              </Button>
            )}
          </Group>
        </Group>
      }
    >
      <Box className={classes.box1}>
        <SimpleGrid cols={2} spacing="sm">
          <div>
            <label className={classes.label1}>Client</label>
            {isInternal ? (
              <ClientTypeahead
                value={client}
                onChange={setClient}
                disabled={hasSearched}
              />
            ) : (
              <NativeSelect value={client?.id ?? ''} disabled={clientsLoading || clientList.length === 0 || hasSearched} onChange={(e) => {
                  const id = Number(e.target.value);
                  const picked = clientList.find((c) => c.id === id) ?? null;
                  setClient(picked);
                }} size="sm" w="100%">
                <option value="">
                  {clientsLoading ? 'Loading clients...' : 'Select a client'}
                </option>
                {clientList.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.code} - {c.name}
                  </option>
                ))}
              </NativeSelect>
            )}
          </div>
          <div>
            <label className={classes.label1}>Job Type</label>
            <Radio.Group value={jobType} onChange={(v) => setJobType(v as typeof jobType)} name="bulk-complete-jobtype">
              <Group gap="md" align="stretch" wrap="nowrap">
                <Radio value="routed" size="xs" label="Routed / Scheduled" disabled={hasSearched} />
                <Radio value="ondemand" size="xs" label="On-Demand" disabled={hasSearched} />
              </Group>
            </Radio.Group>
          </div>
        </SimpleGrid>

        {!hasSearched && (
          <div>
            <label className={classes.label1}>
              Job Numbers ({parsedJobs.length} parsed)
            </label>
            <Textarea value={jobNumbersText} onChange={(e) => setJobNumbersText(e.target.value)} rows={8} placeholder={
                'One per line. Optional CSV: JobNumber, YYYY-MM-DD, CourierCode\nExample:\n167022889\n168672574DEL, 2026-07-20\n168672576DEL, 2026-07-20, ACME01'
              } disabled={searching} size="sm" w="100%" />
            <Text component="p" mt={4} className={classes.text1}>
              Paste job numbers from a spreadsheet or dispatch note. Comma-separated tokens on the
              same line narrow the match by book date and (optionally) courier code.
            </Text>
          </div>
        )}

        {hasSearched && (
          <Box className={classes.box2}>
            {found.length > 0 && (
              <div>
                <Group gap={0} justify="space-between" wrap="nowrap" mb={8}>
                  <Text component="span" fz="xs" fw={500} className={classes.text2}>
                    Matched Jobs ({found.length})
                  </Text>
                  <Anchor component="button" type="button" size="xs" onClick={toggleAll}>
                    {selected.size > 0 && selected.size === found.filter((j) => j.canComplete).length
                      ? 'Un-tick all'
                      : 'Tick all completable'}
                  </Anchor>
                </Group>
                <Box bd="1px solid var(--dd-outline-variant)" bdrs="sm" className={classes.box3}>
                  <Table className={classes.table1}>
                    <Table.Thead className={classes.thead1}>
                      <Table.Tr>
                        <Table.Th className={classes.th1}></Table.Th>
                        <Table.Th className={classes.th2}>Job #</Table.Th>
                        <Table.Th className={classes.th2}>Book Date</Table.Th>
                        <Table.Th className={classes.th2}>From</Table.Th>
                        <Table.Th className={classes.th2}>To</Table.Th>
                        <Table.Th className={classes.th2}>Courier</Table.Th>
                        <Table.Th className={classes.th2}>Status</Table.Th>
                      </Table.Tr>
                    </Table.Thead>
                    <Table.Tbody>
                      {found.map((j) => {
                        const disabledRow = !j.canComplete;
                        return (
                          <Table.Tr
                            key={j.id}
                            className={`${classes.tr1} ${disabledRow ? classes.tr2 : ''}`}
                          >
                            <Table.Td className={classes.td1}>
                              <Checkbox checked={selected.has(j.id)} disabled={disabledRow} onChange={() => toggle(j.id)} size="xs" />
                            </Table.Td>
                            <Table.Td className={classes.td2}>{j.jobNumber ?? '-'}</Table.Td>
                            <Table.Td className={classes.td1}>
                              {j.bookDate ? new Date(j.bookDate).toLocaleDateString() : '-'}
                            </Table.Td>
                            <Table.Td className={classes.td1}>
                              {j.fromAddress ?? '-'}
                              {j.fromSuburb ? `, ${j.fromSuburb}` : ''}
                            </Table.Td>
                            <Table.Td className={classes.td1}>
                              {j.toAddress ?? '-'}
                              {j.toSuburb ? `, ${j.toSuburb}` : ''}
                            </Table.Td>
                            <Table.Td className={classes.td1}>{j.courierCode ?? '-'}</Table.Td>
                            <Table.Td className={classes.td1}>
                              {j.void ? 'Void' : j.done ? 'Done' : j.status ?? '-'}
                            </Table.Td>
                          </Table.Tr>
                        );
                      })}
                    </Table.Tbody>
                  </Table>
                </Box>
              </div>
            )}
            {notFound.length > 0 && (
              <Box bd="1px solid var(--dd-outline-variant)" bg="var(--mantine-color-orange-light)" bdrs="sm" p="sm" className={classes.box4}>
                <Text component="p" fz="xs" fw={500} c="orange" mb={4}>
                  Not found ({notFound.length})
                </Text>
                <Text component="p" className={classes.text3}>
                  {notFound.join(', ')}
                </Text>
              </Box>
            )}
            {found.length === 0 && notFound.length === 0 && (
              <Text component="p" fz="xs" ta="center" py="md" className={classes.text4}>
                No results.
              </Text>
            )}
          </Box>
        )}
      </Box>
    </Modal>
  );
}
