// The signed-in person's switch for the route picture above the schedule editor, kept server-side in the
// shared per-staff preference store. The person is resolved from the ContactID claim, never sent.
import { request } from './api';

export async function getChainPictureEnabled(): Promise<boolean> {
  const result = await request<{ enabled: boolean }>('/chain-picture-preference');
  return result?.enabled === true;
}

export async function saveChainPictureEnabled(enabled: boolean): Promise<void> {
  await request<void>('/chain-picture-preference', {
    method: 'PUT',
    body: JSON.stringify({ enabled }),
    headers: { 'Content-Type': 'application/json' },
  });
}
