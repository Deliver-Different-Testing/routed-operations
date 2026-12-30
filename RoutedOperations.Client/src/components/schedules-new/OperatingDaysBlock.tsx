import { useEffect, useState, type ReactNode } from 'react';
import { Box, Collapse, Group, Text, UnstyledButton } from '@mantine/core';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { Icon } from '../common/icon/Icon';
import classes from './OperatingDaysBlock.module.css';

const SHORT_DAYS = ['', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

/** One line for the folded block, e.g. "Mon to Fri", "Mon, Wed, Fri" or
 *  "No days set". Days are 1 (Mon) to 7 (Sun). */
export function operatingDaysSummary(days: number[]): string {
  const sorted = [...new Set(days)].filter((d) => d >= 1 && d <= 7).sort((a, b) => a - b);
  if (sorted.length === 0) return 'No days set';
  if (sorted.length === 7) return 'Every day';
  const contiguous = sorted.length >= 3 && sorted.every((d, i) => i === 0 || d === sorted[i - 1] + 1);
  if (contiguous) return `${SHORT_DAYS[sorted[0]]} to ${SHORT_DAYS[sorted[sorted.length - 1]]}`;
  return sorted.map((d) => SHORT_DAYS[d]).join(', ');
}

/** The operating days, above the tabs. Folds to a one-line summary; a save
 *  refusal about the days opens it so the problem is in view. An existing
 *  schedule with days opens folded (defaultOpen false); one with no days
 *  opens it, since there is nothing to summarise. Folding is not an edit. */
export function OperatingDaysBlock({ summary, defaultOpen = true, forceOpen = false, children }: {
  summary: string;
  defaultOpen?: boolean;
  forceOpen?: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen || forceOpen);
  useEffect(() => { if (forceOpen) setOpen(true); }, [forceOpen]);
  return (
    <Box mt="md" data-testid="operating-days-block">
      <UnstyledButton
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-controls="operating-days-body"
        data-testid="operating-days-toggle"
      >
        <Group gap={6} wrap="nowrap">
          <Icon lucide={open ? ChevronDown : ChevronRight} size={16} />
          <Text fz="sm" fw={600}>Operating days</Text>
          {!open && (
            <Text fz="sm" c="dimmed" data-testid="operating-days-summary">{summary}</Text>
          )}
        </Group>
      </UnstyledButton>
      <Collapse expanded={open} id="operating-days-body">
        <Box mt="xs" className={classes.body}>{children}</Box>
      </Collapse>
    </Box>
  );
}
