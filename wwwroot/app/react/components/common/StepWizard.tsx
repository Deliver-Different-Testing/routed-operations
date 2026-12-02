import { Box, Group, UnstyledButton } from '@mantine/core';

/**
 * StepWizard - horizontal step indicator strip.
 *
 * Ported from Configurator (components/common/StepWizard.tsx) with a few
 * RoutedOperations-flavoured tweaks:
 *   - Optional onStepClick prop so completed steps can be clicked to
 *     jump back for review. Forward jumping past incomplete steps is
 *     always disabled by the parent (it just does not pass onStepClick,
 *     or ignores the callback).
 *   - Aria-current="step" on the active segment for screen-readers.
 *   - Plain-text checkmark ("v") instead of a unicode tick so the
 *     component renders identically across every terminal / logging
 *     surface the RoutedOperations team screenshots into.
 *
 * `current` is 1-based to match the numbered circles. Colours come from the
 * theme: the tenant primary for the current step, green for done.
 */
interface Props {
  steps: string[];
  current: number;
  onStepClick?: (index: number) => void; // 1-based
}

export default function StepWizard({ steps, current, onStepClick }: Props) {
  return (
    <Group gap={0} wrap="nowrap" role="list" aria-label="Import steps">
      {steps.map((step, i) => {
        const num = i + 1;
        const isActive = current === num;
        const isDone = current > num;
        const clickable = !!onStepClick && isDone;

        const tone = isActive ? 'var(--mantine-color-brand-text)' : isDone ? 'var(--mantine-color-green-text)' : 'var(--mantine-color-dimmed)';
        const line = isActive ? 'var(--mantine-primary-color-filled)' : isDone ? 'var(--mantine-color-green-filled)' : 'var(--dd-outline-variant)';

        return (
          <UnstyledButton
            key={step}
            role="listitem"
            aria-current={isActive ? 'step' : undefined}
            aria-label={`Step ${num}: ${step}${isDone ? ' (completed)' : isActive ? ' (current)' : ''}`}
            disabled={!clickable && !isActive}
            onClick={clickable ? () => onStepClick!(num) : undefined}
            fz={{ base: 'xs', sm: 'sm' }}
            fw={isActive ? 600 : undefined}
            py={10}
            style={{
              flex: 1,
              textAlign: 'center',
              color: tone,
              borderBottom: `2px solid ${line}`,
              cursor: clickable ? 'pointer' : 'default',
            }}
          >
            <Box
              component="span"
              mr={6}
              fz={11}
              fw={600}
              style={{
                display: 'inline-block',
                width: 24,
                height: 24,
                lineHeight: '24px',
                borderRadius: '50%',
                background: isActive ? 'var(--mantine-primary-color-filled)' : isDone ? 'var(--mantine-color-green-filled)' : 'var(--dd-outline-variant)',
                color: isActive ? 'var(--mantine-primary-color-contrast)' : isDone ? 'var(--mantine-color-white)' : 'var(--mantine-color-dimmed)',
              }}
            >
              {isDone ? 'v' : num}
            </Box>
            {step}
          </UnstyledButton>
        );
      })}
    </Group>
  );
}
