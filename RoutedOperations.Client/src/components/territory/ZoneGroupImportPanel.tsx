import { useState } from 'react';
import { Button } from '../common/Button';
import { useToast } from '../../context/ToastContext';
import { territoryService, type ZoneGroupImportPreview } from '../../services/territoryService';
import { ApiError, messageWithRef } from '../../services/api';
import { Checkbox, Box, Text, Group } from '@mantine/core';
import classes from './ZoneGroupImportPanel.module.css';
interface Props {
  groupId: number;
  /** 'postcode' on NZ, 'zip' on US. */
  memberWord: string;
  /** The uploaded file's text, sent again on apply so the server re-checks it. */
  csv: string;
  fileName: string;
  preview: ZoneGroupImportPreview;
  onApplied: () => void;
  onCancel: () => void;
  /** Re-run the preview against the group as it is now. Called after the
   *  server refuses an apply (most often because the group changed since
   *  this preview), so a second Apply does not fail on the same token. */
  onRefresh?: () => Promise<void>;
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/**
 * F4 (ZG3): the preview of a re-uploaded zone group export, and its apply.
 *
 * Nothing is written until Apply. A file with any bad row shows only the
 * errors, each naming its row, and offers no Apply at all (spec test 8).
 * Rows the file leaves out are listed separately and are removed only when
 * the "also remove" box is ticked (M0 I-6): removing coverage is the one
 * change here that cannot be seen on the sheet, so it is never implied.
 */
export function ZoneGroupImportPanel({ groupId, memberWord, csv, fileName, preview, onApplied, onCancel, onRefresh }: Props) {
  const toast = useToast();
  const [removeMissing, setRemoveMissing] = useState(false);
  const [applying, setApplying] = useState(false);

  const hasErrors = preview.errors.length > 0;
  const removing = removeMissing ? preview.removed.length : 0;
  const changes = preview.added.length + preview.moved.length + removing;

  const apply = async () => {
    setApplying(true);
    try {
      const r = (await territoryService.applyZoneGroupImport(groupId, {
        csv, token: preview.token, removeMissing,
      })).response;
      const parts = [
        r.added > 0 && `${r.added} added`,
        r.moved > 0 && `${r.moved} moved`,
        r.removed > 0 && `${r.removed} removed`,
      ].filter(Boolean).join(', ');
      toast.show(
        `Group updated from the file: ${parts}.`
          + (r.keptNotInFile > 0 ? ` ${plural(r.keptNotInFile, memberWord)} not in the file kept.` : ''),
        'success');
      onApplied();
    } catch (e) {
      // r3: only a stale token means the group changed, so only that one
      // re-runs the preview. Any other refusal says its own words.
      const refused = e instanceof ApiError && e.status === 400 && onRefresh != null
        && (e.body as { code?: string } | null)?.code === 'stale';
      toast.show(
        messageWithRef(e) + (refused ? ' The preview below now shows the group as it is.' : ''),
        'error');
      if (refused) {
        // Removal is confirmed again against the refreshed list.
        setRemoveMissing(false);
        try {
          await onRefresh();
        } catch (refreshError) {
          toast.show(messageWithRef(refreshError), 'error');
          onCancel();
        }
      }
    } finally {
      setApplying(false);
    }
  };

  return (
    <Box data-testid="pg-import-panel" bdrs="sm" bd="1px solid var(--dd-outline-variant)" px="sm" py={8} mb={8} fz="xs" className={classes.c1}>
      <Text component="p" fw={600} className={classes.c2}>Upload {fileName}</Text>

      {hasErrors ? (
        <Box data-testid="pg-import-errors" className={classes.c3}>
          <Text component="p" fw={600}>Nothing will be saved. Fix the file and upload it again:</Text>
          <ul className={classes.c4}>
            {preview.errors.map((e, i) => <li key={`${i}-${e}`}>{e}</li>)}
          </ul>
        </Box>
      ) : (
        <Box data-testid="pg-import-summary" className={classes.c5}>
          {preview.added.length > 0 && (
            <Text component="p" className={classes.c6}>
              <Text component="span" fw={600}>Added ({preview.added.length}):</Text>{' '}
              <Text component="span" className={classes.c7}>{preview.added.map((a) => `${a.code} to zone ${a.zone}`).join(', ')}</Text>
            </Text>
          )}
          {preview.moved.length > 0 && (
            <Text component="p" className={classes.c8} data-testid="pg-import-moved">
              <Text component="span" fw={600}>Moved ({preview.moved.length}):</Text>{' '}
              <Text component="span" className={classes.c7}>{preview.moved.map((m) => `${m.code} zone ${m.fromZone} to ${m.toZone}${m.newZone ? ' (new zone)' : ''}`).join(', ')}</Text>
            </Text>
          )}
          {preview.removed.length > 0 && (
            <Text component="p" className={classes.c2}>
              <Text component="span" fw={600}>Not in the file ({preview.removed.length}):</Text>{' '}
              <Text component="span" className={classes.c7}>{preview.removed.map((r) => r.code).join(', ')}</Text>
            </Text>
          )}
          {preview.unrecognised.length > 0 && (
            <Text component="p" className={classes.c8}>
              <Text component="span" fw={600}>Unrecognised ({preview.unrecognised.length}):</Text>{' '}
              <Text component="span" className={classes.c7}>{preview.unrecognised.join(', ')}</Text>
              {' '}- not used anywhere on this tenant yet. They will still be added; check the spelling.
            </Text>
          )}
          <Text component="p" className={classes.c9}>Unchanged: {preview.unchanged}</Text>
          {preview.removed.length > 0 && (
            <label className={classes.c10}>
              <Checkbox data-testid="pg-import-remove" checked={removeMissing} onChange={(e) => setRemoveMissing(e.target.checked)} size="xs" />
              Also remove the {plural(preview.removed.length, memberWord)} not in the file
            </label>
          )}
          {changes === 0 && (
            <Text component="p" fs="italic" className={classes.c9}>Nothing to change.</Text>
          )}
        </Box>
      )}

      <Group gap={8} align="stretch" justify="flex-end" wrap="nowrap" pt={4}>
        <Button variant="neutral" onClick={onCancel} disabled={applying}>
          {hasErrors ? 'Close' : 'Cancel'}
        </Button>
        {!hasErrors && (
          <Button
            variant="secondary"
            data-testid="pg-import-apply"
            onClick={apply}
            disabled={applying || changes === 0}
          >
            {applying ? 'Applying...' : 'Apply'}
          </Button>
        )}
      </Group>
    </Box>
  );
}
