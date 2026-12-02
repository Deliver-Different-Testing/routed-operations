import { useState } from 'react';
import { Radio, Group } from '@mantine/core';
import { Modal } from '../common/Modal';
import { Button } from '../common/Button';
import classes from './LabelsSortPickerModal.module.css';

// Legacy labelsForm.tpl (RunViewer AngularJS) fired three
// buttons that each set `labelsSortMode` before calling
// getLabels(). Route Viewer surfaces the same three-choice
// picker as a small radio modal so operators pick a sort mode
// (Run Name / Product / Client) before firing the label PDF.
// Numeric codes match the legacy $parent.labelsSortMode values
// so the downstream RVW_stpLabels_* SPs keep working unchanged.

export type LabelsSortMode = 1 | 2 | 3;

const OPTIONS: Array<{ value: LabelsSortMode; label: string }> = [
  { value: 1, label: 'Run Name' },
  { value: 2, label: 'Product' },
  { value: 3, label: 'Client' },
];

interface Props {
  open: boolean;
  onClose: () => void;
  onPrint: (sortMode: LabelsSortMode) => void;
  /** Initial radio selection. Defaults to Run Name (legacy default). */
  initialSortMode?: LabelsSortMode;
}

export function LabelsSortPickerModal({ open, onClose, onPrint, initialSortMode = 1 }: Props) {
  const [sortMode, setSortMode] = useState<LabelsSortMode>(initialSortMode);

  const handlePrint = () => {
    onPrint(sortMode);
    onClose();
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Print Labels"
      size="sm"
      footer={
        <Group gap={8} align="stretch" justify="flex-end" wrap="nowrap">
          <Button variant="neutral" onClick={onClose}>Cancel</Button>
          <Button variant="primary" onClick={handlePrint}>Print</Button>
        </Group>
      }
    >
      <fieldset className={classes.c1}>
        <legend className={classes.c2}>Sort mode</legend>
        {OPTIONS.map((opt) => (
          <Radio
            key={opt.value}
            size="sm"
            name="labels-sort-mode"
            value={opt.value}
            label={opt.label}
            checked={sortMode === opt.value}
            onChange={() => setSortMode(opt.value)}
          />
        ))}
      </fieldset>
    </Modal>
  );
}
