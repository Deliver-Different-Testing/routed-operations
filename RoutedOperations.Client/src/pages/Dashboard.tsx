import { Link } from 'react-router';
import { useCallback, useMemo, useState } from 'react';
import { useMantineTheme, Text, Box } from '@mantine/core';
import { heroBackground } from '../styles/heroBackground';
import { useAuth } from '../context/AuthContext';
import { useVisibleFeatures } from '../hooks/queries/useVisibleFeatures';
import { useTodaySummary } from '../hooks/queries/useTodaySummary';
import type { TodaySummary } from '../lib/todaySummary';
import { makeFeatureAllowed, type RoFeatureKey } from '../lib/accessSwitches';
import { isPartnerDeniedPath } from '../lib/partnerAccess';
import { postcodePluralLabel } from '../lib/tenantLabels';
import { tenantHour, tenantLongDate } from '../lib/tenantDate';
import { RoIcon, type RoIconName } from '../components/common/RoIcon';
import { BoxShell } from '../components/common/box-shell/BoxShell';
import { boxShellLayoutProps, useBoxLayout } from '../components/common/box-shell/useBoxLayout';
import { LayoutsMenu } from '../components/common/box-shell/LayoutsMenu';
import {
  DASHBOARD_PAGE, DashboardBoxes, createDashboardBoxes, createDefaultDashboardLayout, dashboardStorageKeys,
} from './dashboardBoxes';
import styles from './Dashboard.module.css';

// The Routed Operations home page: one card per page, grouped by what the
// person is there to do, each with an icon and one plain line saying what
// the page is for. Above the cards, today's counts, read from the same data
// Route Viewer loads (see lib/todaySummary), for a person who can open it.
//
// A card shows only when the person can open its page. That is the same rule
// the Sidebar and the route guard use (Access Control switches, the network
// partner list), so the home page never offers a link
// that lands on "This page isn't available".

interface HomeCard {
  to: string;
  title: string;
  blurb: string;
  icon: RoIconName;
  /** Every switch the page sits behind. A Route Viewer child needs the
   *  group's switch and its own, as in navItems. */
  keys: readonly RoFeatureKey[];
  /** Wide card with a button, for the page most people open first. */
  lead?: { cta: string };
}

interface HomeGroup {
  /** The movable panel this group's cards sit in. */
  box: string;
  title: string;
  hint: string;
  cards: HomeCard[];
}

function buildGroups(isUs: boolean): HomeGroup[] {
  // "postcodes" for NZ and AU, "ZIPs" for the US.
  const codes = isUs ? postcodePluralLabel(true).replace('Zips', 'ZIPs') : postcodePluralLabel(false).toLowerCase();
  return [
    {
      box: DashboardBoxes.Run,
      title: 'Run the day',
      hint: 'What is happening right now',
      cards: [
        {
          to: '/route-viewer',
          title: 'Route Viewer',
          blurb: 'Every run for the day on one screen. Assign a driver or partner, follow progress on the map, and deal with exceptions.',
          icon: 'route',
          keys: ['ro-route-viewer', 'ro-route-viewer-runs'],
          lead: { cta: "Open today's runs" },
        },
        { to: '/route-viewer/linehaul', title: 'Linehaul', blurb: 'Follow freight between depots and airports, leg by leg.', icon: 'plane', keys: ['ro-route-viewer', 'ro-linehaul'] },
        { to: '/route-viewer/scans', title: 'Scan Manager', blurb: 'See every scan, and what has not been scanned yet.', icon: 'scan', keys: ['ro-route-viewer', 'ro-scan-manager'] },
        { to: '/route-viewer/print', title: 'Print Manager', blurb: 'Print run sheets and labels for a run.', icon: 'print', keys: ['ro-route-viewer', 'ro-print-manager'] },
        { to: '/route-viewer/cs', title: 'Customer Services', blurb: 'Find a job fast when a customer calls.', icon: 'headset', keys: ['ro-route-viewer', 'ro-customer-services'] },
        { to: '/route-viewer/messages', title: 'Message Centre', blurb: 'Text, email or ring receivers now or later, and see what they said.', icon: 'message', keys: ['ro-route-viewer', 'ro-message-centre'] },
      ],
    },
    {
      box: DashboardBoxes.Plan,
      title: 'Plan',
      hint: 'Set up the work before it happens',
      cards: [
        { to: '/recurring-routes', title: 'Recurring Routes', blurb: `Your regular routes: the ${codes} they cover and who runs them.`, icon: 'repeat', keys: ['ro-recurring-routes'] },
        { to: '/schedules-new', title: 'Schedules', blurb: 'Which days and times each service runs, and for which customers.', icon: 'calendar', keys: ['ro-schedules-new'] },
        { to: '/client-overrides', title: 'Client Overrides', blurb: 'Exceptions to the schedule for one customer.', icon: 'sliders', keys: ['ro-client-overrides'] },
        { to: '/driver-scheduling', title: 'Driver Rostering', blurb: 'Who is available, when, and on which route.', icon: 'users', keys: ['ro-driver-rostering'] },
        { to: '/polygon-builder', title: 'Polygon Builder', blurb: `Pick the ${codes} a route or zone covers on the map.`, icon: 'polygon', keys: ['ro-polygon-builder'] },
      ],
    },
    {
      box: DashboardBoxes.Tools,
      title: 'Tools',
      hint: 'Used now and then',
      cards: [
        { to: '/bulk-import', title: 'Bulk Import', blurb: 'Load many jobs at once from a spreadsheet.', icon: 'upload', keys: ['ro-bulk-import'] },
        { to: '/routes', title: 'Route Builder', blurb: 'Build and edit one-off runs by hand on the map.', icon: 'map', keys: ['ro-route-builder'] },
        { to: '/quoting', title: 'Quoting', blurb: 'Work out drivers needed and cost for a new piece of work.', icon: 'calculator', keys: ['ro-quoting'] },
        { to: '/auto-assign-log', title: 'Auto-Assign Log', blurb: 'See which jobs were put on a run automatically, and why.', icon: 'checklist', keys: ['ro-auto-assign-log'] },
      ],
    },
  ];
}

/** "morning" before noon, "afternoon" until 5pm, then "evening", by the
 *  tenant's clock. The zone can arrive as a Windows name, which tenantHour
 *  converts the same way every other Routed Operations page does. */
function partOfDay(hour: number): 'morning' | 'afternoon' | 'evening' {
  if (hour < 12) return 'morning';
  if (hour < 17) return 'afternoon';
  return 'evening';
}

function LeadCard({ card }: { card: HomeCard }) {
  // The one hero surface: the tenant's shell colour with the radial highlight (the brand's hero carve-out).
  const { shell, scrim } = useMantineTheme().other;
  return (
    <Link
      to={card.to}
      style={{ background: heroBackground(shell.appBar), color: scrim.text }}
      className={styles.s1}
    >
      <Text style={{ background: scrim.fillStrong }} component="span" display="grid" h={64} w={64} flex="none" className={styles.s2}>
        <RoIcon name={card.icon} />
      </Text>
      <Text component="span" display="block">
        <Text component="span" mt={2} display="block" fz="xl" fw={600} className={styles.s3}>{card.title}</Text>
        <Text style={{ color: scrim.bodyText }} component="span" display="block" fw={300} className={styles.s4}>{card.blurb}</Text>
        <Text
          style={{ background: 'var(--mantine-primary-color-filled)', color: 'var(--mantine-primary-color-contrast)' }}
          component="span" mt="sm" display="inline-block" bdrs="sm" px={14} py={8} fz="sm" fw={600}
        >
          {card.lead?.cta}
        </Text>
      </Text>
    </Link>
  );
}

function PageCard({ card }: { card: HomeCard }) {
  return (
    <Link
      to={card.to}
      style={{ background: 'var(--dd-surface-container)', color: 'var(--mantine-color-text)' }}
      className={styles.s5}
    >
      <Text style={{ background: 'var(--mantine-primary-color-light)', color: 'var(--mantine-primary-color-light-color)' }} component="span" display="grid" h={56} w={56} flex="none" className={styles.s2}>
        <RoIcon name={card.icon} />
      </Text>
      <Text component="span" display="block">
        <Text component="span" mt={2} display="block" fz="md" fw={600} className={styles.s3}>{card.title}</Text>
        <Text component="span" display="block" fw={300} className={styles.s6}>{card.blurb}</Text>
      </Text>
      <Text style={{ color: 'var(--mantine-primary-color-light-color)' }} component="span" pos="absolute" right={14} top={14} className={styles.s7}>
        <RoIcon name="arrow" className={styles.s8} />
      </Text>
    </Link>
  );
}

const ROUTE_VIEWER_KEYS: readonly RoFeatureKey[] = ['ro-route-viewer', 'ro-route-viewer-runs'];

type Tone = 'plain' | 'good' | 'warn' | 'bad';
const TONE: Record<Tone, string> = {
  plain: 'var(--mantine-color-text)',
  good: 'var(--mantine-color-green-text)',
  warn: 'var(--mantine-color-orange-text)',
  bad: 'var(--mantine-color-red-text)',
};

interface Count {
  label: string;
  icon: RoIconName;
  pick: (summary: TodaySummary) => number;
  /** Colour when the count is above zero. Zero is always plain. */
  tone: Tone;
}

const COUNTS: readonly Count[] = [
  { label: 'Runs today', icon: 'route', pick: (s) => s.runs, tone: 'plain' },
  { label: 'Jobs today', icon: 'box', pick: (s) => s.jobs, tone: 'plain' },
  { label: 'Picked up', icon: 'scan', pick: (s) => s.pickedUp, tone: 'good' },
  { label: 'Runs with nobody assigned', icon: 'truck', pick: (s) => s.unassignedRuns, tone: 'warn' },
  { label: 'On the exceptions list', icon: 'alert', pick: (s) => s.exceptions, tone: 'bad' },
];

/** One panel with keyline dividers. Every count opens Route Viewer. A count
 *  that is still loading or could not be loaded shows a dash, never a zero. */
function TodayStrip({ summary }: { summary: TodaySummary | null }) {
  return (
    <section aria-label="Today" style={{ background: 'var(--dd-surface-container)' }} className={styles.s9}>
      {COUNTS.map((count) => {
        const value = summary ? count.pick(summary) : null;
        const tone = value ? TONE[count.tone] : TONE.plain;
        return (
          <Link
            key={count.label}
            to="/route-viewer"
            style={{ borderColor: 'var(--dd-outline-variant)' }} className={styles.s10}
          >
            <Text style={{ color: 'var(--mantine-primary-color-light-color)' }} component="span" flex="none"><RoIcon name={count.icon} /></Text>
            <Text component="span" display="block">
              <Text style={{ color: tone }} component="span" display="block" fw={700} className={styles.s11}>{value ?? '-'}</Text>
              <Text component="span" display="block" fw={300} className={styles.s12}>{count.label}</Text>
            </Text>
          </Link>
        );
      })}
    </section>
  );
}

export default function Dashboard() {
  const user = useAuth();
  const { visibleFeatures, status } = useVisibleFeatures();

  const allowed = user.bypassesFeatureSwitches ? () => true : makeFeatureAllowed(status, visibleFeatures);
  const canOpen = (card: HomeCard) =>
    !(user.isNetworkPartner && isPartnerDeniedPath(card.to))
    && card.keys.every((key) => allowed(key));

  // Today's counts only for a person who can open Route Viewer, and only once
  // the switches have answered, so nothing is requested for anyone else.
  const canSeeToday = !(user.isNetworkPartner && isPartnerDeniedPath('/route-viewer'))
    && (user.bypassesFeatureSwitches || (status === 'ready' && ROUTE_VIEWER_KEYS.every((key) => allowed(key))));
  const today = useTodaySummary(canSeeToday);

  const groups = buildGroups(user.isUsTenant)
    .map((group) => ({ ...group, cards: group.cards.filter(canOpen) }))
    .filter((group) => group.cards.length > 0);

  const now = new Date();
  const tenantClock = { isUsTenant: user.isUsTenant, timeZone: user.timeZone };
  const firstName = (user.fullName ?? '').trim().split(/\s+/)[0];
  const greeting = `Good ${partOfDay(tenantHour(now, tenantClock))}${firstName ? `, ${firstName}` : ''}`;

  const contactId = user.contactId ?? null;
  const storageKeys = useMemo(() => dashboardStorageKeys(contactId), [contactId]);
  const boxLayout = useBoxLayout({
    storageKeys,
    page: DASHBOARD_PAGE,
    createBoxes: createDashboardBoxes,
    createDefaultLayout: createDefaultDashboardLayout,
  });
  const [columnEditMode, setColumnEditMode] = useState(false);

  // A panel nobody can use today (no counts, or no card in its group) is left out
  // rather than shown empty. The saved layout keeps its place for when it returns.
  const present = new Set<string>(groups.map((g) => g.box));
  if (today.status !== 'off') present.add(DashboardBoxes.Today);
  const boxes = Object.fromEntries(
    Object.entries(boxLayout.boxes).map(([key, box]) => [key, { ...box, visible: box.visible !== false && present.has(key) }]),
  );

  const renderBoxContent = useCallback((boxName: string) => {
    if (boxName === DashboardBoxes.Today) return <TodayStrip summary={today.summary} />;
    const group = groups.find((g) => g.box === boxName);
    if (!group) return null;
    return (
      <Box className={styles.boxBody}>
        <Text component="p" fw={300} c="dimmed" m={0} mb="sm" fz="sm">{group.hint}</Text>
        <Box display="grid" className={styles.s20}>
          {group.cards.map((card) =>
            card.lead ? <LeadCard key={card.to} card={card} /> : <PageCard key={card.to} card={card} />,
          )}
        </Box>
      </Box>
    );
    // groups and today are rebuilt each render; their content is what changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [today.summary, groups.map((g) => `${g.box}:${g.cards.length}`).join('|')]);

  return (
    <Box style={{ background: 'var(--mantine-color-body)', color: 'var(--mantine-color-text)' }} h="100%" px={28} pb={28} pt={28} fz="sm" className={styles.s13}>
      <Box className={styles.page}>
        <Box className={styles.headRow}>
          <Box>
            <h1 className={styles.s15}>{greeting}</h1>
            <Text component="p" fw={300} className={styles.s16}>
              <span>{tenantLongDate(now, tenantClock)}</span>. Here is where today stands.
            </Text>
          </Box>
          {groups.length > 0 && (
            <LayoutsMenu
              boxLayout={boxLayout}
              columnEditMode={columnEditMode}
              onToggleColumnEditMode={() => setColumnEditMode((v) => !v)}
            />
          )}
        </Box>

        {groups.length === 0 ? (
          <Text style={{ background: 'var(--dd-surface-container)' }} component="p" bdrs="var(--mantine-radius-card)" p="lg" fz="sm">
            None of the Routed Operations pages are switched on for you yet.
            Ask your administrator to switch on the pages you need in Access Control.
          </Text>
        ) : (
          <Box className={styles.shell}>
            <BoxShell
              {...boxShellLayoutProps(boxLayout)}
              boxes={boxes}
              renderBoxContent={renderBoxContent}
              onRefreshBox={() => undefined}
              columnEditMode={columnEditMode}
              onExitColumnEditMode={() => setColumnEditMode(false)}
            />
          </Box>
        )}
      </Box>
    </Box>
  );
}
