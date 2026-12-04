import { lazy } from 'react';
import { Navigate, Route, Routes, useLocation } from 'react-router';
import { AppLayout } from './components/Layout/AppLayout';
import { HomeRedirect } from './components/Layout/HomeRedirect';
import { useAuth } from './context/AuthContext';
import { isPartnerDeniedPath } from './lib/partnerAccess';
import Dashboard from './pages/Dashboard';
import RoutesPage from './pages/RoutesPage';
const Quoting = lazy(() => import('./pages/Quoting'));
const ScheduledRoutes = lazy(() => import('./pages/ScheduledRoutes'));
const RecurringRoutes = lazy(() => import('./pages/RecurringRoutes'));
const Schedules = lazy(() => import('./pages/Schedules'));
// Steve's 2026-09-08 brief: id-keyed multi-client Schedules view. Sits
// alongside the legacy tuple-keyed Schedules page above until ops sign
// off. Both routes read the same tblBulkRunSchedule day rows.
const SchedulesNew = lazy(() => import('./pages/SchedulesNew'));
// Client-first override view (Steve F1 UI polish, 2026-09-24). Ops pick
// a client and see every schedule they own a delta on. Same backend
// endpoint the Schedules NEW detail modal uses for its Overrides tab.
const ClientOverrides = lazy(() => import('./pages/ClientOverrides'));
// Driver Scheduling module (2026-09-07 port from CourierManager). Sits
// adjacent to Schedules - different domain (courier availability rosters
// vs booking templates), different DB neighbourhood, different sidebar
// entry.
const DriverScheduling = lazy(() => import('./pages/DriverScheduling'));
const PolygonBuilder = lazy(() => import('./pages/PolygonBuilder'));
const AutoAssignLog = lazy(() => import('./pages/AutoAssignLog'));
const BulkImport = lazy(() => import('./pages/BulkImport'));
const HistoricArchive = lazy(() => import('./pages/HistoricArchive'));
const RunViewer = lazy(() => import('./pages/route-viewer/RunViewer'));
const ScanManager = lazy(() => import('./pages/route-viewer/ScanManager'));
const PrintManager = lazy(() => import('./pages/route-viewer/PrintManager'));
const CustomerServices = lazy(() => import('./pages/route-viewer/CustomerServices'));
const MessageCentre = lazy(() => import('./pages/route-viewer/MessageCentre'));
const Linehaul = lazy(() => import('./pages/route-viewer/Linehaul'));
const Mobile = lazy(() => import('./pages/route-viewer/Mobile'));

// Route-level code splitting: every page except the cockpit (the landing page,
// kept eager) loads on first visit. Chunks are wrapped in one Suspense + error
// boundary inside AppLayout.

/**
 * Redirects a network partner off the tenant-planning surfaces.
 *
 * Wraps the layout rather than each route, so a page added later is covered
 * the moment its path goes in PARTNER_DENIED_PATHS, with no second edit here.
 *
 * Defence in depth only. The authoritative gate is server-side: the
 * RouteBuilder.* policies in Program.cs deny the NP claim, so the API 403s
 * whatever the browser does. This stops a partner landing on a page that
 * would render nothing but errors. See NP-PAY-PART4-TODO.md T3.
 */
function PartnerGuard({ children }: { children: React.ReactNode }) {
  const auth = useAuth();
  const location = useLocation();
  if (auth.isNetworkPartner && isPartnerDeniedPath(location.pathname)) {
    // To the first page the partner may open (HomeRedirect), not a fixed
    // /dashboard the partner may not have.
    return <Navigate to="/" replace />;
  }
  return <>{children}</>;
}

export default function App() {
  return (
    <Routes>
      <Route element={<PartnerGuard><AppLayout /></PartnerGuard>}>
        {/* First page the caller may open, or the empty state (M3). */}
        <Route path="/" element={<HomeRedirect />} />
        <Route path="/dashboard" element={<Dashboard />} />
        <Route path="/routes" element={<RoutesPage />} />
        <Route path="/bulk-import" element={<BulkImport />} />
        <Route path="/historic-archive" element={<HistoricArchive />} />
        <Route path="/quoting" element={<Quoting />} />
        {/* Recurring Routes: merged 4-tab Configurator page (2026-08-12).
             The Routes tab body is delegated to ScheduledRoutes.tsx (kept
             imported above until that file is folded into RoutesTab.tsx). */}
        <Route path="/recurring-routes" element={<RecurringRoutes />} />
        {/* Schedules module (nightly booking templates + territory
             maintenance). Separate from Recurring Routes which lives on
             the Configurator Route entity. */}
        <Route path="/schedules" element={<Schedules />} />
        {/* Schedules NEW (2026-09-14 phase 1 target): id-keyed
             multi-client view. Sits alongside /schedules; both read the
             same day rows. Phase 1 shell today; wiring lands as the
             backend service + dbmigrationsv2 header + junction tables
             are added. */}
        <Route path="/schedules-new" element={<SchedulesNew />} />
        {/* Client-first override view (F1 UI polish, 2026-09-24) - one
             client, every schedule they differ from. */}
        <Route path="/client-overrides" element={<ClientOverrides />} />
        {/* Driver Scheduling module (2026-09-07) - operator-facing
             courier availability + time slots + SMS notifications. */}
        <Route path="/driver-scheduling" element={<DriverScheduling />} />
        <Route path="/polygon-builder" element={<PolygonBuilder />} />
        <Route path="/auto-assign-log" element={<AutoAssignLog />} />
        {/* Route Viewer module (2026-08-07). 6 sub-pages under /route-viewer/*.
             Placeholder shells today; feature builds land per P3+ of the build
             plan (Runviewer-migration-buildplan.md). */}
        <Route path="/route-viewer" element={<RunViewer />} />
        <Route path="/route-viewer/scans" element={<ScanManager />} />
        <Route path="/route-viewer/print" element={<PrintManager />} />
        <Route path="/route-viewer/cs" element={<CustomerServices />} />
        <Route path="/route-viewer/messages" element={<MessageCentre />} />
        <Route path="/route-viewer/linehaul" element={<Linehaul />} />
        <Route path="/route-viewer/mobile" element={<Mobile />} />
        <Route path="*" element={<HomeRedirect />} />
      </Route>
    </Routes>
  );
}
