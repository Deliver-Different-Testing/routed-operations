import { useState, useEffect } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ActionIcon, Box, Group, Text, Tooltip } from '@mantine/core';
import { routeViewerService } from '../../services/routeViewerService';
import classes from './PodPhotoCarousel.module.css';

// POD photo carousel for the Route Viewer Detail pane. Fetches
// `List<byte[]>` from GET /api/runviewer/jobs/pod-photos which
// System.Text.Json serialises to `string[]` (base64). Wraps each entry
// with `data:image/jpeg;base64,` for the img src. Renders 0-N photos
// with prev / next navigation + click-to-enlarge lightbox.
//
// Silent-empty behaviour: shows nothing (returns null) when a job has
// no photos yet. That keeps the Detail pane visually clean until POD
// is actually recorded.
//
// Cheetah R4 (2026-11-28): a CAPS route job has no tblBulkJob row, so
// with no bulkJobId the carousel reads GET /api/runviewer/jobs/pod-media
// by tucJob id instead. That covers the parent and every child leg
// (delivery photo, signature, pickup photo) and labels each slide with
// its leg. Jobs that have a bulkJobId keep the original read.

interface Props {
  bulkJobId: number | null;
  /** tucJob id; used only when there is no bulkJobId. */
  jobId?: number | null;
}

interface Slide {
  data: string;
  label: string | null;
}

export function PodPhotoCarousel({ bulkJobId, jobId }: Props) {
  const [idx, setIdx] = useState(0);
  const [lightbox, setLightbox] = useState(false);
  const byBulk = bulkJobId != null && bulkJobId > 0;
  const byJob = !byBulk && jobId != null && jobId > 0;
  const q = useQuery<Slide[]>({
    queryKey: byBulk ? ['rv-pod-photos', bulkJobId] : ['rv-pod-media', jobId],
    queryFn: async () => byBulk
      ? (await routeViewerService.getPodPhotos(bulkJobId!)).map((data) => ({ data, label: null }))
      : (await routeViewerService.getPodMedia(jobId!)).map((m) => ({
          data: m.data,
          label: [m.jobNumber, m.kind].filter(Boolean).join(' ') || null,
        })),
    enabled: byBulk || byJob,
    staleTime: 60_000,
  });

  // Reset the visible slide whenever the job changes.
  useEffect(() => { setIdx(0); setLightbox(false); }, [bulkJobId, jobId]);

  useEffect(() => {
    if (!lightbox) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setLightbox(false); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [lightbox]);

  const photos = q.data ?? [];
  if (!(byBulk || byJob) || photos.length === 0) return null;

  const slide = photos[Math.min(idx, photos.length - 1)];
  const current = slide.data;
  const prev = () => setIdx((i) => (i - 1 + photos.length) % photos.length);
  const next = () => setIdx((i) => (i + 1) % photos.length);

  return (
    <>
      <Box bd="1px solid var(--dd-outline-variant)" bdrs="sm" mx={8} mb={8} className={classes.c1}>
        <Group gap={8} wrap="nowrap" px="sm" py={6} tt="uppercase" fw={500} className={classes.c2}>
          <span>POD Photos</span>
          <Text component="span" className={classes.c3}>{idx + 1} / {photos.length}</Text>
          {slide.label && <Text component="span" className={classes.c4}>{slide.label}</Text>}
          <Group gap={4} wrap="nowrap" ml="auto">
            {photos.length > 1 && (
              <>
                <Tooltip label="Previous"><ActionIcon variant="default" size="sm"
                  type="button"
                  onClick={prev}
                  aria-label="Previous"
                >
                  ◀
                </ActionIcon></Tooltip>
                <Tooltip label="Next"><ActionIcon variant="default" size="sm"
                  type="button"
                  onClick={next}
                  aria-label="Next"
                >
                  ▶
                </ActionIcon></Tooltip>
              </>
            )}
          </Group>
        </Group>
        <Group gap={0} justify="center" wrap="nowrap" p="sm" className={classes.c5}>
          <img
            src={`data:image/jpeg;base64,${current}`}
            alt={`POD photo ${idx + 1}`}
            className={classes.c6}
            onClick={() => setLightbox(true)}
            title="Click to enlarge"
          />
        </Group>
      </Box>

      {lightbox && (
        <Group
          gap={0} justify="center" wrap="nowrap" pos="fixed" inset={0} p={24} className={classes.c7}
          onClick={() => setLightbox(false)}
        >
          <img
            src={`data:image/jpeg;base64,${current}`}
            alt={`POD photo ${idx + 1} full size`}
            className={classes.c8}
          />
        </Group>
      )}
    </>
  );
}
