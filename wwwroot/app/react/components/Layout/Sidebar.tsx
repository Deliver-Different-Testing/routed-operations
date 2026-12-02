import { useMemo } from 'react';
import { Tooltip, UnstyledButton, useMantineTheme } from '@mantine/core';
import { PanelLeftClose, PanelLeftOpen } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { isPartnerDeniedPath } from '../../lib/partnerAccess';
import { makeFeatureAllowed } from '../../lib/accessSwitches';
import { useVisibleFeatures } from '../../hooks/queries/useVisibleFeatures';
import { RoIcon, type RoIconName } from '../common/RoIcon';
import { navItems, type NavItem } from './navItems';
import ShellSidebar from './sidebar/Sidebar';
import type { NavItem as TreeItem, NavSection } from './sidebar/navTree';
import { useSidebarCollapsed } from './sidebar/useSidebarCollapsed';

// The side menu, built on the shared DFRNT shell sidebar (./sidebar): a header
// naming the app, then icon sections that open to show their pages, with the
// current page marked by an accent bar. Its colours come from the tenant's
// Branding (theme.other.sideMenu), else the DFRNT Ink panel with a Cyan bar.
//
// The sections are presentation only. WHICH pages a person may see still comes
// from navItems and its Access Control switches, exactly as before; this file
// only decides where each visible page sits. A page that is in navItems but in
// no section below lands in Tools, so adding a page can never drop it from the
// menu (Sidebar.test.tsx pins that).

interface MenuSection {
  id: string;
  label: string;
  icon: RoIconName;
  /** Page paths in display order. '/route-viewer' stands for the whole
   *  Route Viewer group, whose pages keep the order navItems gives them. */
  paths: readonly string[];
}

const HOME_PATH = '/dashboard';

const SECTIONS: readonly MenuSection[] = [
  { id: 'run', label: 'Run the day', icon: 'route', paths: ['/route-viewer'] },
  {
    id: 'plan',
    label: 'Plan',
    icon: 'calendar',
    paths: ['/recurring-routes', '/schedules-new', '/client-overrides', '/driver-scheduling', '/polygon-builder'],
  },
  {
    id: 'tools',
    label: 'Tools',
    icon: 'tools',
    paths: ['/bulk-import', '/routes', '/quoting', '/auto-assign-log'],
  },
];
const CATCH_ALL_SECTION = 'tools';

const icon = (name: RoIconName) => <RoIcon name={name} className="h-5 w-5 flex-none" />;

export function Sidebar() {
  const auth = useAuth();
  const theme = useMantineTheme();
  const { collapsed, toggle, setCollapsed } = useSidebarCollapsed();
  const { visibleFeatures, status } = useVisibleFeatures();

  // Two independent filters, both UX only (the server enforces each):
  //  - network partners lose the whole tenant-planning side (lib/partnerAccess,
  //    tracks the RouteBuilder.* policies; App.tsx guards the same routes -
  //    see NP-PAY-PART4-TODO.md T2/T3);
  //  - every entry is behind its Access Control switch. A group's key hides
  //    the whole group; a group left with no visible pages is dropped. DF
  //    Admin bypasses the switches, as [RequireFeature] does on the server.
  const visibleItems = useMemo(() => {
    const allowed = auth.bypassesFeatureSwitches ? () => true : makeFeatureAllowed(status, visibleFeatures);
    return navItems
      .filter((item) => !item.hidden)
      .filter((item) => !(auth.isNetworkPartner && isPartnerDeniedPath(item.to)))
      .filter((item) => allowed(item.featureKey))
      .map((item): NavItem => item.children
        ? { ...item, children: item.children.filter((c) => !c.hidden && allowed(c.featureKey)) }
        : item)
      .filter((item) => !item.children || item.children.length > 0);
  }, [auth.isNetworkPartner, auth.bypassesFeatureSwitches, status, visibleFeatures]);

  const home = visibleItems.find((item) => item.to === HOME_PATH && !item.children);

  // Arrange the visible pages into the sections.
  const sections = useMemo<NavSection[]>(() => {
    // The active page is the longest matching path (navTree.activeLeafId), so
    // /route-viewer lights up only on itself, not on /route-viewer/scans.
    const leavesOf = (item: NavItem): TreeItem[] => (item.children ?? [item])
      .map((leaf) => ({ id: leaf.to, label: leaf.label }));
    const placed = new Set<string>([HOME_PATH]);
    const built = SECTIONS.map((section) => {
      const items = section.paths.flatMap((path) => {
        const item = visibleItems.find((candidate) => candidate.to === path);
        if (!item) return [];
        placed.add(item.to);
        return leavesOf(item);
      });
      return { section, items };
    });
    const unplaced = visibleItems.filter((item) => !placed.has(item.to)).flatMap(leavesOf);
    const result: NavSection[] = built
      .map(({ section, items }) => ({
        id: section.id,
        label: section.label,
        icon: icon(section.icon),
        items: section.id === CATCH_ALL_SECTION ? [...items, ...unplaced] : items,
      }))
      .filter((section) => section.items.length > 0);
    // Dashboard is a direct link: a single-leaf section has no chevron.
    return home
      ? [{ id: 'home', label: home.label, icon: icon('home'), items: [{ id: home.to, label: home.label }] }, ...result]
      : result;
  }, [visibleItems, home]);

  const shell = theme.other.sideMenu;
  return (
    <ShellSidebar
      sections={sections}
      collapsed={collapsed}
      onExpand={() => setCollapsed(false)}
      title="Routed Operations"
      subtitle="Runs, routes and schedules"
      actions={(isRail) => (
        <Tooltip label={isRail ? 'Expand menu' : 'Collapse menu'} position="right" withArrow disabled={!isRail}>
          <UnstyledButton
            onClick={toggle}
            aria-label={isRail ? 'Expand menu' : 'Collapse menu'}
            c={shell.textSecondary}
            style={{ display: 'flex', alignItems: 'center', gap: 8, width: '100%', justifyContent: isRail ? 'center' : undefined }}
          >
            {isRail ? <PanelLeftOpen size={20} strokeWidth={1.5} /> : <PanelLeftClose size={20} strokeWidth={1.5} />}
            {!isRail && <span style={{ fontSize: 'var(--mantine-font-size-sm)' }}>Collapse menu</span>}
          </UnstyledButton>
        </Tooltip>
      )}
    />
  );
}
