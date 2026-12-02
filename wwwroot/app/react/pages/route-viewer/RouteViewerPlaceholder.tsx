// Shared placeholder shell for Route Viewer module pages. Each module
// (Run Viewer / Scan Manager / Print Manager / Customer Services /
// Linehaul / Mobile) renders this until its P3+ build phase lands.
// Keeps the sidebar navigable + the routes reachable without 404-ing
// on click during the interim.
import { Card } from '../../components/common/Card';
import { useAuth } from '../../context/AuthContext';
import { Box, SimpleGrid, Text } from '@mantine/core';
import classes from './RouteViewerPlaceholder.module.css';

interface Props {
  title: string;
  buildPhase: string;
  summary: string;
  endpointsReady: string[];
}

export function RouteViewerPlaceholder({ title, buildPhase, summary, endpointsReady }: Props) {
  const user = useAuth();
  return (
    <Box h="100%" p={24} className={classes.c1}>
      <Box fz="sm" mb={24} className={classes.c2}>
        Route Viewer module - frontend build pending ({buildPhase})
      </Box>

      <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="md" maw="64rem">
        <Card title="What lands here">
          <Text component="p" fz="sm" className={classes.c3}>{summary}</Text>
        </Card>

        <Card title="Backend endpoints already live">
          <ul className={classes.c4}>
            {endpointsReady.map((ep) => (
              <li key={ep} className={classes.c5}>{ep}</li>
            ))}
          </ul>
          <Text component="p" fz="xs" mt="sm" className={classes.c2}>
            Hit any of these authenticated - they return real tenant data.
          </Text>
        </Card>

        <Card title="Session context">
          <Box fz="sm" className={classes.c6}>
            <div>Tenant: {user.currentTenantId ?? 'Unknown'} ({user.countryCode ?? '?'})</div>
            <div>Contact: {user.contactId ?? 'null'}</div>
            <div>Client: {user.clientId ?? 'null'}</div>
            <div>Client type: {user.clientTypeId ?? 'null'}</div>
            <div>NP scope: {user.isNetworkPartner ? `agent ${user.npAgentId ?? 'unresolved'}` : 'admin (tenant staff)'}</div>
          </Box>
        </Card>
      </SimpleGrid>
    </Box>
  );
}
