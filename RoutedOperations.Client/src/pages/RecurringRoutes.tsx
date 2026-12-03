import { ExternalLink } from 'lucide-react';
import { Icon } from '../components/common/icon/Icon';
import { useMemo, useState } from 'react';
import { Button, Text, Box } from '@mantine/core';
import { useAuth } from '@/context/AuthContext';
import { TabStrip } from '@/components/common/TabStrip';
import ScheduledRoutes from './ScheduledRoutes';
import { LinehaulTab } from './recurring-routes/LinehaulTab';
import { RouteRosterTab } from './recurring-routes/RouteRosterTab';
import { LinehaulRosterTab } from './recurring-routes/LinehaulRosterTab';
import { SharedTargetsProvider } from './recurring-routes/SharedTargetsContext';
import styles from './RecurringRoutes.module.css';

// Recurring Routes page. Merges the Configurator's four tabs (Routes,
// Linehaul, Route Roster, Linehaul Roster) plus the Recurring Jobs external
// link into RoutedOperations. Ported 2026-08-12 from
// C:\Gitlab\Configurator_Root\Configurator\wwwroot\app\react\pages\tenant\RecurringRoutes.tsx.
//
// The Routes tab body is delegated to the existing ScheduledRoutes.tsx page
// (interactive map + coverage-polygon integration + unsaved-changes guard);
// the other three tabs are freshly ported.

type Tab = 'routes' | 'linehaul' | 'roster' | 'linehaul-roster';

const TABS: { key: Tab; label: string }[] = [
  { key: 'routes', label: 'Routes' },
  { key: 'linehaul', label: 'Linehaul' },
  { key: 'roster', label: 'Route Roster' },
  { key: 'linehaul-roster', label: 'Linehaul Roster' },
];

export default function RecurringRoutes() {
  const user = useAuth();
  const recurringJobsUrl = user.despatchWebBaseUrl
    ? `${user.despatchWebBaseUrl}/#!/recurringJobs`
    : null;
  const [activeTab, setActiveTab] = useState<Tab>('routes');
  // Once a tab has been visited, keep it mounted (rendered but hidden)
  // so switching back is instant instead of re-fetching from scratch.
  // Initial page load only mounts the default tab (Routes).
  const [mounted, setMounted] = useState<Set<Tab>>(() => new Set(['routes']));
  const activate = (t: Tab) => {
    setActiveTab(t);
    setMounted((prev) => (prev.has(t) ? prev : new Set(prev).add(t)));
  };
  const tabHidden = (t: Tab) => (activeTab === t ? '' : 'hidden');
  const shouldRender = useMemo(() => mounted, [mounted]);

  return (
    <SharedTargetsProvider>
    <Box h="100%" p="md" className={styles.s1}>
      {/* Page title lives in the top-of-app Header (see components/Layout/
          Header.tsx PAGE_NAMES). Keep the tagline; drop the inline h1 so
          the title isn't duplicated. */}
      <Text fz="xs" c="dimmed">
        Named routes covering a cluster of zip codes, rostered to a courier, agent, or NP per day.
        The roster feeds nightly prebook job creation and surfaces in RunViewer.
      </Text>

      <TabStrip tabs={TABS} active={activeTab} onChange={activate}>
        {recurringJobsUrl && (
          <Button
            type="button"
            size="compact-sm"
            fw={600}
            variant="subtle"
            color="gray"
            onClick={() => window.open(recurringJobsUrl, '_blank', 'noopener,noreferrer')}
            title="Opens the Recurring Jobs view in DespatchWeb (new tab)"
            rightSection={(
              <Icon lucide={ExternalLink} size={14} aria-hidden />
            )}
          >
            Recurring Jobs
          </Button>
        )}
      </TabStrip>

      {/* Every visited tab stays mounted (CSS hidden when inactive) so
          switching back doesn't re-fetch. Un-visited tabs stay un-mounted
          on first page load so the initial paint isn't blocked on
          four parallel fetches. */}
      {shouldRender.has('routes') && (
        <div className={tabHidden('routes')}><ScheduledRoutes /></div>
      )}
      {shouldRender.has('linehaul') && (
        <div className={tabHidden('linehaul')}><LinehaulTab /></div>
      )}
      {shouldRender.has('roster') && (
        <div className={tabHidden('roster')}><RouteRosterTab /></div>
      )}
      {shouldRender.has('linehaul-roster') && (
        <div className={tabHidden('linehaul-roster')}><LinehaulRosterTab /></div>
      )}
    </Box>
    </SharedTargetsProvider>
  );
}
