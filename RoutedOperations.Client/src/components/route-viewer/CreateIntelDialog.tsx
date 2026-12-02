import { useState } from 'react';
import { Checkbox, Textarea, Group, Box, Text } from '@mantine/core';
import { Modal } from '../common/Modal';
import { Button } from '../common/Button';
import { request } from '../../services/api';
import classes from './CreateIntelDialog.module.css';

// Route Viewer Create Client Intel dialog (master Section 7.16). Wraps
// tucClientIntel + tucClientIntelPhoto - stores per-mobile delivery
// intel like "Dangerous Dog", access notes, photos. Photo capture
// deferred to P7b (needs File API + S3 upload pipe); P7 core supports
// notes + dangerous-dog flag which cover the two most common CS
// scenarios.

interface Props {
  mobile: string;
  onClose: () => void;
  onCreated: () => void;
}

export function CreateIntelDialog({ mobile, onClose, onCreated }: Props) {
  const [dangerousDog, setDangerousDog] = useState(false);
  const [notes, setNotes] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    setSubmitting(true);
    setError(null);
    try {
      // Endpoint lives on the events controller because ClientIntel
      // is a CS-module concern that ships with the event surface.
      await request('/runviewer/events/client-intel', {
        method: 'POST',
        body: JSON.stringify({
          mobile,
          dog: dangerousDog,
          hasPhoto: false,
          notes,
          photoDescription: null,
          isNew: true,
        }),
      });
      onCreated();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      open
      onClose={onClose}
      title="Create client intel"
      size="md"
      loading={submitting}
      loadingMessage="Saving intel..."
      footer={
        <Group gap={8} align="stretch" justify="flex-end" wrap="nowrap">
          <Button variant="neutral" onClick={onClose}>Cancel</Button>
          <Button variant="primary" onClick={submit} disabled={!notes || submitting}>
            {submitting ? 'Saving...' : 'Save'}
          </Button>
        </Group>
      }
    >
      <Box fz="sm" mb={8} className={classes.c1}>
        Intel for mobile: <Text component="span" className={classes.c2}>{mobile}</Text>
      </Box>

      <Checkbox
        size="sm"
        mb="xs"
        label="Dangerous Dog"
        checked={dangerousDog}
        onChange={(e) => setDangerousDog(e.currentTarget.checked)}
      />

      <Textarea
        size="sm"
        label="Additional delivery notes *"
        value={notes}
        onChange={(e) => setNotes(e.currentTarget.value)}
        rows={4}
      />

      <Box mt={8} className={classes.c3}>
        Photo upload lands in P7b (S3 upload pipe not yet wired to the intel endpoint).
      </Box>

      {error && <Box mt={8} fz="xs" c="red">{error}</Box>}
    </Modal>
  );
}
