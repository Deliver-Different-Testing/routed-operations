import { useCallback, useEffect, useMemo, useState } from 'react';
import { ActionIcon, Checkbox, TextInput, UnstyledButton, Stack, Group, Text, Box } from '@mantine/core';
import { Button } from '../components/common/Button';
import { useToast } from '../context/ToastContext';
import { useAuth } from '../context/AuthContext';
import { useConfirm } from '../context/ConfirmContext';
import { bulkImportService, type BulkJobDto } from '../services/bulkImportService';
import { NewImportWizard } from '../components/bulk-import/NewImportWizard';
import { StaffImportModal } from '../components/bulk-import/StaffImportModal';
import { BulkCompleteModal } from '../components/bulk-import/BulkCompleteModal';
import { ImportTypePill } from '../components/bulk-import/shared/ImportTypePill';
import { currencyCode, postcodeLabel, cityLabel } from '../lib/tenantLabels';

import classes from './BulkImport.module.css';
type Filter = 'all' | 'routed' | 'onDemand';
type SortKey =
  | 'jobNumber'
  | 'bookDate'
  | 'clientCode'
  | 'speed'
  | 'fromAddress'
  | 'toAddress'
  | 'toSuburbOrCity'
  | 'toZipOrPostcode'
  | 'quantity'
  | 'amount'
  | 'type';
type SortDir = 'asc' | 'desc';
const PAGE_SIZE = 50;

/**
 * Data Import list page - Phase 1 rewrite (2026-07-22).
 *
 * Matches the "Data Import" list section of BulkImportHyper's homeView.html.
 * Filter pills (All / Routed / On-Demand), search box, paginated 50-row
 * table with Job Number / Book Date / Client Code / Service / Qty / Amount /
 * Type / Delete columns. Row detail modal is a Phase 2 stub.
 */
export default function BulkImportPage() {
  const toast = useToast();
  const { isUsTenant, isInternal } = useAuth();
  const confirm = useConfirm();
  const [rows, setRows] = useState<BulkJobDto[]>([]);
  const [loading, setLoading] = useState(false);
  const [filter, setFilter] = useState<Filter>('all');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [sortKey, setSortKey] = useState<SortKey>('bookDate');
  const [sortDir, setSortDir] = useState<SortDir>('desc');
  const [wizardOpen, setWizardOpen] = useState(false);
  const [staffImportOpen, setStaffImportOpen] = useState(false);
  const [bulkCompleteOpen, setBulkCompleteOpen] = useState(false);
  const [pendingDeleteId, setPendingDeleteId] = useState<number | null>(null);
  // Bulk-delete selection. Keyed by `${type}-${id}` because id space isn't
  // unique across routed / on-demand / prebook tables (all three share the
  // same list). Prevents accidentally deleting a tucJob with the same id as
  // a tblBulkJob.
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(new Set());
  const [bulkDeleting, setBulkDeleting] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const { response } = await bulkImportService.getJobs();
      setRows(response.jobs ?? []);
    } catch (e) {
      toast.show(`Failed to load imports: ${(e as Error).message}`, 'error');
      setRows([]);
    } finally {
      setLoading(false);
    }
  }, [toast]);

  // Fire once on mount. `load` depends on `toast`; even though the ToastContext
  // value is now memoized (see ToastContext.tsx) we keep the empty dep array
  // as a defensive stopgap so any future consumer that widens `load`'s deps
  // does not accidentally re-introduce an infinite fetch loop here.
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Client-side filter + search. The endpoint doesn't accept search/filter
  // query params today so we do it here.
  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return rows.filter((r) => {
      if (filter !== 'all') {
        const wanted = filter === 'routed' ? 'routed' : 'ondemand';
        if ((r.type ?? '').toLowerCase() !== wanted) return false;
      }
      if (!q) return true;
      const hay = [
        r.jobNumber,
        r.clientCode,
        r.fromAddress,
        r.fromSuburb,
        r.fromCity,
        r.fromCompany,
        r.toAddress,
        r.toSuburb,
        r.toCity,
        r.toCompany,
        r.toZipCode,
        r.toPostCode,
        r.speed,
      ]
        .map((v) => (v ?? '').toString().toLowerCase())
        .join(' | ');
      return hay.includes(q);
    });
  }, [filter, rows, search]);

  useEffect(() => {
    setPage(1);
  }, [filter, search]);

  // Client-side sort. Legacy homeControl.js has sortTable() for the same
  // column headers - we normalize each field to a comparable value + let
  // the operator toggle asc / desc by clicking the header.
  const sorted = useMemo(() => {
    const copy = [...filtered];
    const dir = sortDir === 'asc' ? 1 : -1;
    const cmp = (a: BulkJobDto, b: BulkJobDto): number => {
      const va = getSortValue(a, sortKey, isUsTenant);
      const vb = getSortValue(b, sortKey, isUsTenant);
      if (va == null && vb == null) return 0;
      if (va == null) return 1 * dir;
      if (vb == null) return -1 * dir;
      if (typeof va === 'number' && typeof vb === 'number') return (va - vb) * dir;
      return String(va).localeCompare(String(vb)) * dir;
    };
    copy.sort(cmp);
    return copy;
  }, [filtered, sortKey, sortDir, isUsTenant]);

  const totalPages = Math.max(1, Math.ceil(sorted.length / PAGE_SIZE));
  const pageStart = (page - 1) * PAGE_SIZE;
  const pageRows = sorted.slice(pageStart, pageStart + PAGE_SIZE);

  function toggleSort(k: SortKey) {
    if (k === sortKey) {
      setSortDir(sortDir === 'asc' ? 'desc' : 'asc');
    } else {
      setSortKey(k);
      setSortDir('asc');
    }
  }

  async function confirmDelete(row: BulkJobDto) {
    setPendingDeleteId(row.id);
    try {
      const isRouted = (row.type ?? '').toLowerCase() === 'routed';
      const req = isRouted
        ? bulkImportService.deleteRouted(row.id)
        : bulkImportService.deleteOnDemand(row.id);
      const { response } = await req;
      if (!response.success) {
        toast.show(
          `Delete failed: ${response.messages?.[0]?.message ?? 'unknown error'}`,
          'error'
        );
        return;
      }
      toast.show('Job deleted.', 'success');
      setRows((prev) => prev.filter((r) => r.id !== row.id));
    } catch (e) {
      toast.show(`Delete failed: ${(e as Error).message}`, 'error');
    } finally {
      setPendingDeleteId(null);
    }
  }

  // Reset selection when the filter or search narrows the visible set - any
  // ticked row that's no longer in `filtered` should not silently ride along
  // to a bulk delete.
  useEffect(() => {
    setSelectedKeys((prev) => {
      if (prev.size === 0) return prev;
      const validKeys = new Set(filtered.map((r) => rowKey(r)));
      const next = new Set<string>();
      for (const k of prev) if (validKeys.has(k)) next.add(k);
      return next.size === prev.size ? prev : next;
    });
  }, [filtered]);

  // Only rows that can actually be deleted participate in select-all so the
  // header checkbox reflects "everything I could bulk-delete now".
  const deletableFiltered = useMemo(
    () => filtered.filter((r) => r.canDelete),
    [filtered]
  );
  const selectedCount = selectedKeys.size;
  const allDeletableSelected =
    deletableFiltered.length > 0
    && deletableFiltered.every((r) => selectedKeys.has(rowKey(r)));
  const someDeletableSelected = selectedCount > 0 && !allDeletableSelected;

  function toggleRowSelected(row: BulkJobDto) {
    if (!row.canDelete) return;
    setSelectedKeys((prev) => {
      const next = new Set(prev);
      const k = rowKey(row);
      if (next.has(k)) next.delete(k);
      else next.add(k);
      return next;
    });
  }

  function toggleSelectAll() {
    if (allDeletableSelected) {
      setSelectedKeys(new Set());
    } else {
      setSelectedKeys(new Set(deletableFiltered.map((r) => rowKey(r))));
    }
  }

  async function bulkDeleteSelected() {
    const rowsToDelete = filtered.filter((r) => selectedKeys.has(rowKey(r)) && r.canDelete);
    if (rowsToDelete.length === 0) return;
    const proceed = await confirm({
      title: 'Delete imports',
      message: `Delete ${rowsToDelete.length} selected import${rowsToDelete.length === 1 ? '' : 's'}?`,
      confirmLabel: 'Delete',
      danger: true,
    });
    if (!proceed) return;
    setBulkDeleting(true);
    const failed: Array<{ jobNumber: string | null; err: string }> = [];
    const succeededKeys = new Set<string>();
    // Sequential to keep the backend happy and preserve error attribution.
    // Small N (page-scoped selections in practice) so latency is fine.
    for (const row of rowsToDelete) {
      try {
        const isRouted = (row.type ?? '').toLowerCase() === 'routed';
        const req = isRouted
          ? bulkImportService.deleteRouted(row.id)
          : bulkImportService.deleteOnDemand(row.id);
        const { response } = await req;
        if (!response.success) {
          failed.push({ jobNumber: row.jobNumber, err: response.messages?.[0]?.message ?? 'unknown error' });
        } else {
          succeededKeys.add(rowKey(row));
        }
      } catch (e) {
        failed.push({ jobNumber: row.jobNumber, err: (e as Error).message });
      }
    }
    if (succeededKeys.size > 0) {
      setRows((prev) => prev.filter((r) => !succeededKeys.has(rowKey(r))));
      setSelectedKeys((prev) => {
        const next = new Set(prev);
        for (const k of succeededKeys) next.delete(k);
        return next;
      });
    }
    setBulkDeleting(false);
    if (failed.length === 0) {
      toast.show(`Deleted ${succeededKeys.size} job${succeededKeys.size === 1 ? '' : 's'}.`, 'success');
    } else {
      const preview = failed.slice(0, 3).map((f) => `${f.jobNumber ?? '?'}: ${f.err}`).join('; ');
      toast.show(
        `Deleted ${succeededKeys.size}. Failed ${failed.length}: ${preview}${failed.length > 3 ? '...' : ''}`,
        'warning'
      );
    }
  }

  const counts = useMemo(() => {
    let routed = 0;
    let onDemand = 0;
    for (const r of rows) {
      const t = (r.type ?? '').toLowerCase();
      if (t === 'routed') routed++;
      else if (t === 'ondemand') onDemand++;
    }
    return { all: rows.length, routed, onDemand };
  }, [rows]);

  return (
    <Stack gap={0} h="100%" className={classes.stack1}>
      <header className={classes.header1}>
        <Group gap={8} wrap="nowrap">
          <Group gap={0} justify="center" wrap="nowrap" w={32} h={32} bdrs="sm" fw={700} fz="sm" className={classes.group1}>
            D
          </Group>
          <Text component="span" fz="sm" fw={600} className={classes.text1}>DFRNT</Text>
        </Group>
        <Button variant="neutral" size="sm" onClick={() => load()} disabled={loading}>
          {loading ? 'Refreshing...' : 'Refresh'}
        </Button>
      </header>

      <Group gap={0} justify="space-between" wrap="nowrap" px="md" py="sm" className={classes.group2}>
        <div />
        <Group gap={8} align="stretch" wrap="nowrap">
          {selectedCount > 0 && (
            <Button
              variant="danger"
              size="md"
              onClick={bulkDeleteSelected}
              disabled={bulkDeleting}
              title={`Delete ${selectedCount} selected job${selectedCount === 1 ? '' : 's'}.`}
            >
              {bulkDeleting ? `Deleting ${selectedCount}...` : `Delete Selected (${selectedCount})`}
            </Button>
          )}
          {isInternal && (
            <Button
              variant="neutral"
              size="md"
              onClick={() => setStaffImportOpen(true)}
              title="Direct-insert path for internal staff. Bypasses the wizard."
            >
              Staff Import
            </Button>
          )}
          {/* Bulk Complete hidden to match legacy BulkImportHyper behaviour
              (homeView.html:26-28 keeps the button commented out). Feature
              plumbing (state, modal, service methods, API endpoints) is left
              intact so it can be re-enabled by uncommenting this block.
          <Button
            variant="neutral"
            size="md"
            onClick={() => setBulkCompleteOpen(true)}
            title="Mark a batch of routed or on-demand jobs as complete by job number."
          >
            Bulk Complete
          </Button>
          */}
          <Button variant="primary" size="md" onClick={() => setWizardOpen(true)}>
            New Import
          </Button>
        </Group>
      </Group>

      <Group gap="sm" px="md" py="sm" className={classes.group2}>
        <Text component="span" fz="xs" fw={500} className={classes.text2}>Filter by Job Type:</Text>
        <Group gap={4} align="stretch" wrap="nowrap">
          <Button
            variant="neutral"
            size="sm"
            active={filter === 'all'}
            onClick={() => setFilter('all')}
          >
            All Jobs ({counts.all})
          </Button>
          <Button
            variant="neutral"
            size="sm"
            active={filter === 'routed'}
            onClick={() => setFilter('routed')}
          >
            Routed ({counts.routed})
          </Button>
          <Button
            variant="neutral"
            size="sm"
            active={filter === 'onDemand'}
            onClick={() => setFilter('onDemand')}
          >
            On-Demand ({counts.onDemand})
          </Button>
        </Group>
        <Box flex={1} className={classes.box1} />
        <TextInput
          type="text"
          size="xs"
          miw={280}
          value={search}
          onChange={(e) => setSearch(e.currentTarget.value)}
          placeholder="Search by job number, address, company, etc."
          aria-label="Search imports"
        />
      </Group>

      <main className={classes.main1}>
        <Box bd="1px solid var(--dd-outline-variant)" bdrs="sm" className={classes.box2}>
          <table className={classes.table1}>
            <thead className={classes.thead1}>
              <tr>
                <th className={classes.th1}>
                  <Checkbox aria-label={allDeletableSelected ? 'Unselect all' : 'Select all deletable rows'} title={allDeletableSelected ? 'Unselect all' : 'Select all deletable rows'} checked={allDeletableSelected} ref={(el) => {
                      if (el) el.indeterminate = someDeletableSelected;
                    }} disabled={deletableFiltered.length === 0} onChange={toggleSelectAll} size="xs" />
                </th>
                <SortableTh label="Job Number" k="jobNumber" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} />
                <SortableTh label="Book Date" k="bookDate" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} />
                <SortableTh label="Client Code" k="clientCode" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} />
                <SortableTh label="Speed" k="speed" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} />
                <SortableTh label="From" k="fromAddress" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} />
                <SortableTh label="To" k="toAddress" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} />
                <SortableTh label={cityLabel(isUsTenant)} k="toSuburbOrCity" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} />
                <SortableTh label={postcodeLabel(isUsTenant)} k="toZipOrPostcode" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} />
                <SortableTh label="Qty" k="quantity" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} align="right" />
                <SortableTh label="Amount" k="amount" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} align="right" />
                <SortableTh label="Type" k="type" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} />
                <th className={classes.th2}>Delete</th>
              </tr>
            </thead>
            <tbody>
              {loading && pageRows.length === 0 && (
                <>
                  {Array.from({ length: 8 }).map((_, i) => (
                    <tr key={`sk-${i}`} className={classes.tr1}>
                      <td colSpan={13} className={classes.td1}>
                        <Box h={12} bdrs="sm" className={classes.box3} />
                      </td>
                    </tr>
                  ))}
                </>
              )}
              {!loading && pageRows.length === 0 && (
                <tr>
                  <td colSpan={13} className={classes.td2}>
                    {rows.length === 0
                      ? 'No imports yet. Click New Import to get started.'
                      : 'No imports match the current filter.'}
                  </td>
                </tr>
              )}
              {pageRows.map((r) => {
                const key = rowKey(r);
                const isSelected = selectedKeys.has(key);
                // Zebra stripes on odd rows + a selected-row highlight that
                // takes precedence. Hover still lifts either state slightly.
                // Zebra: even rows keep pure white; odd rows get a faint
                // brand-cyan tint. `/[0.05]` reads as ~#f3fcfd against white -
                // enough contrast to segment rows on wide tables without
                // washing out text. Selected takes precedence and darkens.
                const rowClass = isSelected ? classes.rowSelected : classes.rowZebra;
                return (
                <tr
                  key={key}
                  className={`${classes.tr2} ${rowClass}`}
                >
                  <td className={classes.td3}>
                    <Checkbox checked={isSelected} disabled={!r.canDelete || bulkDeleting} onChange={() => toggleRowSelected(r)} aria-label={`Select job ${r.jobNumber ?? r.id}`} size="xs" />
                  </td>
                  <td className={classes.td4}>
                    {r.jobNumber ?? '-'}
                  </td>
                  <td className={classes.td5}>
                    {formatDate(r.bookDate)}
                  </td>
                  <td className={classes.td6}>{r.clientCode ?? '-'}</td>
                  <td className={classes.td6}>{r.speed ?? '-'}</td>
                  <td className={classes.td7} title={r.fromAddress ?? ''}>
                    {r.fromAddress ?? '-'}
                  </td>
                  <td className={classes.td7} title={r.toAddress ?? ''}>
                    {r.toAddress ?? '-'}
                  </td>
                  <td className={classes.td6}>
                    {(isUsTenant ? r.toCity : r.toSuburb) ?? '-'}
                  </td>
                  <td className={classes.td6}>
                    {(isUsTenant ? r.toZipCode : r.toPostCode) ?? '-'}
                  </td>
                  <td className={classes.td8}>
                    {r.quantity ?? 0}
                  </td>
                  <td className={classes.td8}>
                    {formatAmount(r.amount, isUsTenant)}
                  </td>
                  <td className={classes.td9}>
                    <ImportTypePill type={r.type} isUsTenant={isUsTenant} />
                  </td>
                  <td className={classes.td3}>
                    <ActionIcon
                      type="button"
                      variant="subtle"
                      color="gray"
                      size="sm"
                      aria-label={`Delete job ${r.jobNumber ?? r.id}`}
                      title={r.canDelete ? 'Delete this import' : 'Delete unavailable'}
                      disabled={!r.canDelete || pendingDeleteId === r.id}
                      onClick={async () => {
                        const proceed = await confirm({
                          title: 'Delete import',
                          message: `Delete import ${r.jobNumber ?? r.id}?`,
                          confirmLabel: 'Delete',
                          danger: true,
                        });
                        if (!proceed) return;
                        confirmDelete(r);
                      }}
                    >
                      <TrashIcon />
                    </ActionIcon>
                  </td>
                </tr>
                );
              })}
            </tbody>
          </table>
        </Box>

        {totalPages > 1 && (
          <Group gap={0} justify="space-between" wrap="nowrap" mt="sm" fz="xs" className={classes.text2}>
            <div>
              Showing {pageStart + 1}-{Math.min(pageStart + PAGE_SIZE, filtered.length)} of{' '}
              {filtered.length}
            </div>
            <Group gap={4} wrap="nowrap">
              <Button
                variant="neutral"
                size="sm"
                disabled={page === 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
              >
                Prev
              </Button>
              <Text component="span" px={8}>
                Page {page} of {totalPages}
              </Text>
              <Button
                variant="neutral"
                size="sm"
                disabled={page >= totalPages}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              >
                Next
              </Button>
            </Group>
          </Group>
        )}
      </main>

      <NewImportWizard
        open={wizardOpen}
        onClose={() => setWizardOpen(false)}
        // onImported fires as soon as the per-depot import loop lands, so
        // the list refreshes in the background. It MUST NOT close the
        // wizard - the BookPickup + ImportSummary steps still need to
        // render on top for pickup-enabled clients or batches with failed
        // rows. The wizard closes itself via onClose when the operator
        // hits Cancel or after those trailing steps finish.
        onImported={() => {
          load();
        }}
      />
      {isInternal && (
        <StaffImportModal
          open={staffImportOpen}
          onClose={() => setStaffImportOpen(false)}
          onImported={() => {
            load();
          }}
        />
      )}
      <BulkCompleteModal
        open={bulkCompleteOpen}
        onClose={() => setBulkCompleteOpen(false)}
        onCompleted={() => {
          load();
        }}
      />
    </Stack>
  );
}

/**
 * SortableTh - clickable table header. Shows a chevron for the active
 * column, greyed when inactive. Toggles asc / desc on repeat clicks;
 * clicking a different column starts fresh at asc. Mirrors
 * BulkImportHyper's `sortTable()` at homeControl.js.
 */
interface SortableThProps {
  label: string;
  k: SortKey;
  sortKey: SortKey;
  sortDir: SortDir;
  onSort: (k: SortKey) => void;
  align?: 'left' | 'right' | 'center';
}
function SortableTh({ label, k, sortKey, sortDir, onSort, align = 'left' }: SortableThProps) {
  const active = k === sortKey;
  const chevron = active ? (sortDir === 'asc' ? '▲' : '▼') : '';
  return (
    <Box component="th" ta={align} className={classes.th3}>
      <UnstyledButton
        type="button"
        onClick={() => onSort(k)}
        className={`${classes.sortBtn} ${align === 'right' ? classes.sortBtnEnd : ''} ${active ? classes.sortActive : classes.sortIdle}`}
      >
        <span>{label}</span>
        {active && <span aria-hidden="true">{chevron}</span>}
      </UnstyledButton>
    </Box>
  );
}

/**
 * Extract a comparable value from a row for the given sort column. Numbers
 * for numeric fields, strings for text; null flows through so nulls always
 * sort to the end regardless of direction.
 */
function getSortValue(r: BulkJobDto, k: SortKey, isUs: boolean): string | number | null {
  switch (k) {
    case 'jobNumber':
      return r.jobNumber?.toLowerCase() ?? null;
    case 'bookDate':
      return r.bookDate ? new Date(r.bookDate).getTime() : null;
    case 'clientCode':
      return r.clientCode?.toLowerCase() ?? null;
    case 'speed':
      return r.speed?.toLowerCase() ?? null;
    case 'fromAddress':
      return r.fromAddress?.toLowerCase() ?? null;
    case 'toAddress':
      return r.toAddress?.toLowerCase() ?? null;
    case 'toSuburbOrCity':
      return (isUs ? r.toCity : r.toSuburb)?.toLowerCase() ?? null;
    case 'toZipOrPostcode':
      return (isUs ? r.toZipCode : r.toPostCode) ?? null;
    case 'quantity':
      return r.quantity ?? null;
    case 'amount':
      return r.amount ?? null;
    case 'type':
      return r.type?.toLowerCase() ?? null;
    default:
      return null;
  }
}

/**
 * Composite selection key for a job row. The id space isn't unique across
 * routed / on-demand / prebook (each lives in its own table), so we prefix
 * with `type` to prevent accidentally targeting the wrong row for delete.
 */
function rowKey(r: BulkJobDto): string {
  return `${(r.type ?? '').toLowerCase()}-${r.id}`;
}

function formatDate(iso: string) {
  if (!iso) return '-';
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return d.toLocaleDateString(undefined, { day: '2-digit', month: 'short', year: 'numeric' });
  } catch {
    return iso;
  }
}

function formatAmount(amount: number | null, isUsTenant: boolean) {
  if (amount == null) return '-';
  return amount.toLocaleString(undefined, { style: 'currency', currency: currencyCode(isUsTenant) });
}

function TrashIcon() {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round" className={classes.svg1}
      aria-hidden="true"
    >
      <polyline points="3 6 5 6 21 6" />
      <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
      <path d="M10 11v6" />
      <path d="M14 11v6" />
      <path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2" />
    </svg>
  );
}
