import { useEffect, useState } from 'react';
import { Checkbox, NativeSelect, TextInput, Group, Box, Text } from '@mantine/core';
import { Modal } from '../common/Modal';
import { Button } from '../common/Button';
import { useAlert } from '../../context/ConfirmContext';
import type { BuildConfig, BulkJob, RoutingMode, VehicleSize } from '../../types';
import classes from './BuildConfigModal.module.css';

interface Props {
  open: boolean;
  config: BuildConfig;
  vehicleSizes: VehicleSize[];
  selectedJobCount: number;
  // For the Finish-at-stop dropdown (Plan §Phase 2 §6.3): only the currently
  // multi-selected jobs are candidates, otherwise picking a stop that isn't
  // going into the build makes no sense.
  selectedJobs: BulkJob[];
  onClose: () => void;
  onSave: (next: BuildConfig) => void;
  onConfirm?: () => void; // when triggered from Build Runs (not the mode indicator)
}

/**
 * Build Runs configuration modal. Direct port of the AngularJS
 * `openBuildRunsConfig` from RunBuilder homeControl.js, adapted to React state.
 */
export function BuildConfigModal({
  open,
  config,
  vehicleSizes,
  selectedJobCount,
  selectedJobs,
  onClose,
  onSave,
  onConfirm,
}: Props) {
  const [draft, setDraft] = useState<BuildConfig>(config);
  const alert = useAlert();

  // Reset draft whenever modal reopens.
  useEffect(() => { if (open) setDraft(config); }, [open, config]);

  const onSizeChanged = (id: number | 'custom') => {
    setDraft((d) => {
      if (id === 'custom') return { ...d, vehicleSizeId: 'custom' };
      const row = vehicleSizes.find((v) => v.vehicleSizeId === id);
      const cap = row?.cubicCapacity ? Number(row.cubicCapacity) : d.vehicleCubicCap;
      return { ...d, vehicleSizeId: id, vehicleCubicCap: cap };
    });
  };

  const commit = () => {
    if (isNaN(draft.minutesPerStop) || draft.minutesPerStop < 0) {
      void alert({ title: 'Check the value', message: 'Minutes per stop must be a non-negative number.' });
      return;
    }
    if (draft.vehicleCapacityEnabled) {
      const cap = Number(draft.vehicleCubicCap);
      if (isNaN(cap) || cap <= 0) {
        void alert({ title: 'Check the value', message: 'Vehicle cubic capacity must be greater than 0.' });
        return;
      }
    }
    onSave(draft);
    onConfirm?.();
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Build Runs Configuration"
      footer={
        <Group gap={8} align="stretch" justify="flex-end" wrap="nowrap">
          <Button variant="neutral" onClick={onClose}>Cancel</Button>
          <Button
            variant="secondary"
            onClick={commit}
            disabled={!!onConfirm && selectedJobCount === 0}
            title={onConfirm && selectedJobCount === 0 ? 'Select at least one job first' : 'OK'}
          >
            {onConfirm ? 'Build' : 'Save'}
          </Button>
        </Group>
      }
    >
      <Box fz="sm" className={classes.c1}>
        <div>
          <Box fw={600} mb={8}>Build Parameter</Box>
          <PillRadio
            name="bp"
            value={draft.buildParameter}
            options={[
              { key: 'maxBoxes', label: 'Max Boxes' },
              { key: 'deliveryWindow', label: 'Delivery Window' },
            ]}
            onChange={(v) => setDraft({ ...draft, buildParameter: v as BuildConfig['buildParameter'] })}
          />
        </div>

        <div>
          <Box fw={600} mb={8}>Minutes per stop / drop</Box>
          <TextInput
            type="number"
            min={0}
            step={1}
            size="xs"
            value={draft.minutesPerStop}
            onChange={(e) => setDraft({ ...draft, minutesPerStop: Number(e.currentTarget.value) })}
            display="inline-block" w={96}
            styles={{ input: { textAlign: 'center' } }}
          />
          <Text component="span" ml={8} className={classes.c2}>min</Text>
        </div>

        <Box pt="sm" className={classes.c3}>
          <Box fw={600} mb={8}>Routing mode</Box>
          <PillRadio
            name="rm"
            value={draft.routingMode}
            options={ROUTING_MODE_OPTIONS}
            onChange={(v) => setDraft({ ...draft, routingMode: v as RoutingMode })}
          />
          {/* Visible helper below the pills - the tooltip only shows on hover,
              which is easy to miss. Legacy legend text always visible so the
              operator can see what the current mode does at a glance. */}
          <Box mt={4} fz="xs" fs="italic" className={classes.c2}>
            {ROUTING_MODE_OPTIONS.find((o) => o.key === draft.routingMode)?.title}
          </Box>
          {draft.routingMode === 'finishAtStop' && (
            <Group gap={8} wrap="nowrap" mt={8}>
              <Text component="span" fz="xs" className={classes.c2}>Finish at:</Text>
              <NativeSelect
                size="xs"
                value={draft.finishAtBulkJobId ?? ''}
                onChange={(e) => setDraft({
                  ...draft,
                  finishAtBulkJobId: e.currentTarget.value ? Number(e.currentTarget.value) : null,
                })}
                flex={1}
                data={[
                  { value: '', label: '- pick a stop -' },
                  ...selectedJobs.map((j) => ({
                    value: String(j.bulkJobId),
                    label: `${j.jobNumber ?? j.bulkJobId} ${j.toSuburb ? `- ${j.toSuburb}` : ''}`,
                  })),
                ]}
              />
              {selectedJobs.length === 0 && (
                <Text component="span" fz="xs" c="orange">Select jobs first</Text>
              )}
            </Group>
          )}
          {/* Full-width `flex` (not inline-flex) forces both checkboxes onto
              their own lines instead of trailing the routing-mode pill row. */}
          <Checkbox
            mt="sm"
            size="xs"
            title="When ticked, the driver app cannot recalculate the sequence after dispatch."
            label="Fix route (driver app cannot reroute)"
            checked={draft.noReroute}
            onChange={(e) => setDraft({ ...draft, noReroute: e.currentTarget.checked })}
          />
          <Checkbox
            mt={4}
            size="xs"
            title="Cap each run so its pickup leg clears within the schedule's PickupCutoff hours."
            label="Respect pickup cutoff (schedule.PickupCutoff)"
            checked={draft.respectPickupCutoff}
            onChange={(e) => setDraft({ ...draft, respectPickupCutoff: e.currentTarget.checked })}
          />
        </Box>

        <Box pt="sm" className={classes.c3}>
          <Checkbox
            size="xs"
            label="Vehicle Capacity"
            styles={{ label: { fontWeight: 600 } }}
            checked={draft.vehicleCapacityEnabled}
            onChange={(e) => setDraft({ ...draft, vehicleCapacityEnabled: e.currentTarget.checked })}
          />

          {draft.vehicleCapacityEnabled && (
            <Group gap={8} mt={8}>
              <Text component="span" className={classes.c2}>Vehicle:</Text>
              <NativeSelect
                size="xs"
                value={String(draft.vehicleSizeId)}
                onChange={(e) => {
                  const v = e.currentTarget.value;
                  onSizeChanged(v === 'custom' ? 'custom' : Number(v));
                }}
                data={[
                  ...vehicleSizes.map((v) => ({
                    value: String(v.vehicleSizeId),
                    label: `${v.vehicleName} (${v.cubicCapacity} m3)`,
                  })),
                  { value: 'custom', label: 'Custom' },
                ]}
              />
              {draft.vehicleSizeId === 'custom' ? (
                <>
                  <TextInput
                    type="number"
                    min={0.1}
                    step={0.1}
                    size="xs"
                    value={draft.vehicleCubicCap}
                    onChange={(e) => setDraft({ ...draft, vehicleCubicCap: Number(e.currentTarget.value) })}
                    w={96}
                    styles={{ input: { textAlign: 'center' } }}
                  />
                  <Text component="span" className={classes.c2}>m3</Text>
                </>
              ) : (
                <span>Cubic: <strong>{draft.vehicleCubicCap}</strong> m3</span>
              )}
            </Group>
          )}
        </Box>

        {onConfirm && selectedJobCount === 0 && (
          <Box mt={8} p="sm" bg="var(--mantine-color-orange-light)" fz="xs" className={classes.c4}>
            <strong>Select at least one job</strong> in the Jobs pane before building.
          </Box>
        )}
      </Box>
    </Modal>
  );
}

/**
 * Routing mode option definitions - single source of truth so the PillRadio,
 * the visible helper text below the pills, and the tooltip on hover all stay
 * in sync when the labels or descriptions change.
 */
const ROUTING_MODE_OPTIONS: { key: RoutingMode; label: string; title: string }[] = [
  { key: 'aToB', label: 'A-B', title: 'Depot to furthest point (HERE default)' },
  { key: 'aToA', label: 'A-A circuit', title: 'Circuit route - starts at depot and finishes back at depot' },
  { key: 'finishAtStop', label: 'Finish at stop', title: 'Depot to a nominated stop as the final destination' },
];

/**
 * Segmented radio group with a shared visual language for both Build Parameter
 * and Routing mode. Selected pill uses the same cyan tint as every other
 * "active" affordance across the cockpit (Auto Zoom, filter dropdown pills,
 * >100 m3 toggle) - operators shouldn't have to learn a second meaning for
 * purple vs cyan in the same panel.
 */
function PillRadio<T extends string>({
  name,
  value,
  options,
  onChange,
}: {
  name: string;
  value: T;
  options: { key: T; label: string; title?: string }[];
  onChange: (v: T) => void;
}) {
  return (
    <Box display="inline-flex" bd="1px solid var(--dd-outline-variant)" bdrs="sm" className={classes.c5}>
      {options.map((opt) => (
        <label
          key={opt.key}
          title={opt.title}
          className={`${classes.c8} ${
            value === opt.key
              ? classes.c6
              : classes.c7
          }`}
        >
          <input
            type="radio"
            name={name}
            value={opt.key}
            checked={value === opt.key}
            onChange={() => onChange(opt.key)}
            className={classes.c9}
          />
          {opt.label}
        </label>
      ))}
    </Box>
  );
}
