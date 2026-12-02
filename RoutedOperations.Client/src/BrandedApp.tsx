import type { ReactNode } from 'react';
import { useAuth } from './context/AuthContext';
import { request } from './services/api';
import ThemedApp from './ThemedApp';

/**
 * Themes the SPA from the tenant's Branding (tblSetting.AppearanceDefaultsJson,
 * served read-only by GET /api/tenant/appearance), falling back to the built-in
 * DFRNT cyan / Ink theme when nothing is saved.
 */
export function BrandedApp({ children }: { children: ReactNode }) {
  const { currentTenantId } = useAuth();
  return (
    <ThemedApp
      tenantId={currentTenantId}
      fetchAppearance={() => request<unknown>('/tenant/appearance').then((r) => r ?? null)}
    >
      {children}
    </ThemedApp>
  );
}
