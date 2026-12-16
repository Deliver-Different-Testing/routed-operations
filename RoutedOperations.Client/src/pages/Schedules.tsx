import { useMemo, useState } from 'react';
import { Text, Box } from '@mantine/core';
import { useAuth } from '../context/AuthContext';
import { TabStrip } from '../components/common/TabStrip';
import { postcodeGroupLabel } from '../lib/tenantLabels';
import { SchedulesTab } from './schedules/SchedulesTab';
import { ZonesTab } from './schedules/ZonesTab';
import { ZoneGroupsTab } from './schedules/ZoneGroupsTab';
import styles from './Schedules.module.css';

// Schedules module. Nightly booking template surface (tblBulkRunSchedule)
// plus the territory data the templates reference (postcode groups, zones,
// zone groups). Distinct from Recurring Routes (which lives on
// the Configurator Route entity) - the two are sibling top-level nav
// entries.

type Tab = 'schedules' | 'zones' | 'postcode-groups';

export default function Schedules() {
  const user = useAuth();
  const isUs = user.isUsTenant;
  // Tab labels adapt per tenant. NZ operators call BulkZonePostcodeGroup
  // "Postcode Groups"; US operators say "Zip Groups" for the same rows.
  // The Depots tab went in spec 2026-12-09 B2.
  const TABS: { key: Tab; label: string }[] = [
    { key: 'schedules', label: 'Schedules' },
    { key: 'zones', label: 'Zones' },
    { key: 'postcode-groups', label: postcodeGroupLabel(isUs, true) },
  ];
  const [activeTab, setActiveTab] = useState<Tab>('schedules');
  // Keep-alive pattern (matches RecurringRoutes.tsx): once a tab has been
  // visited, keep its subtree mounted (hidden via [hidden]) so switching back is
  // instant instead of re-fetching. Un-visited tabs are un-mounted on first
  // paint so we do not fire N parallel bootstraps.
  const [mounted, setMounted] = useState<Set<Tab>>(() => new Set(['schedules']));
  const activate = (t: Tab) => {
    setActiveTab(t);
    setMounted((prev) => (prev.has(t) ? prev : new Set(prev).add(t)));
  };
  // Hide with the [hidden] attribute, not a 'hidden' class: there is no .hidden
  // rule since Tailwind went (styles/base.css only styles [hidden]), so a class
  // left every visited tab on screen, stacked (spec 2026-12-09 M1).
  const tabHidden = (t: Tab) => activeTab !== t;
  const shouldRender = useMemo(() => mounted, [mounted]);

  return (
    <Box h="100%" p="md" className={styles.s1}>
      {/* Page title lives in the top-of-app Header (see Header.tsx
          PAGE_NAMES). Keep the tagline; drop the inline h1 to avoid a
          duplicate. */}
      <Text fz="xs" c="dimmed">
        Booking templates that drive the nightly prebook cron. Configure schedule
        active zones, cutoffs, linehaul legs, and the postcode territory each
        schedule points at.
      </Text>

      <TabStrip tabs={TABS} active={activeTab} onChange={activate} />

      {shouldRender.has('schedules') && (
        <div hidden={tabHidden('schedules')}><SchedulesTab /></div>
      )}
      {shouldRender.has('zones') && (
        <div hidden={tabHidden('zones')}><ZonesTab /></div>
      )}
      {shouldRender.has('postcode-groups') && (
        <div hidden={tabHidden('postcode-groups')}><ZoneGroupsTab active={!tabHidden('postcode-groups')} /></div>
      )}
    </Box>
  );
}
