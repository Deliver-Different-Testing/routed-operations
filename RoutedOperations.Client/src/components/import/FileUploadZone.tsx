import { FileCheck, Upload } from 'lucide-react';
import { Icon } from '../common/icon/Icon';
import { Loader, Stack, Text } from '@mantine/core';
import { Dropzone } from '@mantine/dropzone';
import { useToast } from '../../context/ToastContext';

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

const ACCEPT = {
  'text/csv': ['.csv'],
  'application/vnd.ms-excel': ['.xls', '.csv'],
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': ['.xlsx'],
  'application/vnd.ms-excel.sheet.macroEnabled.12': ['.xlsm'],
};

const formatSize = (bytes: number) => {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1048576) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1048576).toFixed(1)} MB`;
};

export default function FileUploadZone({
  onFileSelected,
  isLoading = false,
  fileName = null,
  fileSize = null,
  disabled = false,
}: Props) {
  const toast = useToast();
  const inert = disabled || isLoading;

  return (
    <Dropzone
      onDrop={(files) => { if (files[0]) onFileSelected(files[0]); }}
      onReject={() => toast.show('Unsupported file type. Use .csv, .xlsx or .xlsm.', 'warning')}
      accept={ACCEPT}
      multiple={false}
      disabled={inert}
      aria-label="Upload file drop zone"
      aria-disabled={inert}
      radius="md"
      p="xl"
      ta="center"
      styles={{ root: { opacity: inert ? 0.6 : 1, cursor: inert ? 'not-allowed' : 'pointer' } }}
    >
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
          <Text fz="xs" c="dimmed">Click or drop to replace</Text>
        </Stack>
      ) : (
        <Stack align="center" gap={8}>
          <UploadIcon />
          <Text fw={600} fz="sm">Drop your file here or click to browse</Text>
          <Text fz="xs" c="dimmed">Supports .csv, .xlsx, .xlsm (up to 20 MB, 10,000 rows)</Text>
        </Stack>
      )}
    </Dropzone>
  );
}

function UploadIcon() {
  return (
    <Icon lucide={Upload} size={36} style={{ color: 'var(--mantine-primary-color-filled)' }} aria-hidden />
  );
}

function FileIcon() {
  return (
    <Icon lucide={FileCheck} size={32} style={{ color: 'var(--mantine-color-green-filled)' }} aria-hidden />
  );
}
