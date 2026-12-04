import { Suspense } from 'react';
import { Outlet, useLocation } from 'react-router';
import { Box, Drawer } from '@mantine/core';
import { useDisclosure, useMediaQuery } from '@mantine/hooks';
import FeatureRoute from './FeatureRoute';
import { navItems } from './navItems';
import { routeGates } from '../../lib/accessSwitches';
import { Sidebar } from './Sidebar';
import { Header } from './Header';
import { SmallScreenNotice } from './SmallScreenNotice';
import { ErrorBoundary } from '../common/ErrorBoundary';
import { LoadingState } from '../common/LoadingState';
import { NAV_WIDTH } from './sidebar/Sidebar';
import { useSidebarCollapsed } from './sidebar/useSidebarCollapsed';

/**
 * The shell, as in DFRNT CRM: one full-width app bar across the top (menu toggle,
 * logo, breadcrumb, search, identity), then the side menu and the page beneath it.
 * One toggle drives two behaviours: the off-canvas drawer on mobile, the icon rail on desktop.
 */
export function AppLayout() {
  const location = useLocation();
  // Mounted ONCE around the Outlet with the switches on the current route's
  // menu chain, read from the same tree the Sidebar renders.
  const requiredKeys = routeGates(location.pathname, navItems);
  const { collapsed, toggle, setCollapsed } = useSidebarCollapsed();
  const isMobile = useMediaQuery('(max-width: 768px)');
  const [drawerOpened, drawer] = useDisclosure(false);
  const sidebarOpen = isMobile ? drawerOpened : !collapsed;

  return (
    <Box h="100vh" display="flex" bg="var(--mantine-color-body)" style={{ flexDirection: 'column', overflow: 'clip' }}>
      <Header sidebarOpen={sidebarOpen} onToggleSidebar={isMobile ? drawer.toggle : toggle} />
      <SmallScreenNotice />
      <Box display="flex" flex={1} mih={0}>
        {isMobile ? (
          <Drawer
            opened={drawerOpened}
            onClose={drawer.close}
            size={NAV_WIDTH}
            withCloseButton={false}
            padding={0}
            aria-label="Navigation menu"
            styles={{ body: { height: '100%' } }}
          >
            <Sidebar collapsed={false} onNavigate={drawer.close} />
          </Drawer>
        ) : (
          <Sidebar collapsed={collapsed} onExpand={() => setCollapsed(false)} />
        )}
        <Box component="main" flex={1} miw={0} mih={0} style={{ overflow: 'hidden' }}>
          <FeatureRoute requiredKeys={requiredKeys}>
            <ErrorBoundary resetKey={location.pathname}>
              <Suspense fallback={<LoadingState centered>Loading page...</LoadingState>}>
                <Outlet />
              </Suspense>
            </ErrorBoundary>
          </FeatureRoute>
        </Box>
      </Box>
    </Box>
  );
}
