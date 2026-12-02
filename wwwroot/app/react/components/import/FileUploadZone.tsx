import { useCallback, useRef, useState } from 'react';
import { Loader, Paper, Stack, Text } from '@mantine/core';

/**
 * FileUploadZone - drop zone + click-to-browse for BulkImport.
 *
 * Ported from Configurator (components/import/FileUploadZone.tsx) with:
 *   - `.xlsm` added to the accept list (RoutedOperations parses macro-
 *     enabled workbooks server-side via ClosedXML).
 *   - Emoji icons removed - clashes with the RoutedOperations cockpit
 *     look. Replaced with plain-text labels + a small SVG glyph.
 *   - "Parsing" spinner label reads "Parsing file..." (parity with the
 *     original inline label at BulkImport.tsx panel 1).
 *   - `disabled` prop threads through to the hidden input so the picker
 *     stays inert while a parse is in flight.
 *
 * State kept local: `isDragOver`. `selectedFile` display comes from
 * the parent (BulkImport owns the parsed-file state and needs to reset
 * it on Reset), so the confirmation block is driven by the `fileName` +
 * `fileSize` props rather than internal state.
 */
interface Props {
  onFileSelected: (file: File) => void;
  isLoading?: boolean;
  fileName?: string | null;
  fileSize?: number | null;
  disabled?: boolean;
}

export default function FileUploadZone({
  onFileSelected,
  isLoading = false,
  fileName = null,
  fileSize = null,
  disabled = false,
}: Props) {
  const [isDragOver, setIsDragOver] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const handleFile = useCallback((file: File) => {
    onFileSelected(file);
  }, [onFileSelected]);

  const onDrop = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    setIsDragOver(false);
    if (disabled || isLoading) return;
    const file = e.dataTransfer.files[0];
    if (file) handleFile(file);
  }, [handleFile, disabled, isLoading]);

  const formatSize = (bytes: number) => {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1048576) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / 1048576).toFixed(1)} MB`;
  };

  const inert = disabled || isLoading;

  return (
    <Paper
      onDrop={onDrop}
      onDragOver={(e: React.DragEvent) => { e.preventDefault(); if (!inert) setIsDragOver(true); }}
      onDragLeave={() => setIsDragOver(false)}
      onClick={() => !inert && inputRef.current?.click()}
      role="button"
      tabIndex={inert ? -1 : 0}
      onKeyDown={(e: React.KeyboardEvent) => {
        if (inert) return;
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          inputRef.current?.click();
        }
      }}
      p="xl"
      radius="md"
      ta="center"
      aria-label="Upload file drop zone"
      aria-disabled={inert}
      style={{
        border: `2px dashed ${isDragOver ? 'var(--mantine-primary-color-filled)' : 'var(--dd-outline-variant)'}`,
        background: isDragOver ? 'var(--mantine-primary-color-light)' : undefined,
        cursor: inert ? 'not-allowed' : 'pointer',
        opacity: inert ? 0.6 : 1,
        transition: 'border-color 120ms, background 120ms',
      }}
    >
      <input
        ref={inputRef}
        type="file"
        accept=".csv,text/csv,.xlsx,.xlsm,.xls,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (f) handleFile(f);
        }}
        style={{ display: 'none' }}
        disabled={inert}
      />

      {isLoading ? (
        <Stack align="center" gap="sm">
          <Loader size="md" />
          <Text fw={500} fz="sm" c="dimmed">Parsing file...</Text>
        </Stack>
      ) : fileName ? (
        <Stack align="center" gap={8}>
          <FileIcon />
          <div>
            <Text fw={600} fz="sm">{fileName}</Text>
            {typeof fileSize === 'number' && <Text fz="xs" c="dimmed">{formatSize(fileSize)}</Text>}
          </div>
          <Text fz={11} c="dimmed">Click or drop to replace</Text>
        </Stack>
      ) : (
        <Stack align="center" gap={8}>
          <UploadIcon />
          <Text fw={600} fz="sm">Drop your file here or click to browse</Text>
          <Text fz="xs" c="dimmed">Supports .csv, .xlsx, .xlsm (up to 20 MB, 10,000 rows)</Text>
        </Stack>
      )}
    </Paper>
  );
}

function UploadIcon() {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      width={36} height={36} style={{ color: 'var(--mantine-primary-color-filled)' }}
      aria-hidden="true"
    >
      <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
      <polyline points="17 8 12 3 7 8" />
      <line x1="12" y1="3" x2="12" y2="15" />
    </svg>
  );
}

function FileIcon() {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      width={32} height={32} style={{ color: 'var(--mantine-color-green-filled)' }}
      aria-hidden="true"
    >
      <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
      <polyline points="14 2 14 8 20 8" />
      <polyline points="9 15 11 17 15 13" />
    </svg>
  );
}
