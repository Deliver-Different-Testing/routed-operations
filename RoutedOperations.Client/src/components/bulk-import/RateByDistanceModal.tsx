import { Modal } from '../common/Modal';
import { Button } from '../common/Button';
import { useAuth } from '../../context/AuthContext';
import type { WizardState } from './wizardState';
import { Group, Box, Text } from '@mantine/core';

import classes from './RateByDistanceModal.module.css';
interface Props {
  open: boolean;
  state: WizardState;
  onBack: () => void;
  onNext: () => void;
  onCancel: () => void;
  importing: boolean;
}

/**
 * RateByDistanceModal - Step 7 (US only, coverage-only buckets).
 *
 * The book date + time + speed + schedule are now picked in
 * SchedulePickerModal (Step 6). This modal is a plain acknowledgement /
 * origin-recap screen for US Rate-By-Distance rows so the operator sees
 * where the coverage-only jobs will rate from before firing the final
 * import. If no such rows exist the wizard skips this step and imports
 * straight from SchedulePicker.onNext.
 */
export function RateByDistanceModal({
  open,
  state,
  onBack,
  onNext,
  onCancel,
  importing,
}: Props) {
  const auth = useAuth();
  const originLabel = state.options.routeStartsFromClientSite
    ? 'Client site (from import file)'
    : state.options.originLocation != null
      ? `Location #${state.options.originLocation}`
      : 'Unset origin';

  return (
    <Modal
      open={open}
      onClose={onCancel}
      title="Rate by Distance"
      size="xl"
      footer={
        <Group gap={0} justify="space-between" wrap="nowrap">
          <Button variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
          <Group gap={8} align="stretch" wrap="nowrap">
            <Button variant="neutral" onClick={onBack} disabled={importing}>
              Back
            </Button>
            <Button variant="primary" onClick={onNext} disabled={importing}>
              {importing ? 'Importing...' : 'Next'}
            </Button>
          </Group>
        </Group>
      }
    >
      <Box className={classes.box1}>
        <Box fz="xs" className={classes.box2}>
          Import Type:{' '}
          <Text component="span" fw={600} className={classes.box2}>
            {state.importType === 'routed'
              ? auth.isUsTenant
                ? 'Routed'
                : 'Scheduled'
              : 'On-Demand'}
          </Text>
        </Box>

        {auth.isUsTenant && (
          <Box bd="1px solid var(--dd-outline-variant)" bdrs="sm" p="sm" fz="xs" className={classes.box3}>
            Rating origin: <Text component="span" fw={600}>{originLabel}</Text>. These rows will
            rate by distance.
          </Box>
        )}
      </Box>
    </Modal>
  );
}
