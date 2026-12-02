import { Link } from 'react-router-dom';
import { useMantineTheme } from '@mantine/core';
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
  title: string;
  hint: string;
  cards: HomeCard[];
}

function buildGroups(isUs: boolean): HomeGroup[] {
  // "postcodes" for NZ and AU, "ZIPs" for the US.
  const codes = isUs ? postcodePluralLabel(true).replace('Zips', 'ZIPs') : postcodePluralLabel(false).toLowerCase();
  return [
    {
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
      ],
    },
    {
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
      className="flex items-start gap-3.5 rounded-2xl p-[22px] transition hover:-translate-y-0.5 hover:shadow-md min-[860px]:col-span-2"
    >
      <span style={{ background: scrim.fillStrong }} className="grid h-16 w-16 flex-none place-items-center rounded-[14px]">
        <RoIcon name={card.icon} />
      </span>
      <span className="block">
        <span className="mb-[3px] mt-0.5 block text-xl font-semibold">{card.title}</span>
        <span style={{ color: scrim.bodyText }} className="block text-[14.5px] font-light">{card.blurb}</span>
        <span
          style={{ background: 'var(--mantine-primary-color-filled)', color: 'var(--mantine-primary-color-contrast)' }}
          className="mt-3 inline-block rounded-lg px-3.5 py-2 text-sm font-semibold"
        >
          {card.lead?.cta}
        </span>
      </span>
    </Link>
  );
}

function PageCard({ card }: { card: HomeCard }) {
  return (
    <Link
      to={card.to}
      style={{ background: 'var(--dd-surface-container)', color: 'var(--mantine-color-text)' }}
      className="group relative flex items-start gap-3.5 rounded-2xl px-[18px] pb-4 pt-[18px] transition hover:-translate-y-0.5 hover:shadow-md"
    >
      <span style={{ background: 'var(--mantine-primary-color-light)', color: 'var(--mantine-primary-color-light-color)' }} className="grid h-14 w-14 flex-none place-items-center rounded-[14px]">
        <RoIcon name={card.icon} />
      </span>
      <span className="block">
        <span className="mb-[3px] mt-0.5 block text-base font-semibold">{card.title}</span>
        <span className="block text-[13.5px] font-light">{card.blurb}</span>
      </span>
      <span style={{ color: 'var(--mantine-primary-color-light-color)' }} className="absolute right-3.5 top-3.5 opacity-0 transition-opacity group-hover:opacity-100">
        <RoIcon name="arrow" className="h-5 w-5" />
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

/** One panel with keyline dividers. Every count opens Route Viewer. A count
 *  that is still loading or could not be loaded shows a dash, never a zero. */
function TodayStrip({ summary }: { summary: TodaySummary | null }) {
  return (
    <section aria-label="Today" style={{ background: 'var(--dd-surface-container)' }} className="mb-7 grid grid-cols-2 overflow-hidden rounded-2xl min-[860px]:grid-cols-5">
      {COUNTS.map((count) => {
        const value = summary ? count.pick(summary) : null;
        const tone = value ? TONE[count.tone] : TONE.plain;
        return (
          <Link
            key={count.label}
            to="/route-viewer"
            style={{ borderColor: 'var(--dd-outline-variant)' }} className="flex items-center gap-3.5 border-t px-5 py-[18px] transition hover:bg-[var(--dd-surface)] min-[860px]:border-l min-[860px]:border-t-0 min-[860px]:first:border-l-0"
          >
            <span style={{ color: 'var(--mantine-primary-color-light-color)' }} className="flex-none"><RoIcon name={count.icon} /></span>
            <span className="block">
              <span style={{ color: tone }} className="block text-[26px] font-bold leading-[1.1]">{value ?? '-'}</span>
              <span className="block text-[13px] font-light">{count.label}</span>
            </span>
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

  return (
    <div style={{ background: 'var(--mantine-color-body)', color: 'var(--mantine-color-text)' }} className="h-full overflow-auto px-7 pb-12 pt-7 text-sm">
      <div className="max-w-[1240px]">
        <h1 className="mb-1 text-[30px] font-bold leading-[1.15] tracking-[-0.01em]">{greeting}</h1>
        <p className="mb-[22px] text-[15px] font-light">
          <span>{tenantLongDate(now, tenantClock)}</span>. Here is where today stands.
        </p>

        {today.status !== 'off' && <TodayStrip summary={today.summary} />}

        {groups.length === 0 && (
          <p style={{ background: 'var(--dd-surface-container)' }} className="rounded-2xl p-5 text-sm">
            None of the Routed Operations pages are switched on for you yet.
            Ask your administrator to switch on the pages you need in Access Control.
          </p>
        )}

        {groups.map((group) => (
          <section key={group.title} className="mb-7">
            <h2 className="mb-2.5 flex items-center gap-2.5 text-[13px] font-semibold uppercase tracking-[0.08em]">
              {group.title}
              <span className="text-[13px] font-light normal-case tracking-normal">{group.hint}</span>
            </h2>
            <div className="grid grid-cols-[repeat(auto-fill,minmax(250px,1fr))] gap-3.5">
              {group.cards.map((card) =>
                card.lead ? <LeadCard key={card.to} card={card} /> : <PageCard key={card.to} card={card} />,
              )}
            </div>
          </section>
        ))}
      </div>
    </div>
  );
}
