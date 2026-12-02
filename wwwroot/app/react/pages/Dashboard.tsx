import { Link } from 'react-router-dom';
import { Box, Button, Card, SimpleGrid, Stack, Text, Title } from '@mantine/core';
import { PanelHeader } from '../components/common/PanelHeader';
import { useAuth } from '../context/AuthContext';
import { useVisibleFeatures } from '../hooks/queries/useVisibleFeatures';
import { useTodaySummary } from '../hooks/queries/useTodaySummary';
import type { TodaySummary } from '../lib/todaySummary';
import { makeFeatureAllowed, type RoFeatureKey } from '../lib/accessSwitches';
import { isPartnerDeniedPath } from '../lib/partnerAccess';
import { postcodePluralLabel } from '../lib/tenantLabels';
import { tenantHour, tenantLongDate } from '../lib/tenantDate';
import { RoIcon, type RoIconName } from '../components/common/RoIcon';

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
  /** The page most people open first: its button sits in the Today panel. */
  lead?: { cta: string };
}

interface HomeGroup {
  title: string;
  hint: string;
  icon: RoIconName;
  cards: HomeCard[];
}

function buildGroups(isUs: boolean): HomeGroup[] {
  // "postcodes" for NZ and AU, "ZIPs" for the US.
  const codes = isUs ? postcodePluralLabel(true).replace('Zips', 'ZIPs') : postcodePluralLabel(false).toLowerCase();
  return [
    {
      title: 'Run the day',
      hint: 'What is happening right now',
      icon: 'route',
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
      ],
    },
    {
      title: 'Plan',
      hint: 'Set up the work before it happens',
      icon: 'calendar',
      cards: [
        { to: '/recurring-routes', title: 'Recurring Routes', blurb: `Your regular routes: the ${codes} they cover and who runs them.`, icon: 'repeat', keys: ['ro-recurring-routes'] },
        { to: '/schedules-new', title: 'Schedules', blurb: 'Which days and times each service runs, and for which customers.', icon: 'calendar', keys: ['ro-schedules-new'] },
        { to: '/client-overrides', title: 'Client Overrides', blurb: 'Exceptions to the schedule for one customer.', icon: 'sliders', keys: ['ro-client-overrides'] },
        { to: '/driver-scheduling', title: 'Driver Rostering', blurb: 'Who is available, when, and on which route.', icon: 'users', keys: ['ro-driver-rostering'] },
        { to: '/polygon-builder', title: 'Polygon Builder', blurb: `Pick the ${codes} a route or zone covers on the map.`, icon: 'polygon', keys: ['ro-polygon-builder'] },
      ],
    },
    {
      title: 'Tools',
      hint: 'Used now and then',
      icon: 'tools',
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


/** One page in a group panel: a row, like a task row on despatchweb. */
function PageRow({ card }: { card: HomeCard }) {
  return (
    <Link
      to={card.to}
      style={{ color: 'var(--mantine-color-text)', borderRadius: 'var(--mantine-radius-sm)' }}
      className="group relative flex items-start gap-3 p-3 transition-colors hover:bg-[var(--dd-surface)]"
    >
      <span
        style={{ background: 'var(--mantine-primary-color-light)', color: 'var(--mantine-primary-color-light-color)', borderRadius: 'var(--mantine-radius-sm)' }}
        className="grid h-10 w-10 flex-none place-items-center"
      >
        <RoIcon name={card.icon} className="h-6 w-6" />
      </span>
      <span className="block min-w-0">
        <span className="block text-[15px] font-semibold">{card.title}</span>
        <Text component="span" c="dimmed" fz={13} fw={300} className="block">{card.blurb}</Text>
      </span>
      <span style={{ color: 'var(--mantine-primary-color-light-color)' }} className="absolute right-3 top-3 opacity-0 transition-opacity group-hover:opacity-100">
        <RoIcon name="arrow" className="h-4 w-4" />
      </span>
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

/** The counts as one panel body with keyline dividers. Every count opens Route
 *  Viewer. A count that is still loading or could not be loaded shows a dash,
 *  never a zero. */
function TodayCounts({ summary }: { summary: TodaySummary | null }) {
  return (
    <div className="grid grid-cols-2 min-[860px]:grid-cols-5">
      {COUNTS.map((count, i) => {
        const value = summary ? count.pick(summary) : null;
        const tone = value ? TONE[count.tone] : TONE.plain;
        return (
          <Link
            key={count.label}
            to="/route-viewer"
            style={{ borderColor: 'var(--dd-outline-variant)' }}
            className={`flex items-center gap-3.5 px-5 py-[18px] transition-colors hover:bg-[var(--dd-surface)] min-[860px]:border-l min-[860px]:first:border-l-0 ${i >= 2 ? 'border-t min-[860px]:border-t-0' : ''} ${i % 2 === 1 ? 'border-l min-[860px]:border-l' : ''}`}
          >
            <span style={{ color: 'var(--mantine-primary-color-light-color)' }} className="flex-none"><RoIcon name={count.icon} className="h-7 w-7" /></span>
            <span className="block">
              <span style={{ color: tone }} className="block text-[26px] font-bold leading-[1.1]">{value ?? '-'}</span>
              <span className="block text-[13px] font-light">{count.label}</span>
            </span>
          </Link>
        );
      })}
    </div>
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
  const lead = groups.flatMap((group) => group.cards).find((card) => card.lead);

  const now = new Date();
  const tenantClock = { isUsTenant: user.isUsTenant, timeZone: user.timeZone };
  const firstName = (user.fullName ?? '').trim().split(/\s+/)[0];
  const greeting = `Good ${partOfDay(tenantHour(now, tenantClock))}${firstName ? `, ${firstName}` : ''}`;

  return (
    <Box h="100%" bg="var(--mantine-color-body)" c="var(--mantine-color-text)" fz={14} style={{ overflow: 'auto' }}>
      <Stack gap={16} p={{ base: 12, md: 16 }} maw={1240} pb={48}>
        <div>
          <Title order={1} fz={26} fw={700} lh={1.15} style={{ letterSpacing: '-0.01em' }}>{greeting}</Title>
          <Text fz={14} fw={300} c="dimmed" mt={2}>
            <span>{tenantLongDate(now, tenantClock)}</span>. Here is where today stands.
          </Text>
        </div>

        {today.status !== 'off' && (
          <Card withBorder p={0} component="section" aria-label="Today" style={{ overflow: 'hidden' }}>
            <PanelHeader
              icon={<RoIcon name="calendar" className="h-5 w-5" />}
              title="Today"
              order={3}
              action={lead?.lead && (
                <Button component={Link} to={lead.to} size="compact-sm" rightSection={<RoIcon name="arrow" className="h-4 w-4" />}>
                  {lead.lead.cta}
                </Button>
              )}
            />
            <TodayCounts summary={today.summary} />
          </Card>
        )}

        {groups.length === 0 && (
          <Card withBorder p="lg">
            <Text fz={14}>
              None of the Routed Operations pages are switched on for you yet.
              Ask your administrator to switch on the pages you need in Access Control.
            </Text>
          </Card>
        )}

        {groups.map((group) => (
          <Card key={group.title} withBorder p={0} component="section" style={{ overflow: 'hidden' }}>
            <PanelHeader
              icon={<RoIcon name={group.icon} className="h-5 w-5" />}
              title={group.title}
              count={group.cards.length}
              action={<Text component="span" fz={13} fw={300} c="dimmed" visibleFrom="sm">{group.hint}</Text>}
            />
            <SimpleGrid cols={{ base: 1, sm: 2, lg: 3 }} spacing={4} verticalSpacing={4} p={8}>
              {group.cards.map((card) => <PageRow key={card.to} card={card} />)}
            </SimpleGrid>
          </Card>
        ))}
      </Stack>
    </Box>
  );
}
