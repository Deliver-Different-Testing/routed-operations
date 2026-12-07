import type { AppUser } from './types';

/**
 * Loads the signed-in user's bootstrap (tenant, time zone, map keys, access flags) from the host
 * before the app mounts, and stores it on window.__APP_USER__ where AuthContext reads it. The host
 * used to render it into the page; now index.html is a plain static shell, as in DespatchWeb.
 *
 * Skipped when window.__APP_USER__ is already set (Playwright and unit tests stamp it themselves).
 * A 401 sends the person to the hub login the host names; the returned promise then never settles,
 * so nothing mounts while the browser navigates away.
 */
export async function loadBootstrap(): Promise<void> {
  if (window.__APP_USER__) {
    loadGoogleMaps(window.__APP_USER__.googleMapsKey);
    return;
  }

  const res = await fetch('/api/session/bootstrap', { credentials: 'same-origin', headers: { Accept: 'application/json' } });

  if (res.status === 401) {
    const body = (await res.json().catch(() => null)) as { loginUrl?: string } | null;
    window.location.assign(body?.loginUrl || '/');
    return new Promise<void>(() => {});
  }
  if (!res.ok) throw new Error(`Could not load your session (HTTP ${res.status}).`);

  window.__APP_USER__ = (await res.json()) as AppUser;
  loadGoogleMaps(window.__APP_USER__.googleMapsKey);
}

/** Google Maps SDK for the cockpit map. Only `places` is loaded (FixAddressesModal Autocomplete); map
 *  components re-check window.google.maps before rendering, so the app mounts without waiting. */
function loadGoogleMaps(key: string | null | undefined): void {
  if (!key || document.getElementById('google-maps-sdk')) return;
  const script = document.createElement('script');
  script.id = 'google-maps-sdk';
  script.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(key)}&libraries=places`;
  script.async = true;
  script.defer = true;
  document.head.appendChild(script);
}
