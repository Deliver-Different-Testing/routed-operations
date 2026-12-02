import { useState } from 'react';
import { Modal } from '../common/Modal';
import { Button } from '../common/Button';
import { useToast } from '../../context/ToastContext';
import {
  scheduleService,
  type ScheduleGroup,
  type ScheduleLookups,
} from '../../services/scheduleService';
import { ClientMultiPicker } from './ClientMultiPicker';
import { TextInput, Group, Box, Text } from '@mantine/core';
import styles from './ScheduleCopyModal.module.css';

interface Props {
  open: boolean;
  onClose: () => void;
  /** Source group being copied. Cannot be null - the modal is only
   *  mounted when the operator has picked a row to copy. */
  source: ScheduleGroup;
  lookups: ScheduleLookups | null;
  onCopied: (row: ScheduleGroup) => void;
}

/**
 * Copy schedule modal - mirrors the legacy ClientManager "Client Copy
 * From / Copy To" workflow, adapted to the new junction-based model.
 *
 * Copy From is fixed: whichever schedule the operator picked "Copy..."
 * on. Shows current name + client bindings (read-only).
 *
 * Copy To is editable: operator picks a new name (defaults to
 * "<source> (copy)") and a client set (defaults to source's clients so
 * "copy this default schedule to client X" is one edit away).
 *
 * Everything else is copied verbatim - day-windows, zones, linehauls,
 * polygon bindings, individual postcode bindings. Server-side
 * ScheduleService.CopyAsync handles the row cloning + junction rekey.
 */
export function ScheduleCopyModal({ open, onClose, source, lookups, onCopied }: Props) {
  const toast = useToast();
  const [saving, setSaving] = useState(false);
  const [newName, setNewName] = useState(() => `${source.name ?? ''} (copy)`);
  const [targetClientCodes, setTargetClientCodes] = useState<Set<string>>(
    () => new Set(source.clientCodes ?? []));

  const toggleClient = (code: string) => {
    setTargetClientCodes((prev) => {
      const next = new Set(prev);
      if (next.has(code)) next.delete(code); else next.add(code);
      return next;
    });
  };

  const save = async () => {
    setSaving(true);
    try {
      const res = await scheduleService.copy({
        sourceScheduleId: source.scheduleId,
        newName: newName.trim(),
        clientCodes: Array.from(targetClientCodes),
      });
      onCopied(res.response);
      toast.show('Schedule copied', 'success');
      onClose();
    } catch (e) { toast.show((e as Error).message, 'error'); }
    finally { setSaving(false); }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={`Copy schedule - ${source.name}`}
      size="2xl"
      loading={saving}
      loadingMessage="Copying schedule..."
      footer={
        <Group gap={8} align="stretch" justify="flex-end" wrap="nowrap">
          <Button variant="neutral" onClick={onClose} disabled={saving}>Cancel</Button>
          <Button variant="secondary" data-primary="true" onClick={save} disabled={saving || !newName.trim()}>
            {saving ? 'Copying...' : 'Create Copy'}
          </Button>
        </Group>
      }
    >
      <Box fz="sm" className={styles.s1}>
        <Section title="Copy From">
          <Field label="Schedule">
            <TextInput value={source.name ?? ''} readOnly />
          </Field>
          <Field label="Current clients">
            <Group gap={4} className={styles.s2}>
              {source.clientCodes.length === 0 && (
                <Text component="span" fs="italic" className={styles.s3}>
                  (default - not bound to any client)
                </Text>
              )}
              {source.clientCodes.map((c) => (
                <Text key={c} component="span" display="inline-flex" px={6} py={2} fw={500} className={styles.s4}>
                  {c}
                </Text>
              ))}
            </Group>
          </Field>
        </Section>

        <Section title="Copy To">
          <Field label="New schedule name" required>
            <TextInput value={newName} autoFocus
              onChange={(e) => setNewName(e.target.value)} />
          </Field>
          <Field label="Assign to clients (defaults to source's clients)">
            <ClientMultiPicker
              selectedCodes={targetClientCodes}
              onToggle={toggleClient}
              initialList={lookups?.clients}
            />
          </Field>
        </Section>

        <Text component="p" fs="italic" className={styles.s3}>
          Copies every day-window, active zone, linehaul leg, coverage polygon binding, and individual postcode binding from the source schedule.
        </Text>
      </Box>
    </Modal>
  );
}


function Field({ label, required, children }: { label: string; required?: boolean; children: React.ReactNode }) {
  return (
    <div>
      <Box fw={600} mb={2} className={styles.s3}>
        {label}{required && <Text component="span" className={styles.s5}> *</Text>}
      </Box>
      {children}
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className={styles.s6}>
      <h4 className={styles.s7}>{title}</h4>
      {children}
    </section>
  );
}
