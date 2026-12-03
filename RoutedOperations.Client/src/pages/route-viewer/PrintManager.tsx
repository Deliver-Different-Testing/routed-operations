import { ChevronRight } from 'lucide-react';
import { Icon } from '../../components/common/icon/Icon';
import { Fragment, useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Checkbox, NativeSelect, TextInput, Stack, Group, Box, Text, Table } from '@mantine/core';
import { useAuth } from '../../context/AuthContext';
import { useConfirm } from '../../context/ConfirmContext';
import { routeViewerService, type BulkJob, type SiblingJob } from '../../services/routeViewerService';
import { useRouteViewerLookups } from '../../hooks/queries/useRouteViewerLookups';
import { tenantDateFromSpString, tenantTimeFromSpString, tenantTodayYmd } from '../../lib/tenantDate';
import { Button } from '../../components/common/Button';
import { Modal } from '../../components/common/Modal';
import { RvBox } from '../../components/route-viewer/RvBox';
import { RvOverviewBox } from '../../components/route-viewer/RvOverviewBox';
import { RvJobDetail } from '../../components/route-viewer/RvJobDetail';
import { RvScanDetailBox } from '../../components/route-viewer/RvScanDetailBox';
import { useToast } from '../../context/ToastContext';
import type { ListSort } from '../../components/cockpit/CockpitState';
import { nextSortDirection, sortIndicator } from '../../lib/sortLists';
import { buildPrintManagerLabelPayloads, labelFailureText } from '../../lib/labelPrint';
import { decodePrintRowKey, isOnDemandKey, printRowKey, type PrintRowKey } from '../../lib/printRowKey';
import classes from './PrintManager.module.css';

// Print Manager page (master Section 11). Wires to the dedicated
// Print list endpoint (`GET /runviewer/jobs/print-list` -> wraps
// `RVW_stpPrintJobsV2`) so the 13-column legacy grid parity fields
// (Speed / RefA / RefB / OurRef / Mobile / Email / Notes) land in
// the row shape without a separate DTO. Multi-select rows and hit
// Print Labels to POST them at `/api/runviewer/labels/bulk-jobs` and open
// the returned PDF.

type SortMode = 1 | 2 | 3 | 4;

// Legacy printControl.js jobList.headings order, mapped to BulkJob fields.
type PrintColumn = {
  label: string;
  field: string;                             // used as ListSort field id + search matching
  get: (j: BulkJob) => string | number | null;
  className?: string;                        // per-<Table.Td> width / truncation
  align?: 'left' | 'center' | 'right';
};

const COLUMNS: PrintColumn[] = [
  { label: 'Client',  field: 'clientCode', get: (j) => j.clientCode },
  { label: 'Job #',   field: 'jobNumber',  get: (j) => j.jobNumber, className: classes.k1 },
  { label: 'D Date',  field: 'bookDate',   get: (j) => j.bookDate },
  { label: 'R Time',  field: 'bookTime',   get: (j) => j.bookTime },
  { label: 'Speed',   field: 'speed',      get: (j) => j.speed ?? j.speedName },
  { label: 'Qty',     field: 'qty',        get: (j) => j.qty, align: 'center' },
  { label: 'RefA',    field: 'refA',       get: (j) => j.refA, className: classes.k2 },
  { label: 'RefB',    field: 'refB',       get: (j) => j.refB, className: classes.k2 },
  { label: 'OurRef',  field: 'ourRef',     get: (j) => j.ourRef, className: classes.k2 },
  { label: 'Mobile',  field: 'mobile',     get: (j) => j.proofOfDeliveryMobile ?? j.deliverToPhone, className: classes.k3 },
  { label: 'Email',   field: 'email',      get: (j) => j.trackingEmail ?? j.proofOfDeliveryEmail, className: classes.k4 },
  { label: 'To',      field: 'toAddress',  get: (j) => j.toAddress, className: classes.k5 },
  { label: 'Notes',   field: 'notes',      get: (j) => j.notes, className: classes.k4 },
];

// Substring-match every visible column's stringified value against the
// search query (case-insensitive). Runs on the sorted rows list, not
// the full result set, so it doesn't shuffle order.
function matchesSearch(row: BulkJob, needle: string): boolean {
  if (!needle) return true;
  const q = needle.toLowerCase();
  for (const col of COLUMNS) {
    const v = col.get(row);
    if (v == null) continue;
    if (String(v).toLowerCase().includes(q)) return true;
  }
  return false;
}

export default function PrintManager() {
  const user = useAuth();
  const toast = useToast();
  const confirm = useConfirm();
  const initialDate = tenantTodayYmd({ isUsTenant: user.isUsTenant, timeZone: user.timeZone });
  const [runDate, setRunDate] = useState(initialDate);
  // Legacy 4-choice sort dropdown; kept alongside the column-header
  // sort per audit request. Both feed the same visible sort state so
  // the arrow indicator + list order stay consistent.
  const [sortMode, setSortMode] = useState<SortMode>(1);
  const [columnSort, setColumnSort] = useState<ListSort | null>(null);
  const [selectedIds, setSelectedIds] = useState<PrintRowKey[]>([]);
  const [submitting, setSubmitting] = useState(false);
  // #880: also list the date's tucJob-only (on-demand) jobs. Off by default.
  const [includeOnDemand, setIncludeOnDemand] = useState(false);
  const [editItemsFor, setEditItemsFor] = useState<{ bulkJobId: number; qty: number } | null>(null);
  // Focused job for the right-side JobDetail + ScanList panels. Legacy
  // Print Manager surfaces these to the right of the list; operators
  // drill into a print row and see the job's full record + scan history.
  const [focusedJobId, setFocusedJobIdRaw] = useState<number | null>(null);
  // Related-jobs tab the Detail panel shows instead of the focused row
  // (#1134, legacy printControl.js:982-990 selectRelatedJob). A row click
  // always goes back to the row.
  const [siblingOverride, setSiblingOverride] = useState<SiblingJob | null>(null);
  const setFocusedJobId = (id: number | null) => {
    setFocusedJobIdRaw(id);
    setSiblingOverride(null);
  };
  // Multibox inline expand: which parent bulkJobIds are currently open,
  // and a lazy client-side cache of their child rows. First chevron click
  // fetches + caches; second click flips visibility only (no refetch).
  // Kept as two separate pieces of state so a collapse retains the cache
  // for the next expand without a network round-trip. Matches the legacy
  // jobList.tpl `getChildren(job)` + `job.expanded` toggle at lines 27+38.
  const [expandedIds, setExpandedIds] = useState<Set<number>>(() => new Set());
  const [childrenCache, setChildrenCache] = useState<Map<number, BulkJob[]>>(() => new Map());
  const [childrenLoading, setChildrenLoading] = useState<Set<number>>(() => new Set());
  // Top-bar substring search over any-column value. 200ms debounce so
  // typing does not thrash the memoised filter on every keystroke.
  const [searchInput, setSearchInput] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  useEffect(() => {
    const t = window.setTimeout(() => setSearchQuery(searchInput.trim()), 200);
    return () => window.clearTimeout(t);
  }, [searchInput]);

  // Hydrate tenant lookups so the first fetch already carries the full
  // clientIds + regionIds scope. Fixes George's 2026-09-18 Medical-Prod
  // report: RVW_stpPrintJobsV2 was returning 0 rows because the query
  // called `getPrintJobList(runDate)` with null @ClientIDs + null
  // @Regions. Legacy /home/PrintJobList always sends the operator's
  // checked-client + checked-region sets (printService.js:6). Defaulting
  // to "everything the tenant + user can see" matches legacy on a fresh
  // page-load with no filters touched.
  const lookups = useRouteViewerLookups(runDate);
  const defaultClientIds = useMemo(
    () => lookups.clients.map((c) => c.id).filter((id) => id > 0),
    [lookups.clients],
  );
  const defaultRegionIds = useMemo(
    () => lookups.regions.map((r) => r.id).filter((id) => id > 0),
    [lookups.regions],
  );

  const q = useQuery({
    // Include the lookup array lengths so the query refetches once
    // lookups arrive (initial paint has 0 clients/regions, then the
    // lookup responses land and the query key changes).
    queryKey: ['pm-list', runDate, defaultClientIds.length, defaultRegionIds.length, includeOnDemand],
    queryFn: () => routeViewerService.getPrintJobList(runDate, {
      clientIds: defaultClientIds.length > 0 ? defaultClientIds : undefined,
      regionIds: defaultRegionIds.length > 0 ? defaultRegionIds : undefined,
      includeOnDemand,
    }),
    // Wait until the lookups settle so we don't waste a call with
    // empty arrays that reproduces the exact bug this fix is closing.
    // If the lookups themselves fail (0 rows), fire anyway - the
    // filter arrays fall to undefined and behaviour matches the
    // pre-fix path (which at least surfaces a network error rather
    // than looking indefinitely blocked).
    enabled: !!runDate && !lookups.isLoading,
    staleTime: 10_000,
  });

  const rows = q.data ?? [];

  // Client-side sort. Column-header sort wins when set (mirrors the
  // Home cockpit's ListSort semantics via sortLists.ts helpers).
  // Otherwise fall back to the legacy labelsSortMode 1-4 dropdown:
  //   1 = Job # (default), 2 = Client, 3 = Delivery Date, 4 = Ready Time.
  const sorted = useMemo(() => {
    const copy = rows.slice();
    if (columnSort) {
      const col = COLUMNS.find((c) => c.field === columnSort.field);
      if (col) {
        const mult = columnSort.direction === 'asc' ? 1 : -1;
        copy.sort((a, b) => {
          const av = col.get(a);
          const bv = col.get(b);
          if (typeof av === 'number' && typeof bv === 'number') return (av - bv) * mult;
          return String(av ?? '').localeCompare(String(bv ?? '')) * mult;
        });
        return copy;
      }
    }
    copy.sort((a, b) => {
      switch (sortMode) {
        case 1: return (a.jobNumber ?? '').localeCompare(b.jobNumber ?? '');
        case 2: return (a.clientCode ?? '').localeCompare(b.clientCode ?? '');
        case 3: return (a.bookDate ?? '').localeCompare(b.bookDate ?? '');
        case 4: return (a.bookTime ?? '').localeCompare(b.bookTime ?? '');
      }
    });
    return copy;
  }, [rows, sortMode, columnSort]);

  const visible = useMemo(
    () => (searchQuery ? sorted.filter((r) => matchesSearch(r, searchQuery)) : sorted),
    [sorted, searchQuery],
  );

  const toggle = (id: PrintRowKey) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((v) => v !== id) : [...prev, id]));
  };
  const selectAll = () => setSelectedIds(visible.map(printRowKey));
  // Cancel and Edit qty act on tblBulkJob rows only.
  const selectedBulkIds = selectedIds.filter((k) => !isOnDemandKey(k)).map((k) => decodePrintRowKey(k).bulkJobId);
  const clearAll = () => setSelectedIds([]);

  // Chevron click on a multibox parent row. Toggle-only when the row is
  // already open (cache-preserving collapse). First open fires the child
  // fetch, caches under the parent bulkJobId, and marks the row expanded
  // when the request lands. Failure surfaces via useToast and leaves the
  // row unexpanded so the operator can retry.
  const toggleExpand = async (bulkJobId: number) => {
    if (expandedIds.has(bulkJobId)) {
      setExpandedIds((prev) => {
        const next = new Set(prev);
        next.delete(bulkJobId);
        return next;
      });
      return;
    }
    if (childrenCache.has(bulkJobId)) {
      setExpandedIds((prev) => new Set(prev).add(bulkJobId));
      return;
    }
    setChildrenLoading((prev) => new Set(prev).add(bulkJobId));
    try {
      const children = await routeViewerService.getPrintJobChildren(bulkJobId, runDate);
      setChildrenCache((prev) => {
        const next = new Map(prev);
        next.set(bulkJobId, children);
        return next;
      });
      setExpandedIds((prev) => new Set(prev).add(bulkJobId));
    } catch (e) {
      toast.show(`Load children failed: ${(e as Error).message}`, 'error');
    } finally {
      setChildrenLoading((prev) => {
        const next = new Set(prev);
        next.delete(bulkJobId);
        return next;
      });
    }
  };

  const printSelected = async () => {
    if (selectedIds.length === 0) return;
    setSubmitting(true);
    try {
      // #855: LabelRequest.BulkJobIds is a CSV string (an array never
      // bound) and the response is a PDF, so open it like Print Run does.
      // #880: on-demand rows print by tucJob id (Mode 8) in a second
      // request; bulk rows send the same payload as before.
      const picked = selectedIds.map(decodePrintRowKey);
      for (const payload of buildPrintManagerLabelPayloads(runDate, picked)) {
        const blob = await routeViewerService.printRunLabelsPdf(payload);
        window.open(URL.createObjectURL(blob), '_blank');
      }
      setSelectedIds([]);
    } catch (e) {
      const msg = labelFailureText('Print failed', (e as Error).message);
      toast.show(msg, msg.startsWith('No labels') ? undefined : 'error');
    } finally {
      setSubmitting(false);
    }
  };

  // Bulk cancel selected jobs. Wraps RVW_stpCancelJob per legacy
  // printControl.js jobListMenu Cancel entry. Confirm-gated because
  // cancel is not reversible from this surface (operator has to
  // Activate the job again).
  const cancelSelected = async () => {
    if (selectedBulkIds.length === 0) return;
    if (!(await confirm({
      title: 'Cancel jobs',
      message: `Cancel ${selectedBulkIds.length} job(s)? This voids them and cannot be undone from this surface.`,
      danger: true,
    }))) return;
    setSubmitting(true);
    try {
      await routeViewerService.cancelJobs(selectedBulkIds);
      toast.show(`Cancelled ${selectedBulkIds.length} job(s).`, 'success');
      setSelectedIds([]);
      q.refetch();
    } catch (e) {
      toast.show(`Cancel failed: ${(e as Error).message}`, 'error');
    } finally {
      setSubmitting(false);
    }
  };

  // Save the edited item quantity for a single job. Wraps the
  // WS_stpBulkJob_Update SP downstream via updateJobTextFields (which
  // triggers the item barcode + Amount cascade). Single-job scope
  // since qty edits are per-package.
  const saveEditItems = async () => {
    if (!editItemsFor) return;
    setSubmitting(true);
    try {
      await routeViewerService.updateJobTextFields(editItemsFor.bulkJobId, {
        quantity: editItemsFor.qty,
      });
      toast.show(`Updated item count to ${editItemsFor.qty}.`, 'success');
      setEditItemsFor(null);
      q.refetch();
    } catch (e) {
      toast.show(`Edit items failed: ${(e as Error).message}`, 'error');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Stack gap={0} h="100%" className={classes.c1}>
      <Group gap={8} px="sm" py={6} className={classes.c2}>
        <TextInput
          type="date"
          size="xs"
          label="Date"
          value={runDate}
          onChange={(e) => setRunDate(e.target.value)}
          styles={{ root: { display: 'flex', alignItems: 'center', gap: 4 }, label: { color: 'var(--mantine-color-dimmed)' } }}
        />
        <NativeSelect
          size="xs"
          label="Sort"
          value={String(sortMode)}
          onChange={(e) => { setSortMode(Number(e.target.value) as SortMode); setColumnSort(null); }}
          data={[
            { value: '1', label: 'Job #' },
            { value: '2', label: 'Client' },
            { value: '3', label: 'Delivery Date' },
            { value: '4', label: 'Ready Time' },
          ]}
          styles={{ root: { display: 'flex', alignItems: 'center', gap: 4 }, label: { color: 'var(--mantine-color-dimmed)' } }}
        />
        <TextInput
          size="xs"
          value={searchInput}
          onChange={(e) => setSearchInput(e.target.value)}
          placeholder="Search jobs..."
          aria-label="Search jobs"
        />
        <Checkbox
          size="xs"
          label="Include on-demand"
          checked={includeOnDemand}
          onChange={(e) => {
            setIncludeOnDemand(e.target.checked);
            setSelectedIds((prev) => prev.filter((k) => !isOnDemandKey(k)));
          }}
        />
        <Button variant="neutral" size="sm" onClick={selectAll}>Select all</Button>
        <Button variant="neutral" size="sm" onClick={clearAll} disabled={selectedIds.length === 0}>Clear</Button>
        <Button variant="primary" size="sm" onClick={printSelected} disabled={selectedIds.length === 0 || submitting}>
          {submitting ? 'Printing...' : `Print Labels (${selectedIds.length})`}
        </Button>
        <Button variant="neutral" size="sm" onClick={cancelSelected} disabled={selectedBulkIds.length === 0 || submitting}>
          Cancel ({selectedBulkIds.length})
        </Button>
        <Box ml="auto" fz="xs" className={classes.c3}>
          {q.isLoading ? 'Loading...' : `${visible.length} jobs`}
        </Box>
      </Group>

      <Group gap={6} p={6} align="stretch" wrap="nowrap" flex={1} mih={0} className={classes.c1}>
        <Stack gap={6} miw={0} className={classes.c4}>
          {/* Overview - fixed height (~160px), scrolls internally if
              region list overflows. Below it Print list takes flex-1. */}
          <Box h={160} className={classes.c5}>
            <RvOverviewBox runDate={runDate} />
          </Box>
          <Box flex={1} mih={0} className={classes.c6}>
        <RvBox title="Print list">
          <Table className={classes.c7}>
            <Table.Thead className={classes.c8}>
              <Table.Tr className={classes.c9}>
                <Table.Th className={classes.c10}>
                  <Checkbox
                    size="xs"
                    checked={selectedIds.length > 0 && selectedIds.length === visible.length}
                    onChange={(e) => (e.target.checked ? selectAll() : clearAll())}
                  />
                </Table.Th>
                {/* Chevron column - only meaningful for multibox parent
                    rows, kept empty in the header to match the legacy
                    layout which put the expand icon inline in the Items
                    cell. Given the current 13-column shape it's cleaner
                    as a dedicated leading column so widths don't shift
                    when a chevron appears mid-row. */}
                <Table.Th className={classes.c11}></Table.Th>
                {COLUMNS.map((c) => (
                  <Table.Th
                    key={c.field}
                    onClick={() => { setColumnSort(nextSortDirection(columnSort, c.field)); }}
                    className={`${classes.c13} ${c.align === 'center' ? classes.c12 : ''}`}
                    title="Click to sort. Click again to reverse."
                  >
                    {c.label}{sortIndicator(columnSort, c.field)}
                  </Table.Th>
                ))}
                <Table.Th className={classes.c14}></Table.Th>
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {visible.map((r) => {
                const key = printRowKey(r);
                const isOnDemand = isOnDemandKey(key);
                const selected = selectedIds.includes(key);
                const focused = !isOnDemand && focusedJobId === r.bulkJobId;
                const isMultiBox = r.multiBox === true && !isOnDemand;
                const isExpanded = expandedIds.has(r.bulkJobId);
                const isLoadingChildren = childrenLoading.has(r.bulkJobId);
                const children = childrenCache.get(r.bulkJobId) ?? [];
                return (
                  <Fragment key={key}>
                    <Table.Tr
                      onClick={() => { toggle(key); if (!isOnDemand) setFocusedJobId(r.bulkJobId); }}
                      className={`${classes.c17} ${
                        focused ? classes.c15 : selected ? classes.c15 : classes.c16
                      }`}
                    >
                      <Table.Td className={classes.c18}>
                        <Checkbox
                          size="xs"
                          checked={selected}
                          onChange={() => toggle(key)}
                          onClick={(e) => e.stopPropagation()}
                        />
                      </Table.Td>
                      <Table.Td className={classes.c19}>
                        {isMultiBox && (
                          <button
                            type="button"
                            onClick={(e) => { e.stopPropagation(); void toggleExpand(r.bulkJobId); }}
                            className={classes.c20}
                            aria-label={isExpanded ? 'Collapse multi-box' : 'Expand multi-box'}
                            aria-expanded={isExpanded}
                            title={isExpanded ? 'Collapse children' : 'Expand children'}
                            disabled={isLoadingChildren}
                          >
                            <Icon lucide={ChevronRight} size={14} className={`${classes.c22} ${isExpanded ? classes.c21 : ''}`} />
                          </button>
                        )}
                      </Table.Td>
                      {COLUMNS.map((c) => {
                        const raw = c.get(r);
                        const display =
                          c.field === 'bookDate'
                            ? tenantDateFromSpString(r.bookDate, user.isUsTenant) || '-'
                            : c.field === 'bookTime'
                              ? tenantTimeFromSpString(r.bookTime, user.isUsTenant) || '-'
                              : (raw == null || raw === '' ? '-' : String(raw));
                        return (
                          <Table.Td
                            key={c.field}
                            className={`${classes.c18} ${c.className ?? ''} ${c.align === 'center' ? classes.c12 : ''}`}
                            title={raw != null && raw !== '' ? String(raw) : undefined}
                          >
                            {display}
                          </Table.Td>
                        );
                      })}
                      <Table.Td className={classes.c18}>
                        {!isOnDemand && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setEditItemsFor({ bulkJobId: r.bulkJobId, qty: r.qty ?? 1 });
                            }}
                            className={classes.c23}
                          >
                            Edit qty
                          </button>
                        )}
                      </Table.Td>
                    </Table.Tr>
                    {/* Every child carries the parent's bulkJobId (one row per
                        tblBulkJobItems item), so key on the item barcode plus
                        the index to stay unique. */}
                    {isExpanded && children.map((child, childIdx) => (
                      <Table.Tr
                        key={`c-${r.bulkJobId}-${child.jobNumber ?? ''}-${childIdx}`}
                        data-child-of={r.bulkJobId}
                        onClick={() => setFocusedJobId(child.bulkJobId)}
                        className={classes.c24}
                      >
                        <Table.Td className={classes.c18}></Table.Td>
                        <Table.Td className={classes.c25}></Table.Td>
                        {COLUMNS.map((c, idx) => {
                          const raw = c.get(child);
                          const display =
                            c.field === 'bookDate'
                              ? tenantDateFromSpString(child.bookDate, user.isUsTenant) || '-'
                              : c.field === 'bookTime'
                                ? tenantTimeFromSpString(child.bookTime, user.isUsTenant) || '-'
                                : (raw == null || raw === '' ? '-' : String(raw));
                          return (
                            <Table.Td
                              key={c.field}
                              className={`${classes.c18} ${c.className ?? ''} ${c.align === 'center' ? classes.c12 : ''} ${idx === 0 ? classes.c26 : ''}`}
                              title={raw != null && raw !== '' ? String(raw) : undefined}
                            >
                              {display}
                            </Table.Td>
                          );
                        })}
                        <Table.Td className={classes.c18}></Table.Td>
                      </Table.Tr>
                    ))}
                  </Fragment>
                );
              })}
              {visible.length === 0 && !q.isLoading && (
                <Table.Tr>
                  <Table.Td className={classes.c27} colSpan={COLUMNS.length + 3}>
                    No print-eligible jobs for this date.
                  </Table.Td>
                </Table.Tr>
              )}
            </Table.Tbody>
          </Table>
        </RvBox>
          </Box>
        </Stack>

        {/* Right column - JobDetail on top, ScanDetail below. Matches
            legacy `print/tpls/jobDetail.tpl` + `scanList.tpl` right-pane
            layout. Operator drills into a print row to see the full job
            record + scan history without leaving the Print Manager. */}
        <Stack gap={6} miw={0} className={classes.c28}>
          <Box flex={1} mih={0} className={classes.c29}>
            <RvJobDetail
              bulkJobId={siblingOverride?.bulkJobId ?? focusedJobId}
              initialJob={siblingOverride?.job ?? null}
              onPickSibling={(sib) => {
                // Render the sibling payload (legacy printControl.js:982-990).
                // Legacy also copied the row's bulkJobID onto it for its
                // print actions; this panel has none, and RvJobDetail saves
                // inline edits by job.bulkJobId, so the sibling keeps its own.
                // The focused row's own tab goes back to the row.
                setSiblingOverride(focusedJobId != null && sib.bulkJobId === focusedJobId ? null : sib);
              }}
            />
          </Box>
          <Box h={256} className={classes.c6}>
            <RvScanDetailBox selectedJobId={focusedJobId} />
          </Box>
        </Stack>
      </Group>

      <Modal
        open={!!editItemsFor}
        onClose={() => setEditItemsFor(null)}
        title="Edit item quantity"
        size="sm"
        footer={
          <Group gap={8} align="stretch" justify="flex-end" wrap="nowrap">
            <Button variant="neutral" size="sm" onClick={() => setEditItemsFor(null)} disabled={submitting}>
              Cancel
            </Button>
            <Button variant="primary" size="sm" onClick={saveEditItems} disabled={submitting}>
              {submitting ? 'Saving...' : 'Save'}
            </Button>
          </Group>
        }
      >
        {editItemsFor && (
          <>
            <Text component="p" fz="xs" mb="sm" className={classes.c3}>
              Bulk job #{editItemsFor.bulkJobId}. Changing qty regenerates item barcodes and
              recalculates the price via WS_stpBulkJob_Update downstream.
            </Text>
            <TextInput
              type="number"
              size="sm"
              label="Qty"
              min={1}
              value={editItemsFor.qty}
              onChange={(e) => setEditItemsFor({ ...editItemsFor, qty: Math.max(1, Number(e.target.value) || 1) })}
              styles={{ root: { display: 'flex', alignItems: 'center', gap: 8 }, wrapper: { flex: 1 }, label: { width: 64, color: 'var(--mantine-color-dimmed)' } }}
            />
          </>
        )}
      </Modal>

    </Stack>
  );
}
