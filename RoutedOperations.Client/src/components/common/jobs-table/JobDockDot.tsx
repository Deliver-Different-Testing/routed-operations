import { Box } from '@mantine/core';
import { jobDockStateColor, jobDockStatusLabel, type JobDockStatus } from '../../../lib/jobDockState';

/**
 * Route Builder Part 5 R5: the job status dot shown in the jobs tables of
 * Route Builder and Route Viewer. Same colours as the map pin fill
 * (styles/mantineTheme.ts jobDockStateColors), "H" on hold so the state does
 * not rely on colour alone. A job confirmed but not fully on dock keeps its
 * dock fill and gets a ring in the confirmed colour, as the map pin does.
 */
export function JobDockDot({ status, title }: { status: JobDockStatus; title?: string }) {
  const c = jobDockStateColor(status.state);
  const ring = status.confirmRing ? jobDockStateColor(status.confirmRing).fill : null;
  const label = jobDockStatusLabel(status);
  return (
    <Box
      component="span"
      role="img"
      aria-label={label}
      title={title ?? label}
      data-dock-state={status.state}
      data-confirm-ring={status.confirmRing}
      display="inline-flex"
      w={14}
      h={14}
      fz={9}
      fw={700}
      style={{
        borderRadius: '50%',
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: c.fill,
        color: c.text,
        verticalAlign: 'middle',
        ...(ring ? { boxShadow: `0 0 0 2px ${ring}` } : {}),
      }}
    >
      {status.state === 'onHold' ? 'H' : null}
    </Box>
  );
}
