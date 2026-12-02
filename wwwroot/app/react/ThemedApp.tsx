import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Center, Loader, MantineProvider } from '@mantine/core';
import { useColorMode } from './hooks/useColorMode';
import { usePrefersMoreContrast } from './hooks/usePrefersMoreContrast';
import { parseAppearanceSettings, toThemeAppearance, type AppearanceSettings } from './styles/appearance';
import { TailwindBridge } from './styles/TailwindBridge';
import { createDfrntTheme, dfrntCssVariablesResolver, getSidebarColors } from './styles/mantineTheme';

type TenantId = number | string;

/**
 * Pinned to light while screens are still Tailwind: they carry no dark styles, so a dark
 * (or "system" resolving to dark) preference would put light text on white cards. Flip to true
 * and add the toggle (useColorMode().setPreference) once the shell and pages have migrated
 * (docs/plans/mantine-brand-migration.md, open question 3).
 */
const DARK_MODE_READY = false;

/**
 * Themes the app from the tenant's Branding (tblSetting.AppearanceDefaultsJson) on top of the built-in
 * DFRNT cyan / Ink theme. Pass the signed-in tenant and a fetcher for the app's own read-only appearance
 * endpoint. The first time a tenant is known, nothing renders until its lookup resolves, so a branded
 * tenant never flashes cyan; switching tenant afterwards keeps the current theme (and the app mounted)
 * until the new one arrives. Signed out (anonymous routes) renders straight away in the built-in theme.
 * A failed or empty lookup (204 / null) also means built-in. While `pending` (the app hasn't worked out
 * who is signed in yet) the same loader shows.
 */
export default function ThemedApp({
  tenantId,
  fetchAppearance,
  pending = false,
  children,
}: {
  /** Null/undefined when signed out or the tenant is not known yet. */
  tenantId: TenantId | null | undefined;
  /** GET the tenant's appearance blob; resolve null when none is set. */
  fetchAppearance: () => Promise<unknown>;
  /** True while the session is still loading, so the tenant isn't known yet. */
  pending?: boolean;
  children: ReactNode;
}) {
  const { mode } = useColorMode();
  const signedIn = tenantId !== null && tenantId !== undefined;
  // The Branding last loaded, and for which tenant. Null until the first lookup resolves (or when signed out).
  const [loaded, setLoaded] = useState<{ tenantId: TenantId; settings: AppearanceSettings | null } | null>(null);
  const systemPrefersMore = usePrefersMoreContrast();

  useEffect(() => {
    if (!signedIn) {
      setLoaded(null);
      return;
    }
    let live = true;
    const done = (settings: AppearanceSettings | null) => live && setLoaded({ tenantId, settings });
    fetchAppearance()
      .then((raw) => done(parseAppearanceSettings(raw)))
      .catch(() => done(null));
    return () => {
      live = false;
    };
    // Refetch per tenant only; a new fetcher identity on re-render must not refetch.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signedIn, tenantId]);

  // Derived, not set in the effect, so the very first render with a tenant already shows the loader.
  const waiting = pending || (signedIn && loaded === null);
  const settings = signedIn ? loaded?.settings ?? null : null;
  const appearance = useMemo(() => toThemeAppearance(settings, systemPrefersMore), [settings, systemPrefersMore]);
  const theme = useMemo(() => createDfrntTheme(appearance), [appearance]);

  // Hook for the rules in highContrast.css that CSS variables can't express, and the browser's own bar colour.
  useEffect(() => {
    document.documentElement.dataset.ddContrast = appearance.highContrast ? 'high' : 'standard';
  }, [appearance.highContrast]);
  useEffect(() => {
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', getSidebarColors(appearance.primary).appBar);
  }, [appearance.primary]);

  return (
    <MantineProvider
      theme={theme}
      forceColorScheme={DARK_MODE_READY ? mode : 'light'}
      cssVariablesResolver={dfrntCssVariablesResolver}
    >
      <TailwindBridge />
      {waiting ? (
        <Center mih="100vh" w="100%">
          <Loader color="gray" aria-label="Loading" />
        </Center>
      ) : (
        children
      )}
    </MantineProvider>
  );
}
