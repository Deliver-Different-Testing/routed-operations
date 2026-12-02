import { describe, expect, it, vi, beforeEach } from 'vitest';
import { screen, fireEvent, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '@/test/server';
import { Header, initialsOf } from './Header';
import { renderWithProviders } from '@/test/renderWithProviders';

describe('Header', () => {
  beforeEach(() => {
    // Echo the same tenant as the bootstrap below, or the tenant-drift guard
    // wipes the query cache and reloads, and the switch-gated search box
    // never settles.
    server.use(http.get('/api/session/current', () =>
      HttpResponse.json({ currentTenantId: 42, email: 'kevin@example.com' })));
    (window as any).__APP_USER__ = {
      currentTenantId: 42,
      fullName: 'Kevin Tester',
      email: 'kevin@example.com',
      timeZone: 'Pacific/Auckland',
      countryCode: 'NZ',
      isUsTenant: false,
      isInternal: false,
      hereMapsApiKey: null,
      googleMapsKey: null,
      isNetworkPartner: false,
      npAgentId: null,
      clientTypeId: null,
      contactId: null,
      clientId: null,
      clientCount: null,
      clientString: null,
      despatchWebBaseUrl: null,
    };
  });

  it('renders the resolved page name for the current path', () => {
    renderWithProviders(<Header />, { initialRoute: '/dashboard' });
    expect(screen.getByText('Dashboard')).toBeInTheDocument();
  });

  it('shows the menu group then the page as a breadcrumb', () => {
    renderWithProviders(<Header />, { initialRoute: '/route-viewer/scans' });
    const crumbs = screen.getByRole('navigation', { name: 'Breadcrumb' });
    expect(crumbs).toHaveTextContent('Route Viewer');
    expect(crumbs).toHaveTextContent('Scan Manager');
  });

  it('renders the menu toggle only when the layout supplies one', () => {
    const { unmount } = renderWithProviders(<Header />, { initialRoute: '/dashboard' });
    expect(screen.queryByRole('button', { name: /sidebar/i })).not.toBeInTheDocument();
    unmount();
    const onToggle = vi.fn();
    renderWithProviders(<Header sidebarOpen onToggleSidebar={onToggle} />, { initialRoute: '/dashboard' });
    fireEvent.click(screen.getByRole('button', { name: 'Collapse sidebar' }));
    expect(onToggle).toHaveBeenCalledTimes(1);
  });

  it('offers light, dark and system from the theme menu at the end of the bar', async () => {
    renderWithProviders(<Header />, { initialRoute: '/dashboard' });
    fireEvent.click(screen.getByRole('button', { name: 'Theme' }));
    expect(await screen.findByRole('menuitem', { name: 'Light' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'Dark' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'System' })).toBeInTheDocument();
  });

  it('renders the tenant + user identity strip', () => {
    renderWithProviders(<Header />, { initialRoute: '/dashboard' });
    expect(screen.getByText(/Tenant 42/)).toBeInTheDocument();
    // The zone in words, not the IANA id; the person as initials named by
    // their full name.
    expect(screen.getByText('New Zealand time')).toBeInTheDocument();
    expect(screen.queryByText('Pacific/Auckland')).not.toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'Kevin Tester' })).toHaveTextContent('KT');
  });

  it('makes avatar initials from the first and last name, else the email', () => {
    expect(initialsOf('Kerran Tetley', null)).toBe('KT');
    expect(initialsOf('Mary Ann Smith', null)).toBe('MS');
    expect(initialsOf('Rosa', null)).toBe('RO');
    expect(initialsOf(null, 'kevin@example.com')).toBe('K');
    expect(initialsOf('  ', null)).toBe('');
  });

  it('does NOT render the search box on non-cockpit routes', () => {
    renderWithProviders(<Header />, { initialRoute: '/dashboard' });
    expect(screen.queryByPlaceholderText(/Search jobs/i)).not.toBeInTheDocument();
  });

  it('renders the Route Builder search placeholder on /routes', async () => {
    renderWithProviders(<Header />, { initialRoute: '/routes' });
    expect(await screen.findByPlaceholderText(/Search jobs \(job #, ref, client, suburb, run name\)/)).toBeInTheDocument();
  });

  it('renders the Route Viewer search placeholder on /route-viewer', async () => {
    renderWithProviders(<Header />, { initialRoute: '/route-viewer' });
    expect(await screen.findByPlaceholderText('Search jobs (job #)...')).toBeInTheDocument();
  });

  // ro-bulk-import-customer-scope: a customer with only Bulk Import gets
  // "This page isn't available" on /routes and /route-viewer, so the header
  // must not offer a job search there either.
  it.each(['/routes', '/route-viewer'])('hides the job search on %s when its switch is off', async (route) => {
    server.use(http.get('/api/me/visible-features', () => HttpResponse.json(['ro-bulk-import'])));
    renderWithProviders(<Header />, { initialRoute: route });
    expect(await screen.findByText(route === '/routes' ? 'Route Builder' : 'Route Viewer')).toBeInTheDocument();
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByPlaceholderText(/Search jobs/i)).not.toBeInTheDocument();
  });

  it('resolves the deep child page name for /route-viewer/scans', () => {
    renderWithProviders(<Header />, { initialRoute: '/route-viewer/scans' });
    expect(screen.getByText('Scan Manager')).toBeInTheDocument();
  });

  it('shows an X clear button once the RV search box has text', async () => {
    renderWithProviders(<Header />, { initialRoute: '/route-viewer' });
    const input = await screen.findByPlaceholderText('Search jobs (job #)...');
    fireEvent.change(input, { target: { value: 'ABC' } });
    expect(await screen.findByRole('button', { name: 'Clear search' })).toBeInTheDocument();
  });

  it('triggers the routeViewerService searchByJobNumber on typed input (debounced)', async () => {
    let called = false;
    server.use(
      http.get('/api/runviewer/jobs/search', () => {
        called = true;
        return HttpResponse.json({ data: [] });
      }),
    );
    renderWithProviders(<Header />, { initialRoute: '/route-viewer' });
    const input = await screen.findByPlaceholderText('Search jobs (job #)...');
    fireEvent.change(input, { target: { value: 'JOB123' } });
    fireEvent.focus(input);
    await waitFor(() => expect(called).toBe(true), { timeout: 2000 });
  });

  it('falls back to "Not signed in" when currentTenantId is null', () => {
    (window as any).__APP_USER__ = {
      currentTenantId: null,
      fullName: null,
      email: null,
      timeZone: null,
      countryCode: null,
      isUsTenant: false,
      isInternal: false,
      hereMapsApiKey: null,
      googleMapsKey: null,
      isNetworkPartner: false,
      npAgentId: null,
      clientTypeId: null,
      contactId: null,
      clientId: null,
      clientCount: null,
      clientString: null,
      despatchWebBaseUrl: null,
    };
    renderWithProviders(<Header />, { initialRoute: '/dashboard' });
    expect(screen.getByText('Not signed in')).toBeInTheDocument();
  });
});
