import { describe, expect, it, vi } from 'vitest';
import { screen, waitFor, fireEvent } from '@testing-library/react';
import { renderWithProviders } from '../../test/renderWithProviders';
import FileUploadZone from './FileUploadZone';

function makeFile(name = 'a.csv', type = 'text/csv', size = 12) {
  return new File(['x'.repeat(size)], name, { type });
}

const fileInput = (container: HTMLElement) =>
  container.querySelector('input[type="file"]') as HTMLInputElement;

describe('FileUploadZone', () => {
  it('renders the default empty prompt', () => {
    renderWithProviders(<FileUploadZone onFileSelected={() => {}} />);
    expect(screen.getByText(/Drop your file here or click to browse/)).toBeInTheDocument();
    expect(screen.getByText(/Supports \.csv, \.xlsx, \.xlsm/)).toBeInTheDocument();
  });

  it('shows the parsing spinner label when isLoading is true', () => {
    renderWithProviders(<FileUploadZone onFileSelected={() => {}} isLoading />);
    expect(screen.getByText('Parsing file...')).toBeInTheDocument();
  });

  it('shows the selected-file display and formats sizes', () => {
    const { rerender } = renderWithProviders(<FileUploadZone onFileSelected={() => {}} fileName="report.csv" fileSize={512} />);
    expect(screen.getByText('report.csv')).toBeInTheDocument();
    expect(screen.getByText('512 B')).toBeInTheDocument();
    expect(screen.getByText('Click or drop to replace')).toBeInTheDocument();
    rerender(<FileUploadZone onFileSelected={() => {}} fileName="x" fileSize={1500} />);
    expect(screen.getByText('1.5 KB')).toBeInTheDocument();
    rerender(<FileUploadZone onFileSelected={() => {}} fileName="x" fileSize={2 * 1048576} />);
    expect(screen.getByText('2.0 MB')).toBeInTheDocument();
  });

  it('does not render size when fileSize is null', () => {
    renderWithProviders(<FileUploadZone onFileSelected={() => {}} fileName="only-name.csv" fileSize={null} />);
    expect(screen.queryByText(/KB|MB/)).not.toBeInTheDocument();
  });

  it('marks the zone aria-disabled when disabled or loading', () => {
    const a = renderWithProviders(<FileUploadZone onFileSelected={() => {}} disabled />);
    expect(screen.getByLabelText('Upload file drop zone')).toHaveAttribute('aria-disabled', 'true');
    a.unmount();
    renderWithProviders(<FileUploadZone onFileSelected={() => {}} isLoading />);
    expect(screen.getByLabelText('Upload file drop zone')).toHaveAttribute('aria-disabled', 'true');
  });

  it('emits the file chosen through the picker', async () => {
    const onSelected = vi.fn();
    const { container } = renderWithProviders(<FileUploadZone onFileSelected={onSelected} />);
    fireEvent.change(fileInput(container), { target: { files: [makeFile('picked.csv')] } });
    await waitFor(() => expect(onSelected).toHaveBeenCalledTimes(1));
    expect(onSelected.mock.calls[0][0].name).toBe('picked.csv');
  });

  it('emits a dropped xlsx file', async () => {
    const onSelected = vi.fn();
    renderWithProviders(<FileUploadZone onFileSelected={onSelected} />);
    const zone = screen.getByLabelText('Upload file drop zone');
    const file = makeFile('dropped.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    fireEvent.drop(zone, { dataTransfer: { files: [file], items: [{ kind: 'file', type: file.type, getAsFile: () => file }], types: ['Files'] } });
    await waitFor(() => expect(onSelected).toHaveBeenCalledTimes(1));
    expect(onSelected.mock.calls[0][0].name).toBe('dropped.xlsx');
  });

  it('does not emit when disabled', async () => {
    const onSelected = vi.fn();
    const { container } = renderWithProviders(<FileUploadZone onFileSelected={onSelected} disabled />);
    fireEvent.change(fileInput(container), { target: { files: [makeFile()] } });
    await new Promise((r) => setTimeout(r, 50));
    expect(onSelected).not.toHaveBeenCalled();
  });
});
