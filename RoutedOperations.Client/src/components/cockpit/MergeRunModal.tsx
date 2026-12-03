import { useState, useEffect } from 'react';
import { NativeSelect, Group, Box } from '@mantine/core';
import type { Run } from '../../types';
import { Modal } from '../common/Modal';
import { Button } from '../common/Button';
import classes from './MergeRunModal.module.css';

interface Props {
  open: boolean;
  source: Run | null;
  candidates: Run[];
  onClose: () => void;
  onConfirm: (targetRunId: number) => void;
}

/**
 * Picker for "Merge run into..." from runListMenu. Shows unlocked, non-self
 * runs. Refuses if there is no valid target (all runs locked, or only one
 * run exists).
 */
export function MergeRunModal({ open, source, candidates, onClose, onConfirm }: Props) {
  const [targetId, setTargetId] = useState<number | null>(null);

  useEffect(() => {
    if (open) setTargetId(candidates[0]?.id ?? null);
  }, [open, candidates]);

  if (!source) return null;

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={`Merge "${source.name}" (${source.jobs.length} jobs) into...`}
      footer={
        <Group gap={8} align="stretch" justify="flex-end" wrap="nowrap">
          <Button variant="neutral" onClick={onClose}>Cancel</Button>
          <Button
            variant="secondary"
            onClick={() => { if (targetId != null) onConfirm(targetId); }}
            disabled={targetId == null}
            data-primary="true"
          >
            Merge
          </Button>
        </Group>
      }
    >
      <Box fz="sm" className={classes.c1}>
        {candidates.length === 0 ? (
          <Box c="orange">
            No valid merge target - every other run is either locked or the same run.
            Unlock a run first, then try again.
          </Box>
        ) : (
          <>
            <Box fz="xs" className={classes.c2}>
              Choose the destination run. Jobs move over, the source run is deleted.
            </Box>
            <NativeSelect
              value={targetId ?? ''}
              onChange={(e) => setTargetId(e.currentTarget.value ? Number(e.currentTarget.value) : null)}
              autoFocus
              data={candidates.map((r) => ({
                value: String(r.id),
                label: `${r.name} (${r.jobs.length} jobs${r.courierName ? `, ${r.courierName}` : ''})`,
              }))}
            />
          </>
        )}
      </Box>
    </Modal>
  );
}
