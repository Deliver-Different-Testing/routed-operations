import { Modal } from '../common/Modal';
import { Button } from '../common/Button';
import { Group, Box } from '@mantine/core';
import classes from './VoidRelationshipDialog.module.css';

export interface VoidRelationshipContext {
  selectedIds: number[];
  expandedIds: number[];   // includes multibox siblings
  isVoid: boolean;         // true = void, false = un-void
  jobNumbersById: Map<number, string>;
}

interface Props {
  context: VoidRelationshipContext | null;
  onConfirm: (idsToVoid: number[]) => void;
  onCancel: () => void;
}

/**
 * Void / un-void relationship dialog. Direct port of legacy
 * $scope.showVoidRelationshipDialog (homeControl.js:1338-1391).
 *
 * When the operator selects a job that has multibox siblings, they get to
 * choose whether to void just the selection or the whole multibox family.
 * Legacy has three buttons; we present the same three choices with the
 * job numbers spelled out so the operator can make an informed call.
 */
export function VoidRelationshipDialog({ context, onConfirm, onCancel }: Props) {
  if (!context) return null;

  const verb = context.isVoid ? 'Void' : 'Un-void';
  const selectedCount = context.selectedIds.length;
  const extraCount = context.expandedIds.length - selectedCount;
  const selectedNames = context.selectedIds
    .map((id) => context.jobNumbersById.get(id) ?? String(id))
    .join(', ');
  const extraIds = context.expandedIds.filter((id) => !context.selectedIds.includes(id));
  const extraNames = extraIds
    .map((id) => context.jobNumbersById.get(id) ?? String(id))
    .join(', ');

  return (
    <Modal
      open={true}
      onClose={onCancel}
      title={`${verb} multibox family?`}
      footer={
        <Group gap={8} align="stretch" justify="flex-end" wrap="nowrap">
          <Button variant="neutral" onClick={onCancel}>Cancel</Button>
          <Button
            variant="neutral"
            onClick={() => onConfirm(context.selectedIds)}
            title="Void only what the operator selected. Siblings stay live."
          >
            {verb} {selectedCount} selected only
          </Button>
          <Button
            variant="danger"
            onClick={() => onConfirm(context.expandedIds)}
            title={`Void the selected ${selectedCount} plus the ${extraCount} multibox sibling(s)`}
          >
            {verb} full family ({context.expandedIds.length})
          </Button>
        </Group>
      }
    >
      <Box fz="sm" className={classes.c1}>
        <p>
          The {selectedCount} job(s) you selected are part of a multibox family with{' '}
          {extraCount} sibling(s). Choose whether to {verb.toLowerCase()} the
          selection only, or the entire family together.
        </p>
        <Box bd="1px solid var(--dd-outline-variant)" bdrs="sm" p={8} className={classes.c2}>
          <Box fw={500} mb={4} className={classes.c3}>
            Selected ({selectedCount})
          </Box>
          <Box fz="xs" className={classes.c4}>{selectedNames}</Box>
        </Box>
        <Box bd="1px solid var(--dd-outline-variant)" bdrs="sm" p={8} className={classes.c2}>
          <Box fw={500} mb={4} className={classes.c3}>
            Multibox siblings ({extraCount})
          </Box>
          <Box fz="xs" className={classes.c4}>{extraNames}</Box>
        </Box>
      </Box>
    </Modal>
  );
}
