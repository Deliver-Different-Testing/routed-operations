import { useState } from 'react';
import { useAuth } from '../../context/AuthContext';
import { Button } from '../common/Button';
import { LabelsSortPickerModal, type LabelsSortMode } from './LabelsSortPickerModal';
import { WoopReportDatePickerModal } from './WoopReportDatePickerModal';
import {
  loadLayouts,
  saveLayouts,
  upsertLayout,
  deleteLayout,
  DEFAULT_LAYOUT,
  type CockpitLayout,
} from '../../lib/layouts';
import { Box, Group } from '@mantine/core';
import classes from './RvUtilityActions.module.css';

// Right-side utility cluster for the Route Viewer top bar. Print
// dropdown, Top Up shortcut, Layout Save/Reset menu. Meant to be
// rendered as the `extraActions` slot on RvFilterBar so the whole top
// row (filters + these buttons) sits on one inline bar - matching the
// Routes cockpit chrome that has Refresh + Sync EH/HD on the same
// row. Search moved to the shared app Header; nothing here duplicates it.

export type PrintKind =
  | 'runAllocation'
  | 'missingScan'
  | 'missingRunScan'
  | 'missingTransitScan'
  | 'labels'
  | 'woop';

/** Extra payload attached to certain Print kinds:
 *  - `labels` carries the operator-picked sort mode from the
 *    Labels modal (Run Name / Product / Client).
 *  - `woop` carries the From/To date window picked in the Woop
 *    modal. Both dates are YYYY-MM-DD strings.
 *  Other kinds pass no payload. */
export type PrintPayload =
  | { sortMode: LabelsSortMode }
  | { fromDate: string; toDate: string }
  | undefined;

interface Props {
  onPrint: (kind: PrintKind, payload?: PrintPayload) => void;
  onTopUp: () => void;
  /** Current run date (YYYY-MM-DD) surfaced by the parent
   *  RvFilterBar. Used to seed the Woop modal's From/To inputs so a
   *  same-day export is one Download click away. */
  runDate: string;
  /** Callback that returns the current cockpit panel sizes at the
   *  moment Save-current fires. Kept as a callback (not a snapshot
   *  prop) so we always capture the LIVE arrangement rather than a
   *  stale react state value from an earlier render. */
  snapshotLayout: () => Pick<CockpitLayout, 'rvHorizontal' | 'rvLeftV' | 'rvMidV' | 'rvSlimV' | 'rvRightV'>;
  onApplyLayout: (layout: CockpitLayout) => void;
}

const PRINT_OPTIONS: Array<[PrintKind, string]> = [
  ['runAllocation', 'Run Allocation'],
  ['missingScan', 'Missing Scan'],
  ['missingRunScan', 'Missing Run Scan'],
  ['missingTransitScan', 'Missing Transit Scan'],
  ['labels', 'Labels'],
  ['woop', 'Woop Report'],
];

export function RvUtilityActions({ onPrint, onTopUp, runDate, snapshotLayout, onApplyLayout }: Props) {
  const user = useAuth();
  // Network partners get neither cluster.
  //
  // Print: all six entries are refused server-side for an NP. The four
  // CSVs and the Woop XLSX short-circuit in RouteViewerReportService, and
  // Labels runs the bulk flow which throws NpLabelScopeException. Showing
  // a menu where every item fails is worse than not showing it.
  //
  // Top Up: this button is a SECOND entry point to the same TopUpDialog
  // that RvJobContextMenu.tsx:223 already hides from partners (inside its
  // `{!user.isNetworkPartner && ...}` block at :194). The dialog carries an
  // Amount ($) input and posts to /runviewer/booking/top-up. One entry
  // gated and the other open is not a decision, it is a miss.
  //
  // Layout stays: it is per-viewer panel sizing in localStorage, no data.
  // See NP-PAY-PART4-TODO.md T9 / M18.
  const hideTenantActions = user.isNetworkPartner;
  const [layouts, setLayoutsState] = useState<CockpitLayout[]>(() => loadLayouts('home'));
  const [layoutOpen, setLayoutOpen] = useState(false);
  const [printOpen, setPrintOpen] = useState(false);
  const [labelsModalOpen, setLabelsModalOpen] = useState(false);
  const [woopModalOpen, setWoopModalOpen] = useState(false);

  const saveCurrent = () => {
    const name = window.prompt('Layout name');
    if (!name) return;
    const sizes = snapshotLayout();
    const next: CockpitLayout = { ...DEFAULT_LAYOUT, name, ...sizes };
    const updated = upsertLayout(layouts, next);
    setLayoutsState(updated);
    saveLayouts(updated, 'home');
    setLayoutOpen(false);
  };
  const removeLayout = (name: string) => {
    const updated = deleteLayout(layouts, name);
    setLayoutsState(updated);
    saveLayouts(updated, 'home');
  };

  const pickPrintOption = (kind: PrintKind) => {
    setPrintOpen(false);
    // Labels + Woop route through a configuration modal so the
    // operator picks a sort mode / date range before the fetch fires.
    // Every other kind fires straight through with no payload.
    if (kind === 'labels') { setLabelsModalOpen(true); return; }
    if (kind === 'woop') { setWoopModalOpen(true); return; }
    onPrint(kind);
  };

  return (
    <>
      {!hideTenantActions && (
      <Box pos="relative" mt={-4}>
        <Button variant="neutral" size="sm" onClick={() => setPrintOpen((v) => !v)}>Print ▾</Button>
        {printOpen && (
          <>
            <Box pos="fixed" inset={0} data-testid="menu-backdrop" className={classes.c1} onClick={() => setPrintOpen(false)} />
            <Box pos="absolute" right={0} mt={4} bd="1px solid var(--dd-outline-variant)" bdrs="sm" className={classes.c2}>
              {PRINT_OPTIONS.map(([kind, label]) => (
                <button
                  key={kind}
                  type="button"
                  onClick={() => pickPrintOption(kind)}
                  className={classes.c3}
                >
                  {label}
                </button>
              ))}
            </Box>
          </>
        )}
      </Box>
      )}
      {!hideTenantActions && (
        <Button variant="neutral" size="sm" onClick={onTopUp}>Top Up</Button>
      )}
      <Box pos="relative" mt={-4}>
        <Button variant="neutral" size="sm" onClick={() => setLayoutOpen((v) => !v)}>Layout ▾</Button>
        {layoutOpen && (
          <>
            <Box pos="fixed" inset={0} data-testid="menu-backdrop" className={classes.c1} onClick={() => setLayoutOpen(false)} />
            <Box pos="absolute" right={0} mt={4} bd="1px solid var(--dd-outline-variant)" bdrs="sm" className={classes.c4}>
              <button
                type="button"
                onClick={saveCurrent}
                className={classes.c5}
              >
                + Save current layout...
              </button>
              <button
                type="button"
                onClick={() => { onApplyLayout(DEFAULT_LAYOUT); setLayoutOpen(false); }}
                className={classes.c6}
              >
                Reset to default
              </button>
              {layouts.length === 0 && (
                <Box px="sm" py={8} fz="xs" className={classes.c7}>No saved layouts.</Box>
              )}
              {layouts.map((l) => (
                <Group key={l.name} gap={0} wrap="nowrap" className={classes.c8}>
                  <button
                    type="button"
                    onClick={() => { onApplyLayout(l); setLayoutOpen(false); }}
                    className={classes.c9}
                  >
                    {l.name}
                  </button>
                  <button
                    type="button"
                    onClick={() => removeLayout(l.name)}
                    className={classes.c10}
                    title="Delete"
                  >
                    ×
                  </button>
                </Group>
              ))}
            </Box>
          </>
        )}
      </Box>
      <LabelsSortPickerModal
        open={labelsModalOpen}
        onClose={() => setLabelsModalOpen(false)}
        onPrint={(sortMode) => onPrint('labels', { sortMode })}
      />
      <WoopReportDatePickerModal
        open={woopModalOpen}
        onClose={() => setWoopModalOpen(false)}
        onDownload={(fromDate, toDate) => onPrint('woop', { fromDate, toDate })}
        defaultDate={runDate}
      />
    </>
  );
}
