import { describe, expect, it, vi } from 'vitest';
import { fireEvent, screen } from '@testing-library/react';
import { renderWithProviders } from '../../test/renderWithProviders';
import { KmRatedReviewModal } from './KmRatedReviewModal';
import { initialWizardState, wizardReducer, type WizardState } from './wizardState';

function seed(state?: Partial<WizardState>): WizardState {
  return { ...initialWizardState(), ...state };
}

const kmRow = (i: number) =>
  ({
    jobNumber: `J-${i}`,
    toAddress: `${i} High St`,
    toSuburb: 'Newton',
    toPostCode: '1010',
    toCity: 'Boston',
    toZipCode: '02110',
    amount: 12.34,
    errorMessage: null,
  }) as any;

describe('KmRatedReviewModal', () => {
  const noop = vi.fn();

  it('renders nothing when open=false', () => {
    renderWithProviders(
      <KmRatedReviewModal
        open={false}
        state={seed()}
        dispatch={noop}
        onUploadSelected={noop}
        onSkip={noop}
        onCancel={noop}
        importing={false}
      />
    );
    expect(screen.queryByText(/Confirm km-rated jobs/)).not.toBeInTheDocument();
  });

  it('shows a failed upload reason in the dialog, because the dialog stays open and the toast does not', () => {
    renderWithProviders(
      <KmRatedReviewModal
        open
        state={seed({
          kmRatedRows: [kmRow(1)],
          kmRatedSelected: new Set([0]),
          importError: 'Import failed and was rolled back, no jobs were saved. Boom',
        })}
        dispatch={noop}
        onUploadSelected={noop}
        onSkip={noop}
        onCancel={noop}
        importing={false}
      />
    );
    expect(screen.getByTestId('km-import-error')).toHaveTextContent('rolled back, no jobs were saved');
  });

  it('shows a no-rate row unticked with its reason and a blank amount', () => {
    const noRate = { ...kmRow(2), amount: null, errorMessage: 'No rate for Same Day to 64030' };
    renderWithProviders(
      <KmRatedReviewModal
        open
        state={seed({ kmRatedRows: [kmRow(1), noRate], kmRatedSelected: new Set([0]) })}
        dispatch={noop}
        onUploadSelected={noop}
        onSkip={noop}
        onCancel={noop}
        importing={false}
      />
    );
    const row = screen.getByText('No rate for Same Day to 64030').closest('tr')!;
    expect(row.querySelector('input[type="checkbox"]')).not.toBeChecked();
    expect(row).toHaveTextContent('-');
    expect(screen.getByText(/Upload selected \(1\)/)).toBeInTheDocument();
  });

  // F11: the server refuses to book a no-rate row, so the copy must not
  // promise every row "will be booked". NZ rows never carry a reason, so the
  // NZ text stays exactly as it was.
  it('says no-rate rows will not be booked only when a row has a reason', () => {
    const props = { dispatch: noop, onUploadSelected: noop, onSkip: noop, onCancel: noop, importing: false };
    const noRate = { ...kmRow(2), amount: null, errorMessage: 'No rate for Same Day to 64030' };
    const { unmount } = renderWithProviders(
      <KmRatedReviewModal open {...props} state={seed({ kmRatedRows: [kmRow(1), noRate], kmRatedSelected: new Set([0]) })} />
    );
    expect(screen.getByTestId('km-no-rate-note')).toHaveTextContent('Rows with no rate (reason shown) will not be booked');
    unmount();

    renderWithProviders(
      <KmRatedReviewModal open {...props} state={seed({ kmRatedRows: [kmRow(1)], kmRatedSelected: new Set([0]) })} />
    );
    expect(screen.queryByTestId('km-no-rate-note')).not.toBeInTheDocument();
    expect(screen.getByText(/They will be booked at the km-rated price shown\. Untick any rows you do not want to book; they will appear on the summary as unimported\./)).toBeInTheDocument();
  });

  it('renders the header, table headers and empty-body notice when there are no rows', () => {
    renderWithProviders(
      <KmRatedReviewModal
        open
        state={seed({ kmRatedRows: [], kmRatedSelected: new Set() })}
        dispatch={noop}
        onUploadSelected={noop}
        onSkip={noop}
        onCancel={noop}
        importing={false}
      />
    );
    expect(screen.getByText(/Confirm km-rated jobs/)).toBeInTheDocument();
    expect(screen.getByText(/No km-rated rows to review/)).toBeInTheDocument();
  });

  it('lists every row and initially selected count matches selection set size', () => {
    const rows = [kmRow(1), kmRow(2)];
    renderWithProviders(
      <KmRatedReviewModal
        open
        state={seed({ kmRatedRows: rows, kmRatedSelected: new Set([0, 1]) })}
        dispatch={noop}
        onUploadSelected={noop}
        onSkip={noop}
        onCancel={noop}
        importing={false}
      />
    );
    expect(screen.getByText('J-1')).toBeInTheDocument();
    expect(screen.getByText('J-2')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Upload selected \(2\)/ })).toBeInTheDocument();
  });

  it('toggle-all fires SET_ALL_KMRATED_SELECTED with the inverse selected state', () => {
    const dispatch = vi.fn();
    renderWithProviders(
      <KmRatedReviewModal
        open
        state={seed({ kmRatedRows: [kmRow(1)], kmRatedSelected: new Set([0]) })}
        dispatch={dispatch}
        onUploadSelected={noop}
        onSkip={noop}
        onCancel={noop}
        importing={false}
      />
    );
    fireEvent.click(screen.getByLabelText('Toggle all'));
    expect(dispatch).toHaveBeenCalledWith({ type: 'SET_ALL_KMRATED_SELECTED', selected: false });
  });

  it('per-row checkbox toggle dispatches TOGGLE_KMRATED_ROW', () => {
    const dispatch = vi.fn();
    renderWithProviders(
      <KmRatedReviewModal
        open
        state={seed({ kmRatedRows: [kmRow(1), kmRow(2)], kmRatedSelected: new Set([0, 1]) })}
        dispatch={dispatch}
        onUploadSelected={noop}
        onSkip={noop}
        onCancel={noop}
        importing={false}
      />
    );
    // Row checkboxes: index 0 is the toggle-all, 1+ are per-row.
    const checkboxes = screen.getAllByRole('checkbox');
    fireEvent.click(checkboxes[1]);
    expect(dispatch).toHaveBeenCalledWith({ type: 'TOGGLE_KMRATED_ROW', index: 0 });
  });

  it('Upload selected calls onUploadSelected with the deselected rows', () => {
    const rows = [kmRow(1), kmRow(2), kmRow(3)];
    const onUploadSelected = vi.fn();
    renderWithProviders(
      <KmRatedReviewModal
        open
        state={seed({ kmRatedRows: rows, kmRatedSelected: new Set([0]) })}
        dispatch={noop}
        onUploadSelected={onUploadSelected}
        onSkip={noop}
        onCancel={noop}
        importing={false}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: /Upload selected/ }));
    expect(onUploadSelected).toHaveBeenCalledTimes(1);
    // Rows 1 and 2 (index 1 and 2) are deselected.
    const deselected = onUploadSelected.mock.calls[0][0];
    expect(deselected).toHaveLength(2);
    expect(deselected[0].jobNumber).toBe('J-2');
    expect(deselected[1].jobNumber).toBe('J-3');
  });

  it('Skip km-rated button calls onSkip', () => {
    const onSkip = vi.fn();
    renderWithProviders(
      <KmRatedReviewModal
        open
        state={seed({ kmRatedRows: [kmRow(1)], kmRatedSelected: new Set([0]) })}
        dispatch={noop}
        onUploadSelected={noop}
        onSkip={onSkip}
        onCancel={noop}
        importing={false}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: /Skip km-rated/ }));
    expect(onSkip).toHaveBeenCalled();
  });

  it('Cancel button fires onCancel', () => {
    const onCancel = vi.fn();
    renderWithProviders(
      <KmRatedReviewModal
        open
        state={seed()}
        dispatch={noop}
        onUploadSelected={noop}
        onSkip={noop}
        onCancel={onCancel}
        importing={false}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onCancel).toHaveBeenCalled();
  });

  it('Upload button is disabled when no rows are selected', () => {
    renderWithProviders(
      <KmRatedReviewModal
        open
        state={seed({ kmRatedRows: [kmRow(1)], kmRatedSelected: new Set() })}
        dispatch={noop}
        onUploadSelected={noop}
        onSkip={noop}
        onCancel={noop}
        importing={false}
      />
    );
    expect(screen.getByRole('button', { name: /Upload selected \(0\)/ })).toBeDisabled();
  });

  it('shows Uploading... label when importing=true', () => {
    renderWithProviders(
      <KmRatedReviewModal
        open
        state={seed({ kmRatedRows: [kmRow(1)], kmRatedSelected: new Set([0]) })}
        dispatch={noop}
        onUploadSelected={noop}
        onSkip={noop}
        onCancel={noop}
        importing
      />
    );
    expect(screen.getByRole('button', { name: 'Uploading...' })).toBeDisabled();
  });

  it('Export CSV writes the original source rows with Amount as column A', async () => {
    const originalCreate = URL.createObjectURL;
    const createObjectURL = vi.fn((_: Blob) => 'blob:x');
    (URL as any).createObjectURL = createObjectURL;
    (URL as any).revokeObjectURL = vi.fn();
    try {
      renderWithProviders(
        <KmRatedReviewModal
          open
          state={seed({
            parsed: {
              headers: ['Ref', 'Street', 'PC', 'Notes'],
              rows: [
                { Ref: 'R0', Street: '0 High St', PC: '1010', Notes: 'x' },
                { Ref: 'R1', Street: '1 High St', PC: '1010', Notes: 'ring, twice' },
              ],
            },
            mapping: { toAddress: 'Street', toPostCode: 'PC' },
            kmRatedRows: [kmRow(1), kmRow(2)],
            kmRatedSelected: new Set([0, 1]),
            // Row 2 could not be traced: laid out from the server copy.
            kmRatedSourceRows: [1, null],
          })}
          dispatch={noop}
          onUploadSelected={noop}
          onSkip={noop}
          onCancel={noop}
          importing={false}
        />
      );
      expect(screen.getByText(/re-evaluate the amount on re-import/)).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: /Export CSV/ }));
      expect(createObjectURL).toHaveBeenCalled();
      // jsdom's Blob has no .text(); read it the FileReader way.
      const csv = await new Promise<string>((resolve) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.readAsText(createObjectURL.mock.calls[0][0]);
      });
      expect(csv.replace(/^﻿/, '').split('\r\n')).toEqual([
        'Amount,Ref,Street,PC,Notes',
        '12.34,R1,1 High St,1010,"ring, twice"',
        '12.34,,2 High St,1010,',
      ]);
    } finally {
      (URL as any).createObjectURL = originalCreate;
    }
  });

  it('Export CSV is disabled without the parsed source file', () => {
    renderWithProviders(
      <KmRatedReviewModal
        open
        state={seed({ kmRatedRows: [kmRow(1)], kmRatedSelected: new Set([0]) })}
        dispatch={noop}
        onUploadSelected={noop}
        onSkip={noop}
        onCancel={noop}
        importing={false}
      />
    );
    expect(screen.getByRole('button', { name: /Export CSV/ })).toBeDisabled();
  });
  // Kevin 2026-10-29: arriving here straight after a successful import and
  // seeing only the three rows that need a decision reads as "nothing
  // imported". Say what already landed.
  describe('already-imported banner', () => {
    const withProgress = (imported: number, rowCount: number) =>
      seed({
        kmRatedRows: Array.from({ length: rowCount }, (_, i) => kmRow(i)),
        kmRatedSelected: new Set(Array.from({ length: rowCount }, (_, i) => i)),
        depots: [{ depotId: 7, depotName: 'Napier', jobIndexes: [0, 1, 2] }],
        selectedRegions: new Set(['7']),
        currentDepotIndex: 0,
        perDepotResults: [{ depotId: 7, imported, failed: 0 }],
      });

    function render(state: WizardState) {
      renderWithProviders(
        <KmRatedReviewModal
          open
          state={state}
          dispatch={noop}
          onUploadSelected={noop}
          onSkip={noop}
          onCancel={noop}
          importing={false}
        />
      );
    }

    it('names the depot and the counts that already went to the server', () => {
      render(withProgress(20, 3));
      const banner = screen.getByTestId('km-already-imported');
      expect(banner.textContent).toContain('20 of 23 jobs');
      expect(banner.textContent).toContain('Napier');
      expect(banner.textContent).toContain('imported successfully');
      expect(banner.textContent).toContain('3 below');
    });

    it('reads correctly for a single remaining row', () => {
      render(withProgress(20, 1));
      const banner = screen.getByTestId('km-already-imported');
      expect(banner.textContent).toContain('20 of 21 jobs');
      expect(banner.textContent).toContain('is rated by distance');
    });

    it('stays hidden when nothing has imported yet', () => {
      render(withProgress(0, 3));
      expect(screen.queryByTestId('km-already-imported')).not.toBeInTheDocument();
    });
  });

  it('Toggle all clears the selection once every rated row is ticked, even with a no-rate row present', () => {
    const rated = { ...kmRow(1), amount: 50 };
    const noRate = { ...kmRow(2), amount: null, errorMessage: 'No rate for Same Day to 10001' };
    let state: WizardState = wizardReducer(initialWizardState(), { type: 'SET_KMRATED', rows: [rated, noRate] } as any);
    state = wizardReducer(state, { type: 'SET_ALL_KMRATED_SELECTED', selected: true });
    expect([...state.kmRatedSelected]).toEqual([0]);

    const dispatch = vi.fn();
    renderWithProviders(
      <KmRatedReviewModal open state={state} dispatch={dispatch} onUploadSelected={vi.fn()} onSkip={vi.fn()} onCancel={vi.fn()} importing={false} />
    );
    const header = screen.getByLabelText('Toggle all') as HTMLInputElement;
    expect(header.checked).toBe(true);
    fireEvent.click(header);
    expect(dispatch).toHaveBeenCalledWith({ type: 'SET_ALL_KMRATED_SELECTED', selected: false });
  });

  it('Toggle all is not "all selected" while a rated row is still unticked (a no-rate row ticked by hand)', () => {
    const rated1 = { ...kmRow(1), amount: 50 };
    const rated2 = { ...kmRow(2), amount: 60 };
    const noRate = { ...kmRow(3), amount: null, errorMessage: 'No rate for Same Day to 10001' };
    let state: WizardState = wizardReducer(initialWizardState(), { type: 'SET_KMRATED', rows: [rated1, rated2, noRate] } as any);
    // SET_KMRATED preselects the rated rows {0, 1}: untick row 1, tick the no-rate row by hand.
    state = wizardReducer(state, { type: 'TOGGLE_KMRATED_ROW', index: 1 } as any);
    state = wizardReducer(state, { type: 'TOGGLE_KMRATED_ROW', index: 2 } as any);
    expect([...state.kmRatedSelected].sort()).toEqual([0, 2]);

    const dispatch = vi.fn();
    renderWithProviders(
      <KmRatedReviewModal open state={state} dispatch={dispatch} onUploadSelected={vi.fn()} onSkip={vi.fn()} onCancel={vi.fn()} importing={false} />
    );
    const header = screen.getByLabelText('Toggle all') as HTMLInputElement;
    expect(header.checked).toBe(false);
    fireEvent.click(header);
    expect(dispatch).toHaveBeenCalledWith({ type: 'SET_ALL_KMRATED_SELECTED', selected: true });
  });
});
