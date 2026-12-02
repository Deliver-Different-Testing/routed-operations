import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { ActionIcon, Avatar, Box, CloseButton, Group, Paper, Text, TextInput, Tooltip, UnstyledButton, useMantineTheme } from '@mantine/core';
import { ChevronRight, PanelLeft } from 'lucide-react';
import { BrandLogo } from './BrandLogo';
import { ThemeMenu } from './ThemeMenu';
import classes from './Header.module.css';
import { useAuth } from '../../context/AuthContext';
import { useGlobalSearch } from '../../context/GlobalSearchContext';
import { routeViewerService } from '../../services/routeViewerService';
import { usePageAccess } from '../../hooks/queries/useVisibleFeatures';
import { routeGates } from '../../lib/accessSwitches';
import { navItems } from './navItems';
import { tenantZoneLabel } from '../../lib/tenantDate';

/**
 * Layout header. Renders the tenant / user identity strip plus a
 * centered global job search box on both `/routes` (Route Builder) and
 * `/route-viewer/*` (Route Viewer). On Route Builder the search
 * scopes to the current in-memory cockpit view via GlobalSearchContext.
 * On Route Viewer it queries the backend
 * (`GET /api/runviewer/jobs/search?jobNumber=`) with a 250ms debounce
 * and jumps the cockpit to the picked job by navigating to
 * `/route-viewer?jobNumber=...` which the RunViewer page's deep-link
 * chain resolves.
 *
 * The bar takes the tenant's Branding primary (theme.other.shell), else Ink,
 * with content colours from theme.other.scrim so it reads on any primary.
 */
// Path → display name mapping. Kept in sync with the sidebar labels
// in components/Layout/Sidebar.tsx. Deep paths under /route-viewer/*
// resolve to their child label so the header title always matches the
// currently-highlighted sidebar entry.
const PAGE_NAMES: Array<[string, string]> = [
  ['/dashboard', 'Dashboard'],
  ['/bulk-import', 'Bulk Import'],
  ['/routes', 'Route Builder'],
  ['/quoting', 'Quoting'],
  ['/recurring-routes', 'Recurring Routes'],
  ['/schedules', 'Schedules'],
  ['/polygon-builder', 'Polygon Builder'],
  ['/auto-assign-log', 'Auto-Assign Log'],
  ['/historic-archive', 'Historic Archive Upload'],
  ['/route-viewer/scans', 'Scan Manager'],
  ['/route-viewer/print', 'Print Manager'],
  ['/route-viewer/cs', 'Customer Services'],
  ['/route-viewer/linehaul', 'Linehaul'],
  ['/route-viewer', 'Route Viewer'], // must come AFTER the /route-viewer/* children
];

/** Two letters for the avatar: first and last name, else the email. */
export function initialsOf(fullName: string | null, email: string | null): string {
  const parts = (fullName ?? '').trim().split(/\s+/).filter(Boolean);
  if (parts.length >= 2) return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (email ?? '').slice(0, 1).toUpperCase();
}

/** Breadcrumb: the owning menu group, then the page. Pages outside a group are a single crumb. */
export function crumbsFor(pathname: string): string[] {
  const page = resolvePageName(pathname);
  if (!page) return [];
  if (pathname.startsWith('/route-viewer/')) return ['Route Viewer', page];
  return [page];
}

function resolvePageName(pathname: string): string {
  for (const [prefix, name] of PAGE_NAMES) {
    if (pathname === prefix || pathname.startsWith(prefix + '/')) return name;
  }
  return '';
}

/** The dropdown under the search box: a floating, hairline-bordered panel. */
function ResultsPanel({ children }: { children: ReactNode }) {
  return (
    <Paper
      withBorder
      shadow="md"
      radius="sm"
      pos="absolute"
      left={0}
      right={0}
      top="100%"
      mt={4}
      mah={320}
      style={{ overflowY: 'auto', zIndex: 30, borderColor: 'var(--dd-outline-variant)' }}
    >
      {children}
    </Paper>
  );
}

/** One result row. mousedown (not click) so it fires before the input's blur closes the list. */
function ResultRow({ onPick, title, detail }: { onPick: () => void; title: ReactNode; detail: string }) {
  return (
    <UnstyledButton
      type="button"
      w="100%"
      px="sm"
      py={6}
      onMouseDown={(e) => {
        e.preventDefault();
        onPick();
      }}
      style={{ display: 'block', textAlign: 'left', borderTop: '1px solid var(--dd-outline-variant)' }}
    >
      <Text fz="xs" fw={500}>{title}</Text>
      <Text fz={10} c="dimmed">{detail}</Text>
    </UnstyledButton>
  );
}

const jobTitle = (hit: { jobNumber?: string | null; bulkJobId: number; clientCode?: string | null }) => (
  <>
    {hit.jobNumber ?? `Job #${hit.bulkJobId}`}
    {hit.clientCode && <Text span fz="xs" c="dimmed" ml="xs" fw={400}>{hit.clientCode}</Text>}
  </>
);

interface HeaderProps {
  /** Whether the side menu is open (full on desktop, drawer on mobile). */
  sidebarOpen?: boolean;
  /** Renders the menu toggle, logo and keyline at the left of the bar when given. */
  onToggleSidebar?: () => void;
}

export function Header({ sidebarOpen = true, onToggleSidebar }: HeaderProps = {}) {
  const user = useAuth();
  const theme = useMantineTheme();
  const { shell, scrim } = theme.other;
  const location = useLocation();
  const navigate = useNavigate();
  const { query, setQuery, results, jumpToJob } = useGlobalSearch();
  const [focused, setFocused] = useState(false);
  const onRoutes = location.pathname === '/routes' || location.pathname.startsWith('/routes/');
  const onRouteViewer = location.pathname === '/route-viewer' || location.pathname.startsWith('/route-viewer/');
  const crumbs = crumbsFor(location.pathname);
  // Same gate FeatureRoute applies to the page body: a caller who gets "This
  // page isn't available" (e.g. a customer on /routes) gets no search box
  // either. Hidden while the switches load, as the page body waits too.
  const pageAccess = usePageAccess(routeGates(location.pathname, navItems));

  // Route Viewer search state (kept local - GlobalSearchContext is scoped
  // to Route Builder's in-memory job list, not the Route Viewer backend
  // job-number lookup).
  const [rvQuery, setRvQuery] = useState('');
  const [rvHits, setRvHits] = useState<any[]>([]);
  const [rvSearching, setRvSearching] = useState(false);
  const rvDebounceRef = useRef<number | null>(null);
  const rvTokenRef = useRef(0);

  useEffect(() => {
    if (!onRouteViewer) return;
    if (rvDebounceRef.current) window.clearTimeout(rvDebounceRef.current);
    const q = rvQuery.trim();
    if (!q) { setRvHits([]); return; }
    rvDebounceRef.current = window.setTimeout(async () => {
      const token = ++rvTokenRef.current;
      setRvSearching(true);
      try {
        const hit = await routeViewerService.searchByJobNumber(q);
        if (rvTokenRef.current === token) setRvHits(hit ? [hit] : []);
      } catch {
        if (rvTokenRef.current === token) setRvHits([]);
      } finally {
        if (rvTokenRef.current === token) setRvSearching(false);
      }
    }, 250);
    return () => { if (rvDebounceRef.current) window.clearTimeout(rvDebounceRef.current); };
  }, [rvQuery, onRouteViewer]);

  const jumpToRvJob = (job: any) => {
    const jobNumber = job.jobNumber ?? '';
    const params = new URLSearchParams(location.search);
    params.set('jobNumber', jobNumber);
    if (location.pathname !== '/route-viewer') navigate(`/route-viewer?${params.toString()}`);
    else navigate(`/route-viewer?${params.toString()}`, { replace: true });
    setRvQuery('');
    setRvHits([]);
    setFocused(false);
  };

  const showSearch = (onRoutes || onRouteViewer) && pageAccess === 'allowed';
  const searchValue = onRoutes ? query : rvQuery;
  const clearSearch = () => (onRoutes ? setQuery('') : setRvQuery(''));

  return (
    <Box
      component="header"
      h={56}
      px="md"
      display="flex"
      c={scrim.text}
      bg={shell.appBar}
      style={{ alignItems: 'center', gap: 16, flexShrink: 0 }}
    >
      {onToggleSidebar && (
        <>
          <Tooltip label={sidebarOpen ? 'Collapse sidebar' : 'Expand sidebar'} position="bottom" withArrow openDelay={300}>
            <ActionIcon
              variant="subtle"
              size="lg"
              radius="xl"
              className={classes.growOnHover}
              c="inherit"
              onClick={onToggleSidebar}
              aria-label={sidebarOpen ? 'Collapse sidebar' : 'Expand sidebar'}
              aria-expanded={sidebarOpen}
              style={{ flexShrink: 0 }}
            >
              <PanelLeft size={18} strokeWidth={1.5} />
            </ActionIcon>
          </Tooltip>
          <Box display="flex" style={{ alignItems: 'center', flexShrink: 0 }}>
            <BrandLogo />
          </Box>
          {/* Keyline separating the brand mark from the location path */}
          <Box style={{ width: 1, height: 22, backgroundColor: shell.border, flexShrink: 0 }} />
        </>
      )}
      {/* Breadcrumb: the menu group, then the page, so it matches the highlighted menu entry.
          Empty on unknown routes so the search still centres cleanly. */}
      <Box component="nav" aria-label="Breadcrumb" miw={0}>
        <Group component="ol" gap={6} wrap="nowrap" miw={0} m={0} p={0} style={{ listStyle: 'none' }}>
          {crumbs.map((crumb, i, arr) => {
            const isLast = i === arr.length - 1;
            return (
              <Group component="li" key={crumb} gap={6} wrap="nowrap" miw={0}>
                <Text component="span" fz="sm" lh={1.2} fw={isLast ? 600 : 400} c={isLast ? shell.textPrimary : shell.textSecondary} truncate>
                  {crumb}
                </Text>
                {!isLast && (
                  <Box component="span" aria-hidden="true" display="flex" c={shell.textMuted} style={{ flexShrink: 0 }}>
                    <ChevronRight size={14} strokeWidth={1.5} />
                  </Box>
                )}
              </Group>
            );
          })}
        </Group>
      </Box>
      {showSearch ? (
        <Box flex={1} display="flex" style={{ justifyContent: 'center' }}>
          <Box pos="relative" w="100%" maw={448}>
            <TextInput
              size="xs"
              value={searchValue}
              onChange={(e) => (onRoutes ? setQuery(e.target.value) : setRvQuery(e.target.value))}
              onFocus={() => setFocused(true)}
              onBlur={() => setTimeout(() => setFocused(false), 150)}
              placeholder={onRoutes ? 'Search jobs (job #, ref, client, suburb, run name)...' : 'Search jobs (job #)...'}
              title="Search across every job in the current view. Click a result to jump to it."
              rightSection={searchValue ? <CloseButton size="xs" aria-label="Clear search" onClick={clearSearch} /> : null}
            />
            {focused && onRoutes && query.trim() && (
              <ResultsPanel>
                {results.length === 0 ? (
                  <Text px="sm" py={8} fz="xs" c="dimmed" fs="italic">No matches in the current view.</Text>
                ) : (
                  <>
                    <Text px="sm" py={4} fz={10} tt="uppercase" c="dimmed" bg="var(--dd-surface-container, transparent)">
                      {results.length} match{results.length === 1 ? '' : 'es'}{results.length >= 25 ? ' (first 25)' : ''}
                    </Text>
                    {results.map((hit) => (
                      <ResultRow
                        key={hit.bulkJobId}
                        title={jobTitle(hit)}
                        detail={[hit.toSuburb, hit.toPostCode, hit.runName ? `Run: ${hit.runName}` : null]
                          .filter(Boolean)
                          .join(' - ')}
                        onPick={() => {
                          jumpToJob(hit.bulkJobId);
                          setQuery('');
                          setFocused(false);
                        }}
                      />
                    ))}
                  </>
                )}
              </ResultsPanel>
            )}
            {focused && onRouteViewer && rvQuery.trim() && (
              <ResultsPanel>
                {rvSearching && <Text px="sm" py={8} fz="xs" c="dimmed" fs="italic">Searching...</Text>}
                {!rvSearching && rvHits.length === 0 && (
                  <Text px="sm" py={8} fz="xs" c="dimmed" fs="italic">No matches.</Text>
                )}
                {rvHits.map((hit) => (
                  <ResultRow
                    key={hit.bulkJobId}
                    title={jobTitle(hit)}
                    detail={[hit.toSuburb, hit.toAddress].filter(Boolean).join(' - ')}
                    onPick={() => jumpToRvJob(hit)}
                  />
                ))}
              </ResultsPanel>
            )}
          </Box>
        </Box>
      ) : (
        <Box flex={1} />
      )}
      {/* Right: tenant identity + user name. Tenant moved here from the
          left 2026-08-08 so the freed left slot can host the page
          title, which saves a vertical row on every screen. */}
      {/* Mock layout 2026-11-30: tenant chip, the tenant's zone in words,
          then the person as an avatar (full name on hover). */}
      <Group gap={14} wrap="nowrap" fz={13} fw={300} style={{ whiteSpace: 'nowrap' }}>
        <Box component="span" px={10} py={4} bg={scrim.fill} style={{ borderRadius: 999 }}>
          {user.currentTenantId ? `Tenant ${user.currentTenantId}` : 'Not signed in'}
        </Box>
        {user.timeZone && (
          <span title={user.timeZone}>{tenantZoneLabel({ isUsTenant: user.isUsTenant, timeZone: user.timeZone })}</span>
        )}
        {(user.fullName || user.email) && (
          <Avatar
            size={30}
            radius="xl"
            color={shell.inkContent ? 'ink' : 'brand'}
            variant="filled"
            autoContrast
            fz="xs"
            fw={700}
            title={user.fullName ?? user.email ?? undefined}
            aria-label={user.fullName ?? user.email ?? undefined}
            role="img"
          >
            {initialsOf(user.fullName, user.email)}
          </Avatar>
        )}
        <ThemeMenu />
      </Group>
    </Box>
  );
}
