import React from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import App from './App';
import { AuthProvider } from './context/AuthContext';
import { ToastProvider } from './context/ToastContext';
import { ConfirmProvider } from './context/ConfirmContext';
import { GlobalSearchProvider } from './context/GlobalSearchContext';
import { PwaUpdatePrompt } from './components/common/PwaUpdatePrompt';
import { AssistantMount } from './components/common/AssistantMount';
// Plus Jakarta Sans, the DFRNT brand font, bundled like the Settings app
// (Configurator) so no Google Fonts request is needed. 300 is the light body
// text of the home page and menu.
import '@fontsource/plus-jakarta-sans/300.css';
import '@fontsource/plus-jakarta-sans/400.css';
import '@fontsource/plus-jakarta-sans/500.css';
import '@fontsource/plus-jakarta-sans/600.css';
import '@fontsource/plus-jakarta-sans/700.css';
// Mantine first, then base.css (the preflight resets the app relies on), then
// index.css.
import '@mantine/core/styles.css';
import '@mantine/notifications/styles.css';
import '@mantine/dropzone/styles.css';
import './styles/base.css';
import './styles/highContrast.css';
import './index.css';
import { ColorModeProvider } from './hooks/useColorMode';
import { BrandedApp } from './BrandedApp';
import { loadBootstrap } from './bootstrap';

// Phase 4 perf: TanStack Query for client-side dedup, stale-while-revalidate,
// and window-focus refetch. Cockpit lookups (couriers, speeds, regions,
// vehicle sizes) go through useQuery hooks so filter toggles no longer
// re-fetch on every render. See RoutedOperations.Client/src/hooks/queries/.
const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 5 * 60 * 1000,    // 5 min - trust cached data for this long
      gcTime: 30 * 60 * 1000,       // 30 min - keep in memory this long after unmount
      refetchOnWindowFocus: true,   // refetch when tab regains focus (stale data)
      refetchOnReconnect: true,
      retry: 1,
    },
  },
});

function showStartupError(container: HTMLElement, message: string) {
  container.textContent = `${message} Reload the page to try again.`;
  container.style.padding = '24px';
}

const container = document.getElementById('routed-operations-root');
if (container) {
  loadBootstrap().then(() => mount(container), (e: unknown) => showStartupError(container, e instanceof Error ? e.message : 'The app could not start.'));
}

function mount(container: HTMLElement) {
  const root = createRoot(container);
  root.render(
    <React.StrictMode>
      <QueryClientProvider client={queryClient}>
        <BrowserRouter>
          <AuthProvider>
            <ColorModeProvider>
              <BrandedApp>
                <ToastProvider>
                  <ConfirmProvider>
                    <GlobalSearchProvider>
                      <App />
                      <PwaUpdatePrompt />
                      <AssistantMount />
                    </GlobalSearchProvider>
                  </ConfirmProvider>
                </ToastProvider>
              </BrandedApp>
            </ColorModeProvider>
          </AuthProvider>
        </BrowserRouter>
      </QueryClientProvider>
    </React.StrictMode>
  );
}
