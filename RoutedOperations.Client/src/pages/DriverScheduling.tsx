// Driver Scheduling page - the operator-facing surface for the
// CourierManager scheduler port. Sits adjacent to Schedules in the
// sidebar (`/driver-scheduling`).
//
// Composition (adapted from Configurator `pages/np/Scheduling.tsx`
// shell but rebuilt with RoutedOperations common components):
//
//   Top bar        : date picker + New Schedule + Copy + Refresh
//   Left panel     : Locations (tabs) + Schedule cards grid
//   Middle panel   : Selected schedule detail
//                    - Time slots row (Add / Delete / assign)
//                    - Courier responses table (Pending / Available /
//                      Unavailable tabs, availability toggle)
//   Modals         : New Schedule / Copy / Add Time Slot / Confirm
//
// Every write goes through driverSchedulingService and invalidates the
// React Query cache via useInvalidateDriverScheduling so the UI
// refetches without operator intervention.

import { useEffect, useMemo, useState } from 'react';
import { tenantTodayYmd } from '../lib/tenantDate';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { useConfirm } from '../context/ConfirmContext';
import {
  driverSchedulingService,
  type CourierBySchedule,
  type Schedule,
  type ScheduleSummary,
  type TimeSlotVehicle,
} from '../services/driverSchedulingService';
import {
  useDriverSchedulingCouriers,
  useDriverSchedulingLocations,
  useDriverSchedulingNotifications,
  useDriverSchedulingSummaries,
  useDriverSchedulingVehicleTypes,
  useInvalidateDriverScheduling,
} from '../hooks/queries/useDriverScheduling';
import { Button } from '../components/common/Button';
import { Panel } from '../components/common/Panel';
import { Modal } from '../components/common/Modal';
import { MultiSelect } from '../components/common/MultiSelect';
import { Button as MantineButton, Checkbox, NativeSelect, TextInput, Stack, Group, Text, Box, SimpleGrid, Table } from '@mantine/core';
import styles from './DriverScheduling.module.css';
import { NoData } from '../components/common/no-data';
export default function DriverScheduling() {
  const user = useAuth();
  const toast = useToast();
  const askConfirm = useConfirm();
  const invalidate = useInvalidateDriverScheduling();

  const initialDate = useMemo(
    () => tenantTodayYmd({ isUsTenant: user.isUsTenant, timeZone: user.timeZone }),
    [user.isUsTenant, user.timeZone],
  );
  const [bookDate, setBookDate] = useState(initialDate);
  const [selectedLocation, setSelectedLocation] = useState<string | null>(null);
  const [selectedScheduleId, setSelectedScheduleId] = useState<number | null>(null);
  const [responseTab, setResponseTab] = useState<'pending' | 'available' | 'unavailable'>('pending');

  const [newScheduleOpen, setNewScheduleOpen] = useState(false);
  const [copyOpen, setCopyOpen] = useState(false);
  const [notifyPickerOpen, setNotifyPickerOpen] = useState(false);
  const [addTimeSlotOpen, setAddTimeSlotOpen] = useState(false);
  /** When set, the AssignSlotModal opens with this courier response
   *  targeted. The modal fetches the available time slots for the
   *  containing schedule's location + date and lets the operator pick
   *  one (or 'Reserve' to unassign). */
  const [assigningResponse, setAssigningResponse] = useState<CourierBySchedule | null>(null);
  /** When set, EditTimeSlotModal opens for the picked slot. Matches
   *  legacy schedulerControl.js `showTimeSlotUpdate` -> `updateTimeSlot`
   *  flow so operators can reschedule a slot without deleting +
   *  recreating (SMS goes to every assigned courier via the service). */
  const [editingTimeSlot, setEditingTimeSlot] = useState<TimeSlotVehicle | null>(null);

  const summariesQuery = useDriverSchedulingSummaries(bookDate);
  const summaries = summariesQuery.data ?? [];

  // Clear location/schedule selection when the operator picks a new
  // date. Without this, a stale `selectedLocation` from the previous
  // date would prevent the auto-pick-first-location fallback from
  // running when the new date has a different set of locations, and a
  // stale `selectedScheduleId` would keep the courier panel loading a
  // schedule that isn't visible on the new date.
  useEffect(() => {
    setSelectedLocation(null);
    setSelectedScheduleId(null);
  }, [bookDate]);

  // "Notify all pending" - reads GET /notifications (which returns
  // every un-notified schedule from today onwards, tenant-wide) and
  // fires a single POST /send-notifications with the full id list.
  const notificationsQuery = useDriverSchedulingNotifications();
  const pendingNotifications = notificationsQuery.data ?? [];

  // Auto-pick first location when the summaries land and the operator
  // has not explicitly picked one yet.
  const effectiveLocation = selectedLocation ?? summaries[0]?.location ?? null;
  const currentLocationSummary = summaries.find((s) => s.location === effectiveLocation) ?? null;

  const couriersQuery = useDriverSchedulingCouriers(selectedScheduleId);
  const couriers: CourierBySchedule[] = couriersQuery.data ?? [];

  const filteredCouriers = couriers.filter((c) => {
    const s = c.scheduleResponse;
    if (responseTab === 'pending') return s == null;
    if (responseTab === 'available') return s?.statusId === 1;
    if (responseTab === 'unavailable') return s?.statusId === 3;
    return true;
  });

  const doDelete = async (s: ScheduleSummary) => {
    const ok = await askConfirm({
      title: 'Delete schedule?',
      message: `Delete "${s.name}" on ${s.location}? This clears every response attached to it.`,
      confirmLabel: 'Delete',
      danger: true,
    });
    if (!ok) return;
    try {
      await driverSchedulingService.deleteSchedule(s.id);
      toast.show('Schedule deleted', 'success');
      if (selectedScheduleId === s.id) setSelectedScheduleId(null);
      invalidate();
    } catch (e) { toast.show((e as Error).message, 'error'); }
  };

  const doNotify = async (s: ScheduleSummary) => {
    try {
      await driverSchedulingService.sendNotifications([s.id]);
      toast.show(`Notifications sent for "${s.name}"`, 'success');
      invalidate();
    } catch (e) { toast.show((e as Error).message, 'error'); }
  };

  const doRemind = async (s: ScheduleSummary) => {
    // Matches legacy CourierManager schedulerControl.js confirmation
    // step: reminders re-SMS every Available courier. A misclick sends
    // a batch of texts that can't be recalled, so require an explicit
    // confirm every time.
    const ok = await askConfirm({
      title: 'Send reminders?',
      message: `Send reminder SMS to every Available courier on "${s.name}"? This will re-notify anyone who has already confirmed. Cannot be undone.`,
      confirmLabel: 'Send reminders',
    });
    if (!ok) return;
    try {
      await driverSchedulingService.sendReminders(s.id);
      toast.show(`Reminders sent for "${s.name}"`, 'success');
      invalidate();
    } catch (e) { toast.show((e as Error).message, 'error'); }
  };

  const doDeleteTimeSlot = async (slot: TimeSlotVehicle) => {
    const ok = await askConfirm({
      title: 'Delete time slot?',
      message: `Remove ${formatTime(slot.bookDateTime)} at ${slot.location}? Assigned couriers fall back to reserve.`,
      confirmLabel: 'Delete',
      danger: true,
    });
    if (!ok) return;
    try {
      await driverSchedulingService.deleteTimeSlot(slot.id);
      toast.show('Time slot deleted', 'success');
      invalidate();
    } catch (e) { toast.show((e as Error).message, 'error'); }
  };

  const toggleAvailability = async (row: CourierBySchedule, nextStatus: 1 | 3) => {
    if (!row.scheduleResponse) {
      toast.show('Response record does not exist yet - courier has not been notified.', 'error');
      return;
    }
    try {
      await driverSchedulingService.updateResponseStatuses([row.scheduleResponse.id], nextStatus);
      toast.show('Response updated', 'success');
      invalidate();
    } catch (e) { toast.show((e as Error).message, 'error'); }
  };

  // Legacy CourierManager had a full "Notify" modal that showed every
  // pending schedule as a removable row - operators could take some
  // out of the batch before firing. Port had regressed to a single
  // "Notify all" button. Restored via NotifyPendingModal below.
  const openBulkNotify = () => {
    if (pendingNotifications.length === 0) {
      toast.show('No pending schedules to notify.', 'error');
      return;
    }
    setNotifyPickerOpen(true);
  };

  const submitBulkNotify = async (ids: number[]) => {
    if (ids.length === 0) {
      toast.show('Select at least one schedule to notify.', 'error');
      return;
    }
    try {
      await driverSchedulingService.sendNotifications(ids);
      toast.show(`Notifications sent for ${ids.length} schedule${ids.length === 1 ? '' : 's'}.`, 'success');
      invalidate();
      setNotifyPickerOpen(false);
    } catch (e) { toast.show((e as Error).message, 'error'); }
  };

  return (
    <Stack gap={0} h="100%" className={styles.s1}>
      {/* Top bar */}
      <Group gap={8} wrap="nowrap" px="sm" py={8} className={styles.s2}>
        <label className={styles.s3}>
          <span>Date</span>
          <TextInput type="date" value={bookDate} onChange={(e) => setBookDate(e.target.value)} size="xs" />
        </label>
        <Button variant="primary" size="sm" onClick={() => setNewScheduleOpen(true)}>+ New Schedule</Button>
        <Button variant="neutral" size="sm" onClick={() => setCopyOpen(true)}>Copy</Button>
        <Button
          variant="neutral"
          size="sm"
          onClick={openBulkNotify}
          disabled={pendingNotifications.length === 0}
          title={pendingNotifications.length === 0
            ? 'No pending-notification schedules'
            : `Review ${pendingNotifications.length} pending schedule${pendingNotifications.length === 1 ? '' : 's'} before sending`}
        >
          Notify pending ({pendingNotifications.length})
        </Button>
        <Button variant="neutral" size="sm" onClick={() => summariesQuery.refetch()}>
          {summariesQuery.isFetching ? 'Refreshing...' : 'Refresh'}
        </Button>
        <Text component="span" ml="auto" fz="xs" className={styles.s4}>
          {summariesQuery.isLoading ? 'Loading...' : `${summaries.length} location${summaries.length === 1 ? '' : 's'}`}
        </Text>
      </Group>

      <Group gap={0} align="stretch" wrap="nowrap" flex={1} mih={0} className={styles.s1}>
        {/* Left: locations + schedule cards */}
        <Box w="50%" className={styles.s5}>
          {/* Location tabs */}
          <Group gap={4} align="stretch" px="sm" py={8} className={styles.s6}>
            {summaries.length === 0 && !summariesQuery.isLoading && (
              <NoData title="No schedules for this date" message="Select New Schedule to create one." />
            )}
            {summaries.map((s) => (
              <button
                key={s.location}
                type="button"
                onClick={() => { setSelectedLocation(s.location); setSelectedScheduleId(null); }}
                className={`${styles.chip} ${s.location === effectiveLocation ? styles.chipActive : styles.chipIdle}`}
              >
                {s.location} <Text component="span" className={styles.s4}>({s.totalAvailable}/{s.totalCouriers})</Text>
              </button>
            ))}
          </Group>

          {/* Schedule cards for the selected location */}
          <SimpleGrid cols={{ base: 1, sm: 2 }} spacing={8} p="sm">
            {currentLocationSummary?.scheduleSummaries.map((s) => {
              const isSelected = selectedScheduleId === s.id;
              return (
                <div
                  key={s.id}
                  onClick={() => setSelectedScheduleId(s.id)}
                  className={`${styles.card} ${isSelected ? styles.cardSelected : styles.cardIdle}`}
                >
                  <Group gap={8} align="flex-start" justify="space-between" wrap="nowrap">
                    <div>
                      <Box fw={500} fz="sm">{s.name}</Box>
                      <Box fz="xs" className={styles.s4}>
                        {formatTimeSpan(s.startTime)} - {formatTimeSpan(s.endTime)}
                      </Box>
                    </div>
                    <Box ta="right">
                      <Box fz="lg" fw={600}>{s.available}/{s.wanted}</Box>
                      <Box className={styles.s7}>avail/wanted</Box>
                    </Box>
                  </Group>
                  {s.vehicleSummaries.length > 0 && (
                    <Group gap={4} align="stretch" mt={8}>
                      {s.vehicleSummaries.map((v) => (
                        <Text
                          key={v.vehicle}
                          component="span" display="inline-block" px={6} py={2} bdrs="sm" className={styles.s8}
                        >
                          {v.vehicle}: {v.available}/{v.total}
                        </Text>
                      ))}
                    </Group>
                  )}
                  <Group gap={4} align="stretch" mt={8} className={styles.s9}>
                    {s.notificationSent == null ? (
                      <button
                        type="button"
                        onClick={(e) => { e.stopPropagation(); void doNotify(s); }}
                        className={styles.s10}
                      >
                        Send notifications
                      </button>
                    ) : (
                      <>
                        <Text component="span" px={8} py={2} bdrs="sm" className={styles.s11}>
                          Notified {formatDate(s.notificationSent)}
                        </Text>
                        <button
                          type="button"
                          onClick={(e) => { e.stopPropagation(); void doRemind(s); }}
                          className={styles.s10}
                        >
                          Send reminders
                        </button>
                      </>
                    )}
                    {s.notificationSent == null && (
                      <button
                        type="button"
                        onClick={(e) => { e.stopPropagation(); void doDelete(s); }}
                        className={styles.s12}
                      >
                        Delete
                      </button>
                    )}
                  </Group>
                </div>
              );
            })}
          </SimpleGrid>
        </Box>

        {/* Right: time slots + courier responses */}
        <Box flex={1} className={styles.s13}>
          <Panel
            title={currentLocationSummary ? `Time slots - ${currentLocationSummary.location}` : 'Time slots'}
            actions={
              <Button
                variant="primary"
                size="sm"
                onClick={() => setAddTimeSlotOpen(true)}
                disabled={!effectiveLocation}
              >
                + Add
              </Button>
            }
          >
            <Group gap={4} align="stretch" p={8}>
              {(currentLocationSummary?.timeSlots ?? []).length === 0 && (
                <Text component="span" fz="xs" p={8} className={styles.s4}>No time slots for this location.</Text>
              )}
              {(currentLocationSummary?.timeSlots ?? []).map((t) => (
                <Group key={t.id} gap={8} wrap="nowrap" bd="1px solid var(--dd-outline-variant)" bdrs="sm" px={8} py={4} fz="xs" >
                  <Text component="span" className={styles.s14}>{formatTime(t.bookDateTime)}</Text>
                  {t.wanted != null && <Text component="span" className={styles.s4}>wanted {t.wanted}</Text>}
                  {t.vehicleTypes.length > 0 && (
                    <Text component="span" className={styles.s4}>{t.vehicleTypes.join(', ')}</Text>
                  )}
                  <button
                    type="button"
                    onClick={() => setEditingTimeSlot(t)}
                    className={styles.s15}
                    title="Edit time slot (reschedule + notify)"
                  >
                    Edit
                  </button>
                  <button
                    type="button"
                    onClick={() => void doDeleteTimeSlot(t)}
                    className={styles.s16}
                    title="Delete time slot"
                  >
                    ×
                  </button>
                </Group>
              ))}
            </Group>
          </Panel>

          <Panel
            title={selectedScheduleId
              ? `Courier responses - ${currentLocationSummary?.scheduleSummaries.find((s) => s.id === selectedScheduleId)?.name ?? ''}`
              : 'Courier responses (select a schedule)'}
          >
            <Group gap={4} align="stretch" wrap="nowrap" px="sm" pt={8}>
              {(['pending', 'available', 'unavailable'] as const).map((k) => {
                const count = couriers.filter((c) => {
                  const s = c.scheduleResponse;
                  if (k === 'pending') return s == null;
                  if (k === 'available') return s?.statusId === 1;
                  return s?.statusId === 3;
                }).length;
                return (
                  <button
                    key={k}
                    type="button"
                    onClick={() => setResponseTab(k)}
                    className={`${styles.tab} ${responseTab === k ? styles.tabActive : styles.tabIdle}`}
                  >
                    {k.charAt(0).toUpperCase() + k.slice(1)} ({count})
                  </button>
                );
              })}
            </Group>
            <Table className={styles.s17}>
              <Table.Thead className={styles.s2}>
                <Table.Tr className={styles.s18}>
                  <Table.Th className={styles.s19}>Code</Table.Th>
                  <Table.Th className={styles.s19}>Name</Table.Th>
                  <Table.Th className={styles.s19}>Vehicle</Table.Th>
                  <Table.Th className={styles.s19}>Time Slot</Table.Th>
                  <Table.Th className={styles.s19}>Actions</Table.Th>
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {filteredCouriers.length === 0 && (
                  <Table.Tr>
                    <Table.Td colSpan={5} className={styles.s20}>
                      {selectedScheduleId ? 'No couriers in this bucket.' : 'Select a schedule to view its couriers.'}
                    </Table.Td>
                  </Table.Tr>
                )}
                {filteredCouriers.map((row) => (
                  <Table.Tr key={row.courier.id} className={styles.s21}>
                    <Table.Td className={styles.s22}>{row.courier.code ?? '-'}</Table.Td>
                    <Table.Td className={styles.s19}>{[row.courier.firstName, row.courier.surname].filter(Boolean).join(' ') || '-'}</Table.Td>
                    <Table.Td className={styles.s19}>{row.courier.vehicleType ?? '-'}</Table.Td>
                    <Table.Td className={styles.s19}>
                      {row.scheduleResponse?.timeSlot
                        ? formatTime(row.scheduleResponse.timeSlot.bookDateTime)
                        : row.scheduleResponse?.statusId === 1 ? 'Reserve' : '-'}
                    </Table.Td>
                    <Table.Td className={styles.s23}>
                      {responseTab !== 'available' && (
                        <MantineButton
                          type="button"
                          variant="light"
                          color="green"
                          size="compact-xs"
                          onClick={() => void toggleAvailability(row, 1)}
                        >
                          Available
                        </MantineButton>
                      )}
                      {responseTab !== 'unavailable' && (
                        <MantineButton
                          type="button"
                          variant="light"
                          color="red"
                          size="compact-xs"
                          onClick={() => void toggleAvailability(row, 3)}
                        >
                          Unavailable
                        </MantineButton>
                      )}
                      {/* Assign-slot picker: only meaningful when the
                          courier is already Available (StatusId=1).
                          Opens a modal grid of the day's slots for
                          this schedule's location. Endpoint:
                          POST /responses/{id}/time-slot. */}
                      {row.scheduleResponse?.statusId === 1 && (
                        <MantineButton
                          type="button"
                          variant="light"
                          color="brand"
                          size="compact-xs"
                          onClick={() => setAssigningResponse(row)}
                          title="Assign to a time slot or move to reserve"
                        >
                          {row.scheduleResponse?.timeSlot ? 'Reassign' : 'Assign'}
                        </MantineButton>
                      )}
                    </Table.Td>
                  </Table.Tr>
                ))}
              </Table.Tbody>
            </Table>
          </Panel>
        </Box>
      </Group>

      {/* Modals */}
      {newScheduleOpen && (
        <NewScheduleModal
          bookDate={bookDate}
          onClose={() => setNewScheduleOpen(false)}
          onCreated={() => { setNewScheduleOpen(false); invalidate(); toast.show('Schedule created', 'success'); }}
        />
      )}
      {copyOpen && (
        <CopyModal
          bookDate={bookDate}
          onClose={() => setCopyOpen(false)}
          onCopied={() => { setCopyOpen(false); invalidate(); toast.show('Schedules copied', 'success'); }}
        />
      )}
      {notifyPickerOpen && (
        <NotifyPendingModal
          pending={pendingNotifications}
          onClose={() => setNotifyPickerOpen(false)}
          onSubmit={(ids) => void submitBulkNotify(ids)}
        />
      )}
      {addTimeSlotOpen && effectiveLocation && (
        <AddTimeSlotModal
          bookDate={bookDate}
          location={effectiveLocation}
          onClose={() => setAddTimeSlotOpen(false)}
          onCreated={() => { setAddTimeSlotOpen(false); invalidate(); toast.show('Time slot added', 'success'); }}
        />
      )}
      {assigningResponse && currentLocationSummary && (
        <AssignSlotModal
          response={assigningResponse}
          availableSlots={currentLocationSummary.timeSlots}
          onClose={() => setAssigningResponse(null)}
          onAssigned={() => { setAssigningResponse(null); invalidate(); toast.show('Time slot updated', 'success'); }}
        />
      )}
      {editingTimeSlot && (
        <EditTimeSlotModal
          bookDate={bookDate}
          slot={editingTimeSlot}
          onClose={() => setEditingTimeSlot(null)}
          onSaved={() => { setEditingTimeSlot(null); invalidate(); toast.show('Time slot updated - assigned couriers notified', 'success'); }}
        />
      )}
    </Stack>
  );
}

// ─── Modals ─────────────────────────────────────────────────────────

function NewScheduleModal({
  bookDate, onClose, onCreated,
}: {
  bookDate: string;
  onClose: () => void;
  onCreated: () => void;
}) {
  const toast = useToast();
  // Locations come from /api/driver-scheduling/locations - every
  // active bulk region. Legacy CourierManager had the same shape;
  // port had regressed to auto-completing from the current day's
  // summaries, which meant a fresh date with no schedules yet had an
  // empty datalist.
  const locationsQuery = useDriverSchedulingLocations();
  const locations = locationsQuery.data ?? [];
  const [location, setLocation] = useState('');
  const [name, setName] = useState('');
  const [startTime, setStartTime] = useState('08:00');
  const [endTime, setEndTime] = useState('17:00');
  const [wanted, setWanted] = useState(5);
  const [submitting, setSubmitting] = useState(false);

  const submit = async () => {
    // Field-level validations lifted from the legacy AngularJS
    // schedulerControl.js so operators get feedback before hitting
    // the server. Matches CourierManager UX byte-for-byte.
    if (!location.trim() || !name.trim()) {
      toast.show('Location and name are required.', 'error');
      return;
    }
    if (startTime >= endTime) {
      toast.show('Start time must be before end time.', 'error');
      return;
    }
    if (!Number.isFinite(wanted) || wanted < 1) {
      toast.show('Wanted (headcount) must be at least 1.', 'error');
      return;
    }
    setSubmitting(true);
    try {
      await driverSchedulingService.createSchedules([{
        bookDate, location: location.trim(), name: name.trim(),
        startTime: `${startTime}:00`, endTime: `${endTime}:00`, wanted,
      }]);
      onCreated();
    } catch (e) { toast.show((e as Error).message, 'error'); }
    finally { setSubmitting(false); }
  };

  return (
    <Modal open onClose={onClose} title="New Schedule" size="md" loading={submitting}
      footer={
        <Group gap={8} align="stretch" justify="flex-end" wrap="nowrap">
          <Button variant="neutral" size="sm" onClick={onClose} disabled={submitting}>Cancel</Button>
          <Button variant="primary" size="sm" onClick={submit} disabled={submitting}>Create</Button>
        </Group>
      }
    >
      <SimpleGrid cols={1} spacing="sm" p="md" fz="xs">
        <label className={styles.s24}>
          <span>Location</span>
          <NativeSelect value={location} onChange={(e) => setLocation(e.target.value)} disabled={locationsQuery.isLoading} size="sm">
            <option value="">{locationsQuery.isLoading ? 'Loading...' : 'Select a location...'}</option>
            {locations.map((l) => <option key={l.id} value={l.name}>{l.name}</option>)}
          </NativeSelect>
        </label>
        <label className={styles.s24}>
          <span>Name</span>
          <TextInput value={name} onChange={(e) => setName(e.target.value)} size="sm" />
        </label>
        <SimpleGrid cols={2} spacing={8}>
          <label className={styles.s24}>
            <span>Start</span>
            <TextInput type="time" value={startTime} onChange={(e) => setStartTime(e.target.value)} size="sm" />
          </label>
          <label className={styles.s24}>
            <span>End</span>
            <TextInput type="time" value={endTime} onChange={(e) => setEndTime(e.target.value)} size="sm" />
          </label>
        </SimpleGrid>
        <label className={styles.s24}>
          <span>Wanted (target headcount)</span>
          <TextInput type="number" min={1} value={wanted} onChange={(e) => setWanted(parseInt(e.target.value) || 1)} size="sm" />
        </label>
        <Box className={styles.s25}>
          Book date: {bookDate} - use the top-bar date picker to change.
        </Box>
      </SimpleGrid>
    </Modal>
  );
}

function NotifyPendingModal({
  pending, onClose, onSubmit,
}: {
  pending: Schedule[];
  onClose: () => void;
  onSubmit: (ids: number[]) => void;
}) {
  // Legacy CourierManager showed every un-notified schedule in a table
  // with a "remove from batch" affordance so operators could hold back
  // a schedule they weren't ready to send yet. This modal restores
  // that: start with everything selected, click × to remove specific
  // rows, then submit only what's left.
  const [selectedIds, setSelectedIds] = useState<Set<number>>(() => new Set(pending.map((p) => p.id)));

  const rows = pending.slice().sort((a, b) => {
    if (a.bookDate !== b.bookDate) return a.bookDate < b.bookDate ? -1 : 1;
    if (a.location !== b.location) return a.location < b.location ? -1 : 1;
    return a.name < b.name ? -1 : 1;
  });

  const toggle = (id: number) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  };

  const selectedCount = selectedIds.size;

  return (
    <Modal open onClose={onClose} title="Notify pending schedules" size="lg"
      footer={
        <Group gap={8} justify="space-between" wrap="nowrap">
          <Text component="span" className={styles.s25}>
            {selectedCount} of {rows.length} selected. Each courier in the target regions receives an SMS.
          </Text>
          <Group gap={8} align="stretch" wrap="nowrap">
            <Button variant="neutral" size="sm" onClick={onClose}>Cancel</Button>
            <Button
              variant="primary"
              size="sm"
              onClick={() => onSubmit(Array.from(selectedIds))}
              disabled={selectedCount === 0}
            >
              Send ({selectedCount})
            </Button>
          </Group>
        </Group>
      }
    >
      <Box p="md" fz="xs">
        {rows.length === 0 && (
          <NoData title="No pending schedules" message="Schedules waiting for approval appear here." />
        )}
        {rows.length > 0 && (
          <Table className={styles.s26}>
            <Table.Thead className={styles.s27}>
              <Table.Tr>
                <Table.Th className={styles.s28}></Table.Th>
                <Table.Th className={styles.s19}>Date</Table.Th>
                <Table.Th className={styles.s19}>Location</Table.Th>
                <Table.Th className={styles.s19}>Name</Table.Th>
                <Table.Th className={styles.s19}>Window</Table.Th>
                <Table.Th className={styles.s29}>Wanted</Table.Th>
                <Table.Th className={styles.s28}></Table.Th>
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {rows.map((s) => {
                const included = selectedIds.has(s.id);
                return (
                  <Table.Tr key={s.id} className={`${styles.batchRow} ${included ? '' : styles.batchRowOff}`}>
                    <Table.Td className={styles.s19}>
                      <Checkbox checked={included} onChange={() => toggle(s.id)} size="xs" />
                    </Table.Td>
                    <Table.Td className={styles.s22}>{s.bookDate.slice(0, 10)}</Table.Td>
                    <Table.Td className={styles.s19}>{s.location}</Table.Td>
                    <Table.Td className={styles.s19}>{s.name}</Table.Td>
                    <Table.Td className={styles.s30}>{s.startTime.slice(0, 5)} - {s.endTime.slice(0, 5)}</Table.Td>
                    <Table.Td className={styles.s29}>{s.wanted}</Table.Td>
                    <Table.Td className={styles.s19}>
                      <button
                        type="button"
                        onClick={() => toggle(s.id)}
                        className={styles.s31}
                        title={included ? 'Remove from batch' : 'Add back to batch'}
                      >
                        {included ? '×' : '+'}
                      </button>
                    </Table.Td>
                  </Table.Tr>
                );
              })}
            </Table.Tbody>
          </Table>
        )}
      </Box>
    </Modal>
  );
}

function CopyModal({
  bookDate, onClose, onCopied,
}: {
  bookDate: string;
  onClose: () => void;
  onCopied: () => void;
}) {
  const toast = useToast();
  const [destinationDate, setDestinationDate] = useState('');
  const [locationsInput, setLocationsInput] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const submit = async () => {
    if (!destinationDate || !locationsInput.trim()) {
      toast.show('Destination date + at least one location are required.', 'error');
      return;
    }
    setSubmitting(true);
    try {
      await driverSchedulingService.copySchedules({
        sourceDate: bookDate,
        destinationDate,
        locations: locationsInput.split(',').map((s) => s.trim()).filter(Boolean),
      });
      onCopied();
    } catch (e) { toast.show((e as Error).message, 'error'); }
    finally { setSubmitting(false); }
  };

  return (
    <Modal open onClose={onClose} title="Copy Schedules" size="md" loading={submitting}
      footer={
        <Group gap={8} align="stretch" justify="flex-end" wrap="nowrap">
          <Button variant="neutral" size="sm" onClick={onClose} disabled={submitting}>Cancel</Button>
          <Button variant="primary" size="sm" onClick={submit} disabled={submitting}>Copy</Button>
        </Group>
      }
    >
      <SimpleGrid cols={1} spacing="sm" p="md" fz="xs">
        <Box className={styles.s25}>Source date: {bookDate}</Box>
        <label className={styles.s24}>
          <span>Destination date</span>
          <TextInput type="date" value={destinationDate} onChange={(e) => setDestinationDate(e.target.value)} size="sm" />
        </label>
        <label className={styles.s24}>
          <span>Locations (comma-separated)</span>
          <TextInput value={locationsInput} onChange={(e) => setLocationsInput(e.target.value)} placeholder="Auckland, Christchurch" size="sm" />
        </label>
      </SimpleGrid>
    </Modal>
  );
}

function EditTimeSlotModal({
  bookDate, slot, onClose, onSaved,
}: {
  bookDate: string;
  slot: TimeSlotVehicle;
  onClose: () => void;
  onSaved: () => void;
}) {
  const toast = useToast();
  // Seed with the slot's current time in HH:mm form. Same date the
  // parent page is currently on - moving to another date is out of
  // scope for the edit modal (operator can delete + re-add if they
  // want to shift dates).
  const [time, setTime] = useState<string>(() => formatTime(slot.bookDateTime));
  const [wanted, setWanted] = useState<number | ''>(slot.wanted ?? '');
  const [submitting, setSubmitting] = useState(false);

  const submit = async () => {
    setSubmitting(true);
    try {
      await driverSchedulingService.updateTimeSlot(slot.id, {
        bookDateTime: `${bookDate}T${time}:00`,
        wanted: wanted === '' ? null : Number(wanted),
      });
      onSaved();
    } catch (e) { toast.show((e as Error).message, 'error'); }
    finally { setSubmitting(false); }
  };

  return (
    <Modal
      open
      onClose={onClose}
      title={`Edit Time Slot - ${slot.location}`}
      size="md"
      loading={submitting}
      footer={
        <Group gap={8} align="stretch" justify="flex-end" wrap="nowrap">
          <Button variant="neutral" size="sm" onClick={onClose} disabled={submitting}>Cancel</Button>
          <Button variant="primary" size="sm" onClick={submit} disabled={submitting}>Save</Button>
        </Group>
      }
    >
      <SimpleGrid cols={1} spacing="sm" p="md" fz="xs">
        <Box className={styles.s25}>
          Current: {formatTime(slot.bookDateTime)}
          {slot.wanted != null && ` - wanted ${slot.wanted}`}.
          Every courier assigned to this slot will be SMS'd about the change.
        </Box>
        <label className={styles.s24}>
          <span>New time</span>
          <TextInput type="time" value={time} onChange={(e) => setTime(e.target.value)} size="sm" />
        </label>
        <label className={styles.s24}>
          <span>Wanted (leave blank for no cap)</span>
          <TextInput type="number" min={1} value={wanted} onChange={(e) => setWanted(e.target.value === '' ? '' : Number(e.target.value))} size="sm" />
        </label>
        <Box className={styles.s25}>
          Note: the new time must fall inside an existing schedule window on this location + date.
        </Box>
      </SimpleGrid>
    </Modal>
  );
}

function AssignSlotModal({
  response, availableSlots, onClose, onAssigned,
}: {
  response: CourierBySchedule;
  availableSlots: TimeSlotVehicle[];
  onClose: () => void;
  onAssigned: () => void;
}) {
  const toast = useToast();
  const [submitting, setSubmitting] = useState(false);

  const responseId = response.scheduleResponse?.id;
  const currentSlotId = response.scheduleResponse?.timeSlot?.id ?? null;
  const courierVehicle = response.courier.vehicleType?.trim().toLowerCase() ?? '';

  const submit = async (timeSlotId: number | null) => {
    if (responseId == null) {
      toast.show('Response has no id - cannot assign.', 'error');
      return;
    }
    setSubmitting(true);
    try {
      await driverSchedulingService.assignResponseTimeSlot(responseId, timeSlotId);
      onAssigned();
    } catch (e) { toast.show((e as Error).message, 'error'); }
    finally { setSubmitting(false); }
  };

  return (
    <Modal
      open
      onClose={onClose}
      title={`Assign ${response.courier.code ?? '?'} - ${[response.courier.firstName, response.courier.surname].filter(Boolean).join(' ')}`}
      size="lg"
      loading={submitting}
      footer={
        <Group gap={8} align="stretch" justify="flex-end" wrap="nowrap">
          <Button variant="neutral" size="sm" onClick={onClose} disabled={submitting}>Cancel</Button>
        </Group>
      }
    >
      <Box p="md" fz="xs" className={styles.s32}>
        <Box className={styles.s4}>
          Vehicle: <Text component="span" fw={500} className={styles.s33}>{response.courier.vehicleType ?? 'Unassigned'}</Text>.
          Pick a slot below, or click Reserve to keep the courier available without a specific slot.
        </Box>

        <button
          type="button"
          onClick={() => void submit(null)}
          disabled={submitting || currentSlotId == null}
          className={`${styles.slotBtn} ${styles.slotBtnFull} ${currentSlotId == null ? styles.slotBtnCurrent : styles.slotBtnIdle}`}
        >
          Reserve {currentSlotId == null && '(current)'}
          <Box className={styles.s7}>Available for the schedule but not tied to a specific time slot.</Box>
        </button>

        {availableSlots.length === 0 && (
          <Box ta="center" py="md" className={styles.s4}>
            No time slots exist for this location today. Add one via the "+ Add" button on the Time Slots panel first.
          </Box>
        )}

        <SimpleGrid cols={{ base: 1, sm: 2 }} spacing={8}>
          {availableSlots.map((s) => {
            const fitsVehicle = s.vehicleTypes.length === 0
              || (courierVehicle && s.vehicleTypes.some((v) => v.trim().toLowerCase() === courierVehicle));
            const isCurrent = s.id === currentSlotId;
            return (
              <button
                key={s.id}
                type="button"
                onClick={() => void submit(s.id)}
                disabled={submitting || !fitsVehicle || isCurrent}
                className={`${styles.slotBtn} ${isCurrent ? styles.slotBtnCurrent : fitsVehicle ? styles.slotBtnIdle : styles.slotBtnBlocked}`}
              >
                <Box fz="sm" className={styles.s14}>{formatTime(s.bookDateTime)}</Box>
                <Box className={styles.s25}>
                  {s.wanted != null ? `Wanted ${s.wanted}` : 'No cap'}
                  {s.vehicleTypes.length > 0 && ` - ${s.vehicleTypes.join(', ')}`}
                  {isCurrent && ' - current'}
                  {!fitsVehicle && ' - vehicle mismatch'}
                </Box>
              </button>
            );
          })}
        </SimpleGrid>
      </Box>
    </Modal>
  );
}

function AddTimeSlotModal({
  bookDate, location, onClose, onCreated,
}: {
  bookDate: string;
  location: string;
  onClose: () => void;
  onCreated: () => void;
}) {
  const toast = useToast();
  // Vehicle types come from /api/driver-scheduling/vehicle-types (the
  // VehicleType lookup table). Legacy CourierManager had a dropdown
  // seeded from `Vehicles/Types`; port had regressed to a comma-
  // separated free-text field which meant a typo like "Cars" got
  // rejected server-side at save time.
  const vehicleTypesQuery = useDriverSchedulingVehicleTypes();
  const vehicleTypes = vehicleTypesQuery.data ?? [];
  const [time, setTime] = useState('12:00');
  const [wanted, setWanted] = useState<number | ''>('');
  const [selectedVehicleTypes, setSelectedVehicleTypes] = useState<string[]>([]);
  const [submitting, setSubmitting] = useState(false);

  const submit = async () => {
    setSubmitting(true);
    try {
      await driverSchedulingService.createTimeSlot({
        bookDateTime: `${bookDate}T${time}:00`,
        location,
        wanted: wanted === '' ? null : Number(wanted),
        // Empty selection = "any vehicle" (matches legacy semantics).
        vehicleTypes: selectedVehicleTypes,
      });
      onCreated();
    } catch (e) { toast.show((e as Error).message, 'error'); }
    finally { setSubmitting(false); }
  };

  return (
    <Modal open onClose={onClose} title={`Add Time Slot - ${location}`} size="md" loading={submitting}
      footer={
        <Group gap={8} align="stretch" justify="flex-end" wrap="nowrap">
          <Button variant="neutral" size="sm" onClick={onClose} disabled={submitting}>Cancel</Button>
          <Button variant="primary" size="sm" onClick={submit} disabled={submitting}>Add</Button>
        </Group>
      }
    >
      <SimpleGrid cols={1} spacing="sm" p="md" fz="xs">
        <Box className={styles.s25}>Book date: {bookDate}, location: {location}</Box>
        <label className={styles.s24}>
          <span>Time</span>
          <TextInput type="time" value={time} onChange={(e) => setTime(e.target.value)} size="sm" />
        </label>
        <label className={styles.s24}>
          <span>Wanted (leave blank for no cap)</span>
          <TextInput type="number" min={1} value={wanted} onChange={(e) => setWanted(e.target.value === '' ? '' : Number(e.target.value))} size="sm" />
        </label>
        <Stack gap={4}>
          <span>Vehicle types (leave empty for any)</span>
          <MultiSelect
            label="Vehicle types"
            options={vehicleTypes.map((v) => ({ value: v.name, label: v.name }))}
            selected={selectedVehicleTypes}
            onChange={setSelectedVehicleTypes}
            minWidth="12rem"
          />
        </Stack>
      </SimpleGrid>
    </Modal>
  );
}

// ─── Formatting helpers ─────────────────────────────────────────────

function formatTime(iso: string): string {
  // "2026-09-07T14:30:00" or similar -> "14:30".
  const t = iso.includes('T') ? iso.split('T')[1] : iso;
  return t.slice(0, 5);
}

function formatTimeSpan(hms: string): string {
  // "HH:mm:ss" -> "HH:mm"
  return hms.slice(0, 5);
}

function formatDate(iso: string): string {
  return iso.slice(0, 10);
}
