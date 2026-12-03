import { useState } from 'react';
import { Group } from '@mantine/core';
import { AssignTargetPicker, AssignTargetValue } from '@/components/common/AssignTargetPicker';
import { Button } from '@/components/common/Button';
import { Modal } from '@/components/common/Modal';
import type { AssignableTargets } from '@/services/recurringRouteService';

// Small modal hosting the shared Courier/Agent/NP picker, with Save + an
// optional Clear (fall back to default). Shared by the Route roster and the
// Linehaul roster (Recurring Routes Fixes 6). `allowClear` controls whether the
// "Clear (use default)" affordance shows; the roster cell offers it so picking
// nothing falls back to the run/route default.
export function RosterPickerModal({
  title,
  targets,
  value,
  allowClear = true,
  onClose,
  onSave,
}: {
  title: string;
  targets: AssignableTargets | null;
  value: AssignTargetValue | null;
  allowClear?: boolean;
  onClose: () => void;
  onSave: (v: AssignTargetValue | null) => void;
}) {
  const [picked, setPicked] = useState<AssignTargetValue | null>(value);

  return (
    <Modal
      open
      onClose={onClose}
      title={title}
      size="md"
      footer={(
        <Group justify="space-between" w="100%" wrap="nowrap">
          {allowClear && value
            ? <Button variant="danger" size="sm" onClick={() => onSave(null)}>Clear (use default)</Button>
            : <span />}
          <Group gap="xs" wrap="nowrap">
            <Button variant="neutral" onClick={onClose}>Cancel</Button>
            <Button onClick={() => onSave(picked)} disabled={!picked}>Save</Button>
          </Group>
        </Group>
      )}
    >
      <AssignTargetPicker targets={targets} value={picked} onChange={setPicked} />
    </Modal>
  );
}
