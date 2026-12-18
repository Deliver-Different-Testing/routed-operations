import { useState } from 'react';
import { TextInput, Textarea, Group, Text, Box } from '@mantine/core';
import { RvAssignCell, type PickedCourier } from './RvAssignCell';
import classes from './EditableInfoRow.module.css';

// Shared click-to-edit primitives for the Route Viewer Detail surface.
// Home (RvJobDetail) hosts the compact table layout; Mobile hosts the
// touch-first tap-to-edit row. Both share the same edit-on-click ->
// commit-on-blur/Enter / cancel-on-Escape state machine so behavior is
// consistent across surfaces. Two variants:
//
//   EditableInfoRow  - compact right-aligned string / number / select
//                      cell for the desktop Detail pane. Renders a
//                      plain InfoRow when readOnly.
//   EditableRow      - touch-first "large tap target" row for Mobile.
//                      Row label sits above the value; tap the entire
//                      value cell to enter edit mode. Handles all input
//                      types the mobile spec needs (text, number, date,
//                      textarea).
//
// Legacy reference: RunViewer\wwwroot\app\components\mobile\
//   mobileControl.js editDetailField() drove a modal dialog. Mobile
// this port renders inline so tap-to-edit stays on the same screen
// and does not lose scroll position (drivers work one-handed).

// -----------------------------------------------------------------
// InfoRow / EditableInfoRow (desktop Detail table)
// -----------------------------------------------------------------

export function InfoRow({ label, value }: { label: string; value: string | null | undefined }) {
  return (
    <Group gap={0} justify="space-between" wrap="nowrap" px="sm" py={6} fz="sm">
      <Text component="span" tt="uppercase" fz="xs" className={classes.c1}>{label}</Text>
      <Text component="span" className={classes.c2}>
        {value || <Text component="span" className={classes.c3}>-</Text>}
      </Text>
    </Group>
  );
}

/** InfoRow with any content as the value (a checkbox, a select, a status
 *  line with buttons). Same row look as InfoRow. Route Builder's Job Detail
 *  uses it for the rows that are not plain text (Part 6 R2). */
export function InfoNodeRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <Group gap={8} justify="space-between" wrap="nowrap" px="sm" py={6} fz="sm">
      <Text component="span" tt="uppercase" fz="xs" className={classes.c1}>{label}</Text>
      <Text component="span" miw={0} ta="right" className={classes.c2}>{children}</Text>
    </Group>
  );
}

/** InfoRow whose value is the inline courier picker (RvAssignCell): an
 *  Assign chip when empty, a re-assign link when set. Plain InfoRow
 *  without `onPick` (read-only job). */
export function AssignInfoRow({ label, value, onPick }: {
  label: string;
  value: string | null | undefined;
  onPick?: (courier: PickedCourier) => Promise<void>;
}) {
  if (!onPick) return <InfoRow label={label} value={value} />;
  // Wraps (unlike InfoRow): the Job Detail cards can be narrower than the
  // label plus the Assign chip, so the chip drops under the label and both
  // the chip and an assigned name stay inside the card. The open search
  // takes the full card width under the label.
  return (
    <Group gap={4} justify="space-between" wrap="wrap" px="sm" py={6} fz="sm" className={classes.assignRow}>
      <Text component="span" tt="uppercase" fz="xs" className={classes.c1}>{label}</Text>
      <Text component="span" ml="auto" className={`${classes.c2} ${classes.assignValue}`}>
        <RvAssignCell onPick={onPick}>{value || null}</RvAssignCell>
      </Text>
    </Group>
  );
}

/** Click-to-edit variant of InfoRow. Click the value to swap to input;
 *  Enter to save, Escape to cancel. Empty-string save clears the field.
 *  When `readOnly` (LH-leg or non-internal client) renders as a plain
 *  InfoRow with no click-to-edit affordance. */
export function EditableInfoRow({
  label,
  value,
  onSave,
  readOnly,
}: {
  label: string;
  value: string | null | undefined;
  onSave: (v: string) => void | Promise<void>;
  readOnly?: boolean;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<string>(value ?? '');

  const commit = () => {
    setEditing(false);
    if (draft !== (value ?? '')) onSave(draft);
  };

  if (readOnly) return <InfoRow label={label} value={value} />;

  return (
    <Group gap={0} justify="space-between" wrap="nowrap" px="sm" py={6} fz="sm">
      <Text component="span" tt="uppercase" fz="xs" className={classes.c1}>{label}</Text>
      {editing ? (
        <TextInput
          autoFocus
          size="xs"
          value={draft}
          onChange={(e) => setDraft(e.currentTarget.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === 'Enter') commit();
            if (e.key === 'Escape') { setEditing(false); setDraft(value ?? ''); }
          }}
          styles={{ root: { width: 128 }, input: { textAlign: 'right', height: 24, minHeight: 24 } }}
        />
      ) : (
        <Text
          component="span" className={classes.c4}
          title="Click to edit"
          onClick={() => { setDraft(value ?? ''); setEditing(true); }}
        >
          {value || <Text component="span" className={classes.c3}>-</Text>}
        </Text>
      )}
    </Group>
  );
}

// -----------------------------------------------------------------
// EditableRow (touch-first Mobile surface)
// -----------------------------------------------------------------

export type EditableRowKind =
  | 'text'
  | 'number'
  | 'date'
  | 'textarea';

interface EditableRowProps {
  /** Label shown above the value. Kept short so the row stays compact. */
  label: string;
  /** Current value (already formatted for display). */
  displayValue: string;
  /** Raw string used to seed the editor. For date fields pass an
   *  ISO yyyy-MM-dd; for numbers pass the plain digit string. */
  editValue: string;
  /** Input variant. Defaults to 'text'. */
  kind?: EditableRowKind;
  /** Fires on commit (Enter / blur / date-picker change) with the new
   *  raw string. Caller parses to the appropriate typed patch. Optional
   *  because readOnly rows never fire it - keeping this required would
   *  force callers to pass a no-op noop function they never invoke. */
  onSave?: (raw: string) => void | Promise<void>;
  /** When true the row renders static (no tap affordance). Used for
   *  fields the backend cannot yet persist (WS_stpBulkJob_Update gap). */
  readOnly?: boolean;
  /** Optional tooltip shown on the static row when readOnly is true.
   *  Surfaces the "not yet editable" hint to Ops. */
  readOnlyReason?: string;
}

/** Touch-first tap-to-edit row for the Mobile surface. Larger tap
 *  target than EditableInfoRow so drivers can commit one-handed.
 *  Tap the value area to enter edit mode; Enter / blur commits, Escape
 *  cancels. Textarea variant commits on blur only (Enter inserts a
 *  newline). Date variant commits on picker change (no explicit save). */
export function EditableRow({
  label,
  displayValue,
  editValue,
  kind = 'text',
  onSave,
  readOnly,
  readOnlyReason,
}: EditableRowProps) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<string>(editValue);

  // Commit gate matches the desktop primitive so a "no-op" edit (open,
  // close without typing) does not fire a save. Empty-string clears the
  // field. Guarded by onSave presence for future readOnly-but-editing
  // wiring safety (today readOnly short-circuits before this branch).
  const commit = () => {
    setEditing(false);
    if (draft !== editValue && onSave) onSave(draft);
  };

  const cancel = () => {
    setEditing(false);
    setDraft(editValue);
  };

  const shown = displayValue || '-';

  if (readOnly) {
    return (
      <Group
        gap={8} align="baseline" wrap="nowrap"
        title={readOnlyReason}
      >
        <Box w={80} fz="xs" className={classes.c5}>{label}</Box>
        <Box flex={1} className={classes.c2}>
          {displayValue || <Text component="span" className={classes.c3}>-</Text>}
        </Box>
      </Group>
    );
  }

  if (!editing) {
    return (
      <Group gap={8} align="baseline" wrap="nowrap">
        <Box w={80} fz="xs" className={classes.c5}>{label}</Box>
        <button
          type="button"
          onClick={() => { setDraft(editValue); setEditing(true); }}
          aria-label={`Edit ${label}`}
          className={classes.c6}
          title={`Tap to edit ${label}`}
        >
          {displayValue || <Text component="span" className={classes.c3}>-</Text>}
          <Text component="span" className={classes.c7}> (current value: {shown})</Text>
        </button>
      </Group>
    );
  }

  // Editor variants share the same commit / cancel semantics; the
  // element they render differs.
  if (kind === 'textarea') {
    return (
      <Group gap={8} align="baseline" wrap="nowrap">
        <Box w={80} fz="xs" className={classes.c5}>{label}</Box>
        <Textarea
          autoFocus
          flex={1}
          size="sm"
          value={draft}
          onChange={(e) => setDraft(e.currentTarget.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === 'Escape') cancel();
          }}
          rows={3}
          aria-label={`Edit ${label}`}
          styles={{ input: { minHeight: 72 } }}
        />
      </Group>
    );
  }

  const inputType = kind === 'date' ? 'date' : kind === 'number' ? 'number' : 'text';
  return (
    <Group gap={8} align="baseline" wrap="nowrap">
      <Box w={80} fz="xs" className={classes.c5}>{label}</Box>
      <TextInput
        autoFocus
        flex={1}
        size="sm"
        type={inputType}
        value={draft}
        onChange={(e) => setDraft(e.currentTarget.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') { e.preventDefault(); commit(); }
          if (e.key === 'Escape') cancel();
        }}
        aria-label={`Edit ${label}`}
        inputMode={kind === 'number' ? 'numeric' : undefined}
      />
    </Group>
  );
}
