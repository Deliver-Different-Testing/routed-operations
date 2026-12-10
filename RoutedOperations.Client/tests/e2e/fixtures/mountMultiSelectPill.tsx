// Mounts MultiSelectPill on its own for text-truncation.spec.ts. The pill has
// no page that renders it today, so the spec imports this module through the
// Vite dev server and renders the pill into a fixed-width box.
import { createRoot } from 'react-dom/client';
import { MantineProvider } from '@mantine/core';
import { MultiSelectPill } from '../../../src/components/route-viewer/MultiSelectPill';

export function mount(host: HTMLElement, label: string) {
  createRoot(host).render(
    <MantineProvider>
      <MultiSelectPill label="Client" options={[{ id: 1, label }]} selected={[1]} onChange={() => {}} />
    </MantineProvider>,
  );
}
