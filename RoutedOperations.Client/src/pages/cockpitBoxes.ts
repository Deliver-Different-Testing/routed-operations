import type { IBox, ILayout } from '../types/layout.interfaces';
import type { LayoutStorageKeys } from '../components/common/box-shell/layoutPersistence';

// The Route Builder cockpit's movable panels. The default arrangement is the one
// the page shipped with: groups, jobs and job detail on the left, runs and the
// run builder next, fleets, then the map.

export const COCKPIT_PAGE = 'RouteBuilder';

export const CockpitBoxes = {
  Groups: 'groups',
  Jobs: 'jobs',
  JobDetail: 'jobDetail',
  Runs: 'runs',
  RunBuilder: 'runBuilder',
  Fleets: 'fleets',
  Map: 'map',
} as const;

export function createCockpitBoxes(): Record<string, IBox> {
  const box = (name: string, title: string, icon: string, description: string): IBox =>
    ({ name, title, icon, visible: true, description });
  return Object.fromEntries([
    box(CockpitBoxes.Groups, 'Groups', 'layers', 'Jobs grouped by suburb or time'),
    box(CockpitBoxes.Jobs, 'Jobs', 'checklist', 'Every job for the day'),
    box(CockpitBoxes.JobDetail, 'Job Detail', 'box', 'The selected job'),
    box(CockpitBoxes.Runs, 'Runs', 'route', 'Runs for the day'),
    box(CockpitBoxes.RunBuilder, 'Run Builder', 'truck', 'The stops on the selected run'),
    box(CockpitBoxes.Fleets, 'Fleets', 'users', 'Fleets and their couriers'),
    box(CockpitBoxes.Map, 'Map', 'map', 'Jobs and runs on the map'),
  ].map((b) => [b.name as string, b]));
}

export function createDefaultCockpitLayout(): ILayout {
  return {
    name: 'Default',
    layout: {
      columns: [
        {
          id: 'col1', width: '28%',
          boxes: [
            { name: CockpitBoxes.Groups, height: '25%' },
            { name: CockpitBoxes.Jobs, height: '45%' },
            { name: CockpitBoxes.JobDetail, height: '30%' },
          ],
        },
        { id: 'col2', width: '26%', boxes: [{ name: CockpitBoxes.Runs, height: '50%' }, { name: CockpitBoxes.RunBuilder, height: '50%' }] },
        { id: 'col3', width: '14%', boxes: [{ name: CockpitBoxes.Fleets, height: '100%' }] },
        { id: 'col4', width: '32%', boxes: [{ name: CockpitBoxes.Map, height: '100%' }] },
      ],
    },
  };
}

export function cockpitStorageKeys(contactId: number | null): LayoutStorageKeys {
  const who = contactId ?? 'anon';
  return {
    layoutsKey: `roLayouts-${COCKPIT_PAGE}-${who}`,
    lastActiveLayoutKey: `roLastActiveLayout-${COCKPIT_PAGE}-${who}`,
    boxVisibilityKeyBase: `roBoxVisibility-${COCKPIT_PAGE}-${who}`,
  };
}
