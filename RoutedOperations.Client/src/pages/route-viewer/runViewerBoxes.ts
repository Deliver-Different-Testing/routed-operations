import type { IBox, ILayout } from '../../types/layout.interfaces';
import type { LayoutStorageKeys } from '../../components/common/box-shell/layoutPersistence';

// Route Viewer's movable panels. The default arrangement is the one the page
// shipped with: Overview + Run List on the left, Run + Detail in the middle,
// Pre Assigned / Returns / Exceptions slim, Map + Couriers + Client Intel +
// Scan Detail on the right.

export const RUN_VIEWER_PAGE = 'RouteViewer';

export const RvBoxes = {
  Overview: 'overview',
  RunList: 'runList',
  RunJobs: 'runJobs',
  JobDetail: 'jobDetail',
  PreAssigned: 'preAssigned',
  Returns: 'returns',
  Exceptions: 'exceptions',
  Map: 'map',
  Couriers: 'couriers',
  ClientIntel: 'clientIntel',
  ScanDetail: 'scanDetail',
} as const;

/** The slim column is for internal admin; network partners only see their own work in the Run List. */
export const SLIM_BOXES: readonly string[] = [RvBoxes.PreAssigned, RvBoxes.Returns, RvBoxes.Exceptions];

export function createRunViewerBoxes(): Record<string, IBox> {
  const box = (name: string, title: string, icon: string, description: string): IBox =>
    ({ name, title, icon, visible: true, description });
  return Object.fromEntries([
    box(RvBoxes.Overview, 'Overview', 'home', 'Counts for the day by region'),
    box(RvBoxes.RunList, 'Run List', 'route', 'Every run for the day'),
    box(RvBoxes.RunJobs, 'Run', 'box', 'The jobs on the selected run'),
    box(RvBoxes.JobDetail, 'Detail', 'checklist', 'The selected job'),
    box(RvBoxes.PreAssigned, 'Pre Assigned', 'users', 'Runs with a driver set ahead of time'),
    box(RvBoxes.Returns, 'Returns', 'repeat', 'Runs coming back'),
    box(RvBoxes.Exceptions, 'Exceptions', 'alert', 'Runs that need attention'),
    box(RvBoxes.Map, 'Map', 'map', 'The run on the map'),
    box(RvBoxes.Couriers, 'Couriers', 'truck', 'Drivers for the day'),
    box(RvBoxes.ClientIntel, 'Client Intel', 'headset', 'Notes and phone for the selected job'),
    box(RvBoxes.ScanDetail, 'Scan Detail', 'scan', 'Scans for the selected job'),
  ].map((b) => [b.name as string, b]));
}

export function createDefaultRunViewerLayout(): ILayout {
  return {
    name: 'Default',
    layout: {
      columns: [
        { id: 'col1', width: '25%', boxes: [{ name: RvBoxes.Overview, height: '30%' }, { name: RvBoxes.RunList, height: '70%' }] },
        { id: 'col2', width: '30%', boxes: [{ name: RvBoxes.RunJobs, height: '40%' }, { name: RvBoxes.JobDetail, height: '60%' }] },
        {
          id: 'col3', width: '15%',
          boxes: [{ name: RvBoxes.PreAssigned, height: '33%' }, { name: RvBoxes.Returns, height: '33%' }, { name: RvBoxes.Exceptions, height: '34%' }],
        },
        {
          id: 'col4', width: '30%',
          boxes: [
            { name: RvBoxes.Map, height: '40%' }, { name: RvBoxes.Couriers, height: '12%' },
            { name: RvBoxes.ClientIntel, height: '12%' }, { name: RvBoxes.ScanDetail, height: '36%' },
          ],
        },
      ],
    },
  };
}

export function runViewerStorageKeys(contactId: number | null): LayoutStorageKeys {
  const who = contactId ?? 'anon';
  return {
    layoutsKey: `roLayouts-${RUN_VIEWER_PAGE}-${who}`,
    lastActiveLayoutKey: `roLastActiveLayout-${RUN_VIEWER_PAGE}-${who}`,
    boxVisibilityKeyBase: `roBoxVisibility-${RUN_VIEWER_PAGE}-${who}`,
  };
}
