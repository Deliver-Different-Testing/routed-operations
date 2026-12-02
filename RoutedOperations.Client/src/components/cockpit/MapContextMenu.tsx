import { Menu, Text } from '@mantine/core';
import { useEffect } from 'react';
import type { Run } from '../../types';
import classes from './MapContextMenu.module.css';

export interface MapContextTarget {
  bulkJobId: number;
  jobNumber: string | null;
  kind: 'pickup' | 'delivery';
  runId: number | null;
  clientX: number;
  clientY: number;
}

interface Props {
  target: MapContextTarget | null;
  runs: Run[];
  onClose: () => void;
  onSelectJob: (jobId: number) => void;
  onAddToRun: (jobId: number, runId: number) => void;
  onRemoveFromRun: (jobId: number) => void;
  onTransferToRun: (jobId: number, fromRunId: number | null, toRunId: number) => void;
  // Optional Set End - only shown when the pin belongs to a real run (runId
  // is non-null). Legacy analogue: setJobEndFromMap in HereMap.tpl:144-148.
  onSetEnd?: (jobId: number, runId: number) => void;
}

/**
 * Right-click context menu on the HERE map. Direct port of the legacy
 * addToRunFromMap / removeJobFromMap / transferToAnotherRunFromMap /
 * selectJobFromMap actions. Controlled Mantine Menu anchored at the mouse
 * pointer; closes on outside click or Escape. No document-level contextmenu
 * listener: marker right-clicks REPLACE target atomically via GoogleMap's
 * marker rightclick handler.
 */
export function MapContextMenu({
  target,
  runs,
  onClose,
  onSelectJob,
  onAddToRun,
  onRemoveFromRun,
  onTransferToRun,
  onSetEnd,
}: Props) {
  const open = target != null;
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!target) return null;

  const otherRuns = runs.filter((r) => r.id !== target.runId);

  return (
    <Menu
      opened
      onClose={onClose}
      position="bottom-start"
      offset={0}
      shadow="md"
      withinPortal
      closeOnItemClick={false}
      closeOnEscape={false}
      transitionProps={{ duration: 0 }}
      zIndex={50}
    >
      <Menu.Target>
        <span
          aria-hidden="true"
          style={{ position: 'fixed', top: target.clientY, left: target.clientX, width: 0, height: 0 }}
        />
      </Menu.Target>
      <Menu.Dropdown
        className={classes.c1}
        onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); }}
      >
        <Menu.Label className={classes.c2}>
          {target.jobNumber ?? `Job ${target.bulkJobId}`}
          <Text component="span" ml={8} fw={400}>({target.kind})</Text>
        </Menu.Label>

        <Menu.Item onClick={() => { onSelectJob(target.bulkJobId); onClose(); }}>
          Select this job
        </Menu.Item>

        {target.runId != null ? (
          <>
            {onSetEnd && (
              <Menu.Item onClick={() => { onSetEnd(target.bulkJobId, target.runId!); onClose(); }}>
                Set as end point
              </Menu.Item>
            )}
            <Menu.Item
              className={classes.c3}
              onClick={() => { onRemoveFromRun(target.bulkJobId); onClose(); }}
            >
              Remove from current run
            </Menu.Item>
            <Menu.Divider />
            <Menu.Label className={classes.c4}>Transfer to run</Menu.Label>
          </>
        ) : (
          <>
            <Menu.Divider />
            <Menu.Label className={classes.c4}>Add to run</Menu.Label>
          </>
        )}

        {otherRuns.length === 0 && (
          <Menu.Label className={classes.c5}>No other runs available.</Menu.Label>
        )}
        {otherRuns.map((r) => (
          <Menu.Item
            key={r.id}
            onClick={() => {
              if (target.runId != null) {
                onTransferToRun(target.bulkJobId, target.runId, r.id);
              } else {
                onAddToRun(target.bulkJobId, r.id);
              }
              onClose();
            }}
          >
            {`${r.name} (${r.jobs.length} jobs)`}
          </Menu.Item>
        ))}
      </Menu.Dropdown>
    </Menu>
  );
}
