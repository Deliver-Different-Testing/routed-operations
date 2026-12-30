import { describe, expect, it, vi } from 'vitest';
import { act, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { renderWithProviders } from '../test/renderWithProviders';
import { Modal } from '../components/common/Modal';
import { DrawerShell } from '../components/dialog/DrawerShell';
import { useConfirm } from './ConfirmContext';

// Esc on a confirm must answer only that confirm. Every Mantine modal listens
// for Esc on the window, so without an escape layer on the confirm the panel
// underneath (here a plain Modal, as ScheduleDetailModal was, and a Modal
// under a dirty DrawerShell, the case FE1 found) closed as well.

function Harness({ onModalClose, withDrawer = false }: { onModalClose: () => void; withDrawer?: boolean }) {
  const confirm = useConfirm();
  const [answer, setAnswer] = useState('none');
  const [drawerOpen, setDrawerOpen] = useState(withDrawer);
  return (
    <>
      <Modal open onClose={onModalClose} title="Underneath">
        <button type="button" onClick={() => { void confirm('Really?').then((v) => setAnswer(String(v))); }}>
          Ask
        </button>
        <span data-testid="answer">{answer}</span>
      </Modal>
      {withDrawer && (
        <DrawerShell opened={drawerOpen} onClose={() => setDrawerOpen(false)} panelKey="esc-test" title="Stacked" dirty>
          <span data-testid="drawer-body">drawer</span>
        </DrawerShell>
      )}
    </>
  );
}

// The browser's focus trap moves focus into the confirm; jsdom has no layout,
// so Mantine finds nothing tabbable and focus stays put. Do it by hand.
function focusInConfirm() {
  const dialogs = screen.getAllByRole('dialog');
  const top = dialogs[dialogs.length - 1];
  act(() => { top.querySelector<HTMLElement>('button')?.focus(); });
}

describe('ConfirmContext Esc', () => {
  it('Esc on a confirm answers it and leaves the modal underneath open', async () => {
    const onModalClose = vi.fn();
    const user = userEvent.setup();
    renderWithProviders(<Harness onModalClose={onModalClose} />);
    await user.click(screen.getByRole('button', { name: 'Ask' }));
    expect(await screen.findByText('Really?')).toBeInTheDocument();
    focusInConfirm();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByText('Really?')).not.toBeInTheDocument());
    expect(screen.getByTestId('answer')).toHaveTextContent('false');
    expect(onModalClose).not.toHaveBeenCalled();
  });

  it('Esc on the discard question of a stacked drawer closes neither the drawer nor the modal below', async () => {
    const onModalClose = vi.fn();
    const user = userEvent.setup();
    renderWithProviders(<Harness onModalClose={onModalClose} withDrawer />);
    expect(await screen.findByTestId('drawer-body')).toBeInTheDocument();
    // Esc inside the dirty drawer asks the discard question.
    act(() => { screen.getByTestId('drawer-body').closest<HTMLElement>('[data-drawer-panel]')?.focus(); });
    await user.keyboard('{Escape}');
    expect(await screen.findByText('Discard unsaved changes?')).toBeInTheDocument();
    focusInConfirm();
    // Esc on the question means Keep editing.
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByText('Discard unsaved changes?')).not.toBeInTheDocument());
    expect(screen.getByTestId('drawer-body')).toBeInTheDocument();
    expect(onModalClose).not.toHaveBeenCalled();
  });

  it('Esc with no confirm open still closes the plain modal', async () => {
    const onModalClose = vi.fn();
    const user = userEvent.setup();
    renderWithProviders(<Harness onModalClose={onModalClose} />);
    await user.click(screen.getByRole('button', { name: 'Ask' }));
    await user.click(await screen.findByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByText('Really?')).not.toBeInTheDocument());
    act(() => { screen.getByRole('button', { name: 'Ask' }).focus(); });
    await user.keyboard('{Escape}');
    expect(onModalClose).toHaveBeenCalledTimes(1);
  });
});
