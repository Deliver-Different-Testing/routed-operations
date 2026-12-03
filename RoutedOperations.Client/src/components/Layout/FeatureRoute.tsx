import type { ReactNode } from 'react';
import { LoadingState } from '../common/LoadingState';
import { usePageAccess } from '../../hooks/queries/useVisibleFeatures';
import { Box, Stack, Text } from '@mantine/core';
import styles from './FeatureRoute.module.css';

interface Props {
  /** Every Access Control switch on the page's menu chain (group, then page).
   *  ALL must be visible, the same rule the sidebar applies. Empty = ungated. */
  requiredKeys: readonly string[];
  children: ReactNode;
}

/**
 * Route guard for a page behind Access Control switches (Routed Ops switches
 * spec section 3, ported from the configurator's FeatureRoute). The sidebar
 * already hides a switched-off page; this stops the URL opening it anyway, so
 * the user sees "not available" instead of a page that loads and then fails
 * on its first 403 from [RequireFeature].
 *
 * AppLayout mounts it once around the Outlet with the keys from routeGates()
 * over the same nav tree the sidebar renders.
 *
 * Unlike the menu it WAITS while loading rather than rendering optimistically:
 * mounting the page would fire the very requests the server may refuse. A
 * failed fetch fails closed. DF Admin bypasses, as on the server.
 */
export default function FeatureRoute({ requiredKeys, children }: Props) {
  const access = usePageAccess(requiredKeys);

  if (access === 'allowed') {
    return <>{children}</>;
  }

  if (access === 'loading') {
    return <LoadingState>Loading...</LoadingState>;
  }

  return (
    <Stack gap={8} align="flex-start" p={24}>
      <h1 className={styles.s2}>This page isn't available</h1>
      <Text component="p" fz="sm" className={styles.s1}>
        It's switched off for your organisation in Access Control. Ask your administrator if you need it.
      </Text>
    </Stack>
  );
}
