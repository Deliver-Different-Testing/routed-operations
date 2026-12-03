// Per-user saved box layouts, one row per named layout per page. The current
// user is resolved server-side from the ContactID claim, so only the page and
// the layout set are sent.
import { request } from './api';
import type { BoxLayoutDto } from '../types/boxLayout';

/** The person's saved layouts for the page (excludes the shipped Default). */
export async function getLayouts(page: string): Promise<BoxLayoutDto[]> {
  const layouts = await request<BoxLayoutDto[]>(`/box-layouts?page=${encodeURIComponent(page)}`);
  return layouts ?? [];
}

/** Replaces the person's layouts for the page (upsert + delete-missing). */
export async function saveLayouts(page: string, layouts: BoxLayoutDto[]): Promise<void> {
  await request<void>('/box-layouts', { method: 'PUT', body: JSON.stringify({ page, layouts }), headers: { 'Content-Type': 'application/json' } });
}
