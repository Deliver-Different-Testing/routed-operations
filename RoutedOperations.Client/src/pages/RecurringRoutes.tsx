import { ExternalLink, Info } from 'lucide-react';
import { Icon } from '../components/common/icon/Icon';
import { useState } from 'react';
import { useSearchParams } from 'react-router';
import { ActionIcon, Anchor, Group, Popover, Text, Box } from '@mantine/core';
import { useAuth } from '@/context/AuthContext';
import { TabStrip } from '@/components/common/TabStrip';
import ScheduledRoutes from './ScheduledRoutes';
import { LinehaulTab } from './recurring-routes/LinehaulTab';
import { RouteRosterTab } from './recurring-routes/RouteRosterTab';
import { LinehaulRosterTab } from './recurring-routes/LinehaulRosterTab';
import { SharedTargetsProvider } from './recurring-routes/SharedTargetsContext';
import { RECURRING_ROUTES_TABS as TABS, parseRecurringRoutesTab, type RecurringRoutesTab as Tab } from '../lib/recurringRoutesTab';
import styles from './RecurringRoutes.module.css';

// Recurring Routes page. Merges the Configurator's four tabs (Routes,
// Linehaul, Route Roster, Linehaul Roster) plus the Recurring Jobs external
// link into RoutedOperations. Ported 2026-08-12 from
// the Configurator repo (wwwroot/app/react/pages/tenant/RecurringRoutes.tsx).
//
// The Routes tab body is delegated to the existing ScheduledRoutes.tsx page
// (interactive map + coverage-polygon integration + unsaved-changes guard);
// the other three tabs are freshly ported. The active tab lives in ?tab= so
// reload, back and shared links land on the same tab.

export default function RecurringRoutes() {
  const user = useAuth();
  const recurringJobsUrl = user.despatchWebBaseUrl
    ? `${user.despatchWebBaseUrl}/#!/recurringJobs`
    : null;
  const [params, setParams] = useSearchParams();
  const activeTab = parseRecurringRoutesTab(params.get('tab'));
  // Once a tab has been visited, keep it mounted (rendered but hidden)
  // so switching back is instant instead of re-fetching from scratch.
  // Initial page load only mounts the default tab (Routes).
  const [mounted, setMounted] = useState<Set<Tab>>(() => new Set([activeTab]));
  const activate = (t: Tab) => {
    setParams((prev) => {
      const next = new URLSearchParams(prev);
      if (t === 'routes') next.delete('tab'); else next.set('tab', t);
      return next;
    }, { replace: true });
    setMounted((prev) => (prev.has(t) ? prev : new Set(prev).add(t)));
  };
  // Hide with the [hidden] attribute, not a 'hidden' class: there is no .hidden
  // rule since Tailwind went (styles/base.css only styles [hidden]), so a class
  // left every visited tab on screen, stacked (spec 2026-12-09 M1).
  const tabHidden = (t: Tab) => activeTab !== t;
  // A back/forward or pasted link can change the tab without going through activate().
  const shouldRender = mounted.has(activeTab) ? mounted : new Set(mounted).add(activeTab);

  return (
    <SharedTargetsProvider>
    <Box h="100%" p="md" className={styles.s1}>
      {/* Page title lives in the top-of-app Header (see components/Layout/
          Header.tsx PAGE_NAMES). Keep the tagline; drop the inline h1 so
          the title isn't duplicated. */}
      <Group justify="space-between" align="center" wrap="nowrap" mb="xs">
        <Group gap={4} wrap="nowrap">
          <Text fz="xs" c="dimmed">
            Named routes covering a cluster of zip codes, rostered to a courier, agent, or NP per day.
          </Text>
          <Popover width={280} position="bottom-start" withArrow shadow="md">
            <Popover.Target>
              <ActionIcon variant="subtle" color="gray" size="sm" aria-label="How rosters are used">
                <Icon lucide={Info} size={14} aria-hidden />
              </ActionIcon>
            </Popover.Target>
            <Popover.Dropdown>
              <Text fz="xs">The roster feeds nightly prebook job creation and surfaces in RunViewer.</Text>
            </Popover.Dropdown>
          </Popover>
        </Group>
        {recurringJobsUrl && (
          <Anchor
            href={recurringJobsUrl}
            target="_blank"
            rel="noopener noreferrer"
            fz="sm"
            fw={600}
            aria-label="Recurring Jobs (opens in a new tab)"
            title="Opens the Recurring Jobs view in DespatchWeb (new tab)"
          >
            <Group gap={4} wrap="nowrap">
              Recurring Jobs
              <Icon lucide={ExternalLink} size={14} aria-hidden />
            </Group>
          </Anchor>
        )}
      </Group>

      <TabStrip tabs={TABS} active={activeTab} onChange={activate} />

      {/* Every visited tab stays mounted ([hidden] when inactive) so
          switching back doesn't re-fetch. Un-visited tabs stay un-mounted
          on first page load so the initial paint isn't blocked on
          four parallel fetches. */}
      {shouldRender.has('routes') && (
        <div hidden={tabHidden('routes')}><ScheduledRoutes /></div>
      )}
      {shouldRender.has('linehaul') && (
        <div hidden={tabHidden('linehaul')}><LinehaulTab /></div>
      )}
      {shouldRender.has('roster') && (
        <div hidden={tabHidden('roster')}><RouteRosterTab /></div>
      )}
      {shouldRender.has('linehaul-roster') && (
        <div hidden={tabHidden('linehaul-roster')}><LinehaulRosterTab /></div>
      )}
    </Box>
    </SharedTargetsProvider>
  );
}
