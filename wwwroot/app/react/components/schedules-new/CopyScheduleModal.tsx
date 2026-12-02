import { useEffect, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Modal } from '../common/Modal';
import { schedulesV2Service } from '../../services/schedulesV2Service';
import type { ScheduleGroupSummary } from '../../services/scheduleService';
import { schedulesV2Keys } from '../../hooks/queries/useSchedulesV2';
import { useAuth } from '../../context/AuthContext';
import { Checkbox, TextInput } from '@mantine/core';
import { Button } from '../common/Button';

// Copy Schedule modal. Replaces the previous window.prompt() flow that
// only surfaced a bare "new name" input. This modal shows the source
// (name + id + client codes preview), a validated New name input
// seeded from "{source} (copy)", and a Copy button that hits
// POST /api/v2/schedules/{id}/copy. On success the list query is
// invalidated so the new schedule shows up in the table.

interface Props {
  source: ScheduleGroupSummary | null;
  onClose: () => void;
  onSuccess?: () => void;
}

export function CopyScheduleModal({ source, onClose, onSuccess }: Props) {
  const qc = useQueryClient();
  const auth = useAuth();
  const tenantId = auth.currentTenantId ?? 0;
  const [newName, setNewName] = useState('');
  const [copyClientLinks, setCopyClientLinks] = useState(false);
  // D4: a copy starts inactive unless the operator ticks Activate.
  const [activate, setActivate] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (source) {
      setNewName(`${source.name ?? `Schedule #${source.scheduleId}`} (copy)`);
    } else {
      setNewName('');
    }
    setCopyClientLinks(false);
    setActivate(false);
    setError(null);
  }, [source]);

  const copyMut = useMutation({
    mutationFn: (name: string) =>
      schedulesV2Service.copy(source!.scheduleId, name, [], { copyClientLinks, isActive: activate }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: schedulesV2Keys.listAll(tenantId) });
      onSuccess?.();
      onClose();
    },
    onError: (e: Error) => setError(e.message),
  });

  const submit = () => {
    const trimmed = newName.trim();
    if (!trimmed) { setError('New name is required.'); return; }
    if (source && trimmed === (source.name ?? '').trim()) {
      setError('New name must differ from the source name.'); return;
    }
    copyMut.mutate(trimmed);
  };

  return (
    <Modal
      open={source != null}
      onClose={onClose}
      title={source ? `Copy schedule #${source.scheduleId}` : 'Copy schedule'}
      size="2xl"
      loading={copyMut.isPending}
      loadingMessage="Copying schedule..."
      footer={
        <div className="flex items-center justify-end gap-2 w-full">
          {error && <span className="text-xs text-error mr-auto">{error}</span>}
          <Button variant="neutral" size="sm"
            type="button"
            onClick={onClose}
          >
            Cancel
          </Button>
          <Button variant="primary" size="sm"
            type="button"
            onClick={submit}
            disabled={!source || copyMut.isPending || !newName.trim()}
          >
            Copy
          </Button>
        </div>
      }
    >
      {source && (
        <div className="space-y-4">
          <section className="border border-[color:var(--dd-outline-variant)] rounded p-3 bg-[color:var(--dd-surface)]">
            <div className="text-xs uppercase tracking-wide text-[color:var(--mantine-color-dimmed)] mb-1">Source</div>
            <div className="text-sm text-[color:var(--mantine-color-text)] font-medium">
              {source.name ?? `Schedule #${source.scheduleId}`}
            </div>
            <div className="text-xs text-[color:var(--mantine-color-dimmed)] mt-0.5">
              #{source.scheduleId}
              {source.regionName && <> · destination {source.regionName}</>}
              {source.clientCount > 0 && <> · {source.clientCount} client{source.clientCount === 1 ? '' : 's'}</>}
            </div>
          </section>

          <label className="block">
            <span className="text-xs uppercase tracking-wide text-[color:var(--mantine-color-dimmed)]">New name</span>
            <TextInput className="mt-1 w-full"
              type="text"
              autoFocus
              value={newName}
              onChange={(e) => { setNewName(e.target.value); setError(null); }}
              onKeyDown={(e) => { if (e.key === 'Enter') submit(); }}
            />
          </label>

          <label className="flex items-center gap-2 text-sm">
            <Checkbox
              size="xs"
              checked={copyClientLinks}
              disabled={source.clientCount === 0}
              onChange={(e) => setCopyClientLinks(e.target.checked)}
            />
            <span className={source.clientCount === 0 ? 'text-[color:var(--mantine-color-dimmed)]' : 'text-[color:var(--mantine-color-text)]'}>
              Also link the source's {source.clientCount} client{source.clientCount === 1 ? '' : 's'}
            </span>
          </label>

          <label className="flex items-center gap-2 text-sm">
            <Checkbox
              size="xs"
              checked={activate}
              onChange={(e) => setActivate(e.target.checked)}
            />
            <span className="text-[color:var(--mantine-color-text)]">Activate the copy now</span>
          </label>

          <p className="text-xs text-[color:var(--mantine-color-dimmed)] italic">
            The copy inherits the source's day windows, linehauls, zones, delivery route, display
            name and booking settings. It is created for specific clients, not as a default, so
            nobody can book it until you link a client or set it to all clients. It also starts
            inactive unless you tick Activate, so it cannot be booked while you check it.
          </p>
        </div>
      )}
    </Modal>
  );
}
