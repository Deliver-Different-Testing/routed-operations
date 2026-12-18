import { ArrowDown, ArrowUp } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { ActionIcon, Box, Button, Group, SimpleGrid, Stack, Text, Textarea, type SimpleGridProps } from '@mantine/core';
import { Icon } from '../icon/Icon';
import classes from './DetailParts.module.css';

// Part 6 R2: the Job Detail look shared by Route Viewer (RvJobDetail) and
// Route Builder (cockpit JobDetail). Layout only: each page keeps its own
// data, save calls and header actions. Rows inside the info cards come from
// route-viewer/EditableInfoRow (InfoRow / EditableInfoRow / InfoNodeRow).

export function DetailPane({ children }: { children: ReactNode }) {
  return <Stack gap={0} h="100%" className={classes.pane}>{children}</Stack>;
}

/** Dark "Detail for Job n" bar; children are the header action icons. */
export function DetailHeader({ title, children }: { title: ReactNode; children?: ReactNode }) {
  return (
    <Group gap={8} wrap="nowrap" c="white" px="sm" py={8} className={classes.header}>
      <Box fz="sm" fw={500} flex={1} className={classes.headerTitle}>{title}</Box>
      {children}
    </Group>
  );
}

export function DetailHeaderIcon({
  title, ariaLabel, onClick, children,
}: {
  title: string;
  ariaLabel?: string;
  onClick?: () => void;
  children: ReactNode;
}) {
  return (
    <ActionIcon
      variant="subtle"
      color="gray"
      c="white"
      size="md"
      title={title}
      aria-label={ariaLabel ?? title}
      onClick={onClick}
    >
      {children}
    </ActionIcon>
  );
}

export function DetailBody({ children }: { children: ReactNode }) {
  return <Box flex={1} className={classes.body}>{children}</Box>;
}

/** Metric tile strip. `twoColumn` is the narrow-pane layout (Route Builder):
 *  two tiles per row with row and column dividers. */
export function DetailMetricGrid({
  cols, twoColumn, children,
}: {
  cols?: SimpleGridProps['cols'];
  twoColumn?: boolean;
  children: ReactNode;
}) {
  return (
    <SimpleGrid
      cols={twoColumn ? 2 : cols}
      spacing={0}
      className={`${classes.metricGrid} ${twoColumn ? classes.metricGridTwo : ''}`}
    >
      {children}
    </SimpleGrid>
  );
}

export function DetailMetricCell({ label, children }: { label: string; children: ReactNode }) {
  return (
    <Box miw={0} px="sm" py={8} ta="center" className={classes.metricCell}>
      <Box tt="uppercase" className={classes.metricLabel}>{label}</Box>
      <Box fz="sm" mt={4} className={classes.metricValue}>{children}</Box>
    </Box>
  );
}

/** Blue Pickup / green Delivery card. A red border when the leg has no
 *  coordinates (legacy jobDetail.tpl `fromLng ? '' : 'red'`). */
export function DetailAddressCard({
  side, title, missingCoord, children,
}: {
  side: 'pickup' | 'delivery';
  title: string;
  missingCoord?: boolean;
  children: ReactNode;
}) {
  const headerBg = side === 'pickup' ? classes.addressHeaderPickup : classes.addressHeaderDelivery;
  const borderCls = missingCoord ? classes.addressCardMissing : classes.addressCardBorder;
  return (
    <div
      data-testid={`address-card-${side}`}
      data-missing-coord={missingCoord ? 'true' : 'false'}
      className={`${borderCls} ${classes.addressCard}`}
    >
      <div className={`${headerBg} ${classes.addressHeader}`}>
        <Icon lucide={side === 'pickup' ? ArrowUp : ArrowDown} size={14} /> {title}
      </div>
      {children}
    </div>
  );
}

/** Address line + suburb line at the top of an address card. */
export function DetailAddressBlock({ address, addressSub }: { address: ReactNode; addressSub?: ReactNode }) {
  return (
    <Box px="sm" py={8} className={classes.addressBlock}>
      <Box fz="sm" className={classes.text}>{address}</Box>
      {addressSub != null && addressSub !== '' && (
        <Box fz="xs" mt={2} className={classes.dimmed}>{addressSub}</Box>
      )}
    </Box>
  );
}

export function DetailAddressRow({ label, icon, children }: { label: string; icon?: ReactNode; children: ReactNode }) {
  return (
    <Box px="sm" py={8} className={classes.addressRow}>
      <Group gap={4} wrap="nowrap" tt="uppercase" className={classes.metricLabel}>
        {icon}
        {label}
      </Group>
      <Box fz="sm" mt={2} className={classes.text}>
        {children ?? <Text component="span" className={classes.dimmed}>-</Text>}
      </Box>
    </Box>
  );
}

export function DetailInfoCard({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Box miw={0} bd="1px solid var(--dd-outline-variant)" bdrs="sm" className={classes.card}>
      <Box px="sm" py={6} fw={600} tt="uppercase" className={classes.infoTitle}>
        {title}
      </Box>
      <Box className={classes.infoRows}>{children}</Box>
    </Box>
  );
}

/** Click-to-edit notes card. Click "edit", then Ctrl+Enter or blur saves,
 *  Escape cancels. `readOnly` hides the edit button. */
export function EditableNotesCard({
  title, text, onSave, readOnly,
}: {
  title: string;
  text: string | null | undefined;
  onSave: (v: string) => void | Promise<void>;
  readOnly?: boolean;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<string>(text ?? '');

  const commit = () => {
    setEditing(false);
    if (draft !== (text ?? '')) void onSave(draft);
  };

  return (
    <Box miw={0} bd="1px solid var(--dd-outline-variant)" bdrs="sm" className={classes.card}>
      <Group gap={8} wrap="nowrap" px="sm" py={6} tt="uppercase" fw={500} className={classes.notesTitle}>
        <span>{title}</span>
        {!editing && !readOnly && (
          <Button
            variant="subtle"
            color="gray"
            size="compact-xs"
            ml="auto"
            onClick={() => { setDraft(text ?? ''); setEditing(true); }}
          >
            edit
          </Button>
        )}
      </Group>
      <Box px="sm" py={8} fz="sm" className={classes.text}>
        {editing ? (
          <Textarea
            autoFocus
            size="sm"
            value={draft}
            onChange={(e) => setDraft(e.currentTarget.value)}
            onBlur={commit}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) commit();
              if (e.key === 'Escape') { setEditing(false); setDraft(text ?? ''); }
            }}
            rows={3}
          />
        ) : (
          <Box className={classes.preWrap}>
            {text || <Text component="span" className={classes.dimmed}>-</Text>}
          </Box>
        )}
      </Box>
    </Box>
  );
}
