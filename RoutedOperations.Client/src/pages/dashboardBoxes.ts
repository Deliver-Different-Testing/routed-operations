import type { IBox, ILayout } from '../types/layout.interfaces';
import type { LayoutStorageKeys } from '../components/common/box-shell/layoutPersistence';

// The home page's movable panels: today's counts, then one per card group.
// A person can drag them between columns, resize them and save the arrangement.

export const DASHBOARD_PAGE = 'Dashboard';

export const DashboardBoxes = {
  Today: 'today',
  Run: 'run',
  Plan: 'plan',
  Tools: 'tools',
} as const;

export function createDashboardBoxes(): Record<string, IBox> {
  return {
    [DashboardBoxes.Today]: { name: DashboardBoxes.Today, title: 'Today', icon: 'home', visible: true, description: "Today's counts" },
    [DashboardBoxes.Run]: { name: DashboardBoxes.Run, title: 'Run the day', icon: 'route', visible: true, description: 'What is happening right now' },
    [DashboardBoxes.Plan]: { name: DashboardBoxes.Plan, title: 'Plan', icon: 'calendar', visible: true, description: 'Set up the work before it happens' },
    [DashboardBoxes.Tools]: { name: DashboardBoxes.Tools, title: 'Tools', icon: 'tools', visible: true, description: 'Used now and then' },
  };
}

export function createDefaultDashboardLayout(): ILayout {
  return {
    name: 'Default',
    layout: {
      columns: [
        {
          id: 'col1',
          width: '60%',
          boxes: [
            { name: DashboardBoxes.Today, height: '22%' },
            { name: DashboardBoxes.Run, height: '78%' },
          ],
        },
        {
          id: 'col2',
          width: '40%',
          boxes: [
            { name: DashboardBoxes.Plan, height: '55%' },
            { name: DashboardBoxes.Tools, height: '45%' },
          ],
        },
      ],
    },
  };
}

/** Saved layouts are per person, so a shared browser never shows one person's arrangement to another. */
export function dashboardStorageKeys(contactId: number | null): LayoutStorageKeys {
  const who = contactId ?? 'anon';
  return {
    layoutsKey: `roLayouts-${DASHBOARD_PAGE}-${who}`,
    lastActiveLayoutKey: `roLastActiveLayout-${DASHBOARD_PAGE}-${who}`,
    boxVisibilityKeyBase: `roBoxVisibility-${DASHBOARD_PAGE}-${who}`,
  };
}
