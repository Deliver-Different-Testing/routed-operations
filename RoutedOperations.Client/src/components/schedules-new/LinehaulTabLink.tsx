import { Anchor } from '@mantine/core';
import { linehaulTabHref } from '../../lib/linehaulLegRules';

/**
 * Spec A6. The "Set on the Linehaul tab" note under a locked leg price,
 * as a link that names the run and opens the tab on it.
 *
 * Opens in a new browser tab: the note sits inside an open schedule editor,
 * and navigating away in place would throw away whatever is unsaved there.
 * The label stays in its own span so it still reads (and is found) as the
 * same words.
 */
export function LinehaulTabLink({ label, runId, runName, clientIds, className }: {
  label: string;
  runId: number | null | undefined;
  runName?: string | null;
  clientIds?: ReadonlyArray<number>;
  className?: string;
}) {
  if (runId == null) return <span className={className}>{label}</span>;
  return (
    <Anchor
      href={linehaulTabHref(runId, clientIds)}
      target="_blank"
      rel="noopener noreferrer"
      display="block"
      mt={2}
      className={className}
      data-testid="linehaul-tab-link"
    >
      <span>{label}</span>
      {runName && <span>{` (${runName})`}</span>}
    </Anchor>
  );
}
