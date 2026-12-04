import { Navigate } from 'react-router';
import { LoadingState } from '../common/LoadingState';
import { useAuth } from '../../context/AuthContext';
import { useVisibleFeatures } from '../../hooks/queries/useVisibleFeatures';
import { firstAllowedPath, makeFeatureAllowed } from '../../lib/accessSwitches';
import { isPartnerDeniedPath } from '../../lib/partnerAccess';
import { navItems } from './navItems';
import { Box, Stack, Text } from '@mantine/core';
import styles from './HomeRedirect.module.css';

/**
 * Landing for "/" and any unknown URL (ro-bulk-import-customer-scope M3).
 *
 * Used to be a fixed Navigate to /dashboard, so a caller without the Dashboard
 * switch (a customer who only has Bulk Import) landed on "This page isn't
 * available" with an empty-looking menu. Now it goes to the first page the
 * caller can open, in sidebar order, using the same switch and partner rules
 * as the Sidebar. DF Admin bypasses the switches and keeps /dashboard.
 *
 * Waits while the switches load rather than guessing, and a failed fetch
 * fails closed to the empty state, the same posture as FeatureRoute.
 */
export function HomeRedirect() {
  const auth = useAuth();
  const { visibleFeatures, status } = useVisibleFeatures();

  if (auth.bypassesFeatureSwitches && !auth.isNetworkPartner) {
    return <Navigate to="/dashboard" replace />;
  }
  if (status === 'loading') {
    return <LoadingState>Loading...</LoadingState>;
  }

  const allowed = auth.bypassesFeatureSwitches ? () => true : makeFeatureAllowed(status, visibleFeatures);
  const denied = auth.isNetworkPartner ? isPartnerDeniedPath : undefined;
  const target = status === 'error' && !auth.bypassesFeatureSwitches
    ? null
    : firstAllowedPath(navItems, allowed, denied);

  return target ? <Navigate to={target} replace /> : <NothingSwitchedOn />;
}

/** Shown when the caller can open no Routed Operations page at all. */
export function NothingSwitchedOn() {
  return (
    <Stack gap={8} align="flex-start" p={24}>
      <h1 className={styles.s2}>Nothing is switched on for your account yet</h1>
      <Text component="p" fz="sm" className={styles.s1}>
        None of the Routed Operations pages are turned on for your organisation. Ask your administrator
        to switch on the pages you need in Access Control.
      </Text>
    </Stack>
  );
}
