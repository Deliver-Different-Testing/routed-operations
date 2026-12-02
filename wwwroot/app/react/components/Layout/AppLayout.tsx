import { Outlet, useLocation } from 'react-router-dom';
import { Box } from '@mantine/core';
import FeatureRoute from './FeatureRoute';
import { navItems } from './navItems';
import { routeGates } from '../../lib/accessSwitches';
import { Sidebar } from './Sidebar';
import { Header } from './Header';

export function AppLayout() {
  const location = useLocation();
  // Mounted ONCE around the Outlet with the switches on the current route's
  // menu chain, read from the same tree the Sidebar renders.
  const requiredKeys = routeGates(location.pathname, navItems);
  return (
    <Box h="100vh" display="flex" bg="var(--mantine-color-body)">
      <Sidebar />
      <Box flex={1} miw={0} display="flex" style={{ flexDirection: 'column' }}>
        <Header />
        <Box component="main" flex={1} mih={0} style={{ overflow: 'hidden' }}>
          <FeatureRoute requiredKeys={requiredKeys}>
            <Outlet />
          </FeatureRoute>
        </Box>
      </Box>
    </Box>
  );
}
