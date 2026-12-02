import { useState, useEffect } from 'react';
import { useQuery } from '@tanstack/react-query';
import { routeViewerService } from '../../services/routeViewerService';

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
      <div className="border border-[color:var(--mantine-color-default-border)] rounded bg-[color:var(--mantine-color-body)] mx-2 mb-2">
        <div className="px-3 py-1.5 border-b border-[color:var(--mantine-color-default-border)] text-[10px] uppercase tracking-wide text-[color:var(--mantine-color-dimmed)] font-medium flex items-center gap-2">
          <span>POD Photos</span>
          <span className="text-[color:var(--mantine-color-text)]">{idx + 1} / {photos.length}</span>
          {slide.label && <span className="normal-case text-[color:var(--mantine-color-text)]">{slide.label}</span>}
          <div className="ml-auto flex items-center gap-1">
            {photos.length > 1 && (
              <>
                <button
                  type="button"
                  onClick={prev}
                  className="px-2 py-0.5 text-xs border border-[color:var(--mantine-color-default-border)] rounded hover:bg-[color:var(--dd-surface-container)]"
                  title="Previous"
                >
                  ◀
                </button>
                <button
                  type="button"
                  onClick={next}
                  className="px-2 py-0.5 text-xs border border-[color:var(--mantine-color-default-border)] rounded hover:bg-[color:var(--dd-surface-container)]"
                  title="Next"
                >
                  ▶
                </button>
              </>
            )}
          </div>
        </div>
        <div className="p-3 flex items-center justify-center bg-[color:color-mix(in_srgb,var(--dd-surface-container)_40%,transparent)]">
          <img
            src={`data:image/jpeg;base64,${current}`}
            alt={`POD photo ${idx + 1}`}
            className="max-h-64 cursor-zoom-in rounded border border-[color:var(--mantine-color-default-border)]"
            onClick={() => setLightbox(true)}
            title="Click to enlarge"
          />
        </div>
      </div>

      {lightbox && (
        <div
          className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-6 cursor-zoom-out"
          onClick={() => setLightbox(false)}
        >
          <img
            src={`data:image/jpeg;base64,${current}`}
            alt={`POD photo ${idx + 1} full size`}
            className="max-h-full max-w-full object-contain"
          />
        </div>
      )}
    </>
  );
}
