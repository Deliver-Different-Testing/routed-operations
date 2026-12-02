import { useQuery } from '@tanstack/react-query';
import { routeViewerService } from '../../services/routeViewerService';
import { RvBox } from './RvBox';
import { Box, Text, Group } from '@mantine/core';
import classes from './RvClientIntelBox.module.css';

// Client Intel box (master Section 7.15.1). Right-column slim panel
// showing per-mobile delivery intel for the currently-selected job:
// dangerous-dog flag, access notes, and any photos on file. Read
// from RVW_stpClientIntel via /api/runviewer/jobs/client-intel and
// the sibling images endpoint.
//
// Empty when no mobile is available or no intel record exists on
// file - the box stays present so the operator sees a clear "no
// intel" state instead of the box disappearing.

interface Props {
  /** Mobile number to look up intel for. Comes from the currently
   *  selected job's DeliverToPhone / TrackingPhone. Empty string
   *  means "no job selected" - box renders an idle state. */
  mobile: string | null | undefined;
}

export function RvClientIntelBox({ mobile }: Props) {
  const enabled = !!mobile && mobile.trim().length > 0;
  const intelQ = useQuery({
    queryKey: ['rv-client-intel', mobile ?? ''],
    queryFn: () => routeViewerService.getClientIntel(mobile ?? ''),
    enabled,
    staleTime: 60_000,
  });
  const imagesQ = useQuery({
    queryKey: ['rv-client-intel-images', mobile ?? ''],
    queryFn: () => routeViewerService.getClientIntelImages(mobile ?? ''),
    enabled: enabled && (intelQ.data?.hasPhoto ?? false),
    staleTime: 60_000,
  });

  const intel = intelQ.data;

  return (
    <RvBox title="Client Intel">
      {!enabled && (
        <Box p="sm" fz="xs" className={classes.c1}>
          Select a job with a mobile number to view its client intel.
        </Box>
      )}
      {enabled && intelQ.isLoading && (
        <Box p="sm" fz="xs" className={classes.c1}>Loading intel...</Box>
      )}
      {enabled && !intelQ.isLoading && !intel && (
        <Box p="sm" fz="xs" className={classes.c1}>
          No intel on file for <Text component="span" className={classes.c2}>{mobile}</Text>.
        </Box>
      )}
      {enabled && intel && (
        <Box p="sm" fz="xs" className={classes.c3}>
          <Group gap={0} justify="space-between" wrap="nowrap">
            <Text component="span" className={classes.c1}>Mobile</Text>
            <Text component="span" className={classes.c2}>{intel.mobile ?? mobile}</Text>
          </Group>
          {intel.dog && (
            <Group gap={4} wrap="nowrap" px={8} py={4} bdrs="sm" fw={500} className={classes.c4}>
              <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
                <path d="M12 2 1 21h22L12 2zm0 6 6.6 11H5.4L12 8zm-1 3v4h2v-4h-2zm0 5v2h2v-2h-2z" />
              </svg>
              Dangerous Dog
            </Group>
          )}
          {intel.notes && (
            <Box className={classes.c5}>
              <Box className={classes.c1}>Notes</Box>
              <Box className={classes.c6}>{intel.notes}</Box>
            </Box>
          )}
          {intel.hasPhoto && imagesQ.data && imagesQ.data.length > 0 && (
            <Box className={classes.c7}>
              <Box className={classes.c1}>Photos ({imagesQ.data.length})</Box>
              <Group gap={4} align="stretch">
                {imagesQ.data.map((img, i) => (
                  <img
                    key={img.key ?? i}
                    src={img.photo ? `data:image/jpeg;base64,${img.photo}` : ''}
                    title={img.description ?? undefined}
                    alt={img.description ?? `intel-${i}`}
                    className={classes.c8}
                  />
                ))}
              </Group>
            </Box>
          )}
        </Box>
      )}
    </RvBox>
  );
}
