import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import { VitePWA } from 'vite-plugin-pwa';

// Dev-only: the .NET host that serves the API and sets the shared auth cookie (see Properties/launchSettings.json).
const hostTarget = process.env.RO_HOST_URL ?? 'http://routedoperations.local.deliverdifferent.com:65243';

// Playwright runs the dev server with --mode e2e and no .NET host: this stamps the user the SPA would
// otherwise fetch from /api/session/bootstrap. Fixtures that need another user override window.__APP_USER__.
const e2eUser = {
  currentTenantId: null,
  fullName: 'Dev User',
  email: 'dev@example.com',
  timeZone: 'Pacific/Auckland',
  countryCode: 'NZ',
  isUsTenant: false,
  hereMapsApiKey: null,
  googleMapsKey: null,
  // No server, so skip the Access Control switches the way DF Admin does.
  bypassesFeatureSwitches: true,
};

export default defineConfig(({ command, mode }) => ({
  // The host serves the built SPA from /dist; the dev server runs at the root so client routes match.
  base: command === 'build' ? '/dist/' : '/',
  plugins: [
    react(),
    ...(mode === 'e2e'
      ? [{
          name: 'ro-e2e-user',
          transformIndexHtml: () => [
            { tag: 'script', injectTo: 'head-prepend' as const, children: `window.__APP_USER__ = ${JSON.stringify(e2eUser)};` },
          ],
        }]
      : []),
    // Update signal and app-shell cache. 'prompt' leaves a new worker waiting so the user picks when to reload.
    // The SW lives under /dist but the host sends Service-Worker-Allowed: /, so it controls the whole origin;
    // the denylist keeps API, health and built assets on the network.
    VitePWA({
      registerType: 'prompt',
      manifest: false,
      scope: '/',
      workbox: {
        navigateFallback: 'index.html',
        navigateFallbackDenylist: [/^\/api\//i, /^\/dist\//i, /^\/health/i, /^\/forbidden/i],
        cleanupOutdatedCaches: true,
        maximumFileSizeToCacheInBytes: 6 * 1024 * 1024,
      },
    }),
  ],
  resolve: {
    alias: { '@': path.resolve(__dirname, 'src') },
    // Phase 6 perf: enforce single React copy across all code-split chunks.
    // Without dedupe, Vite can accidentally bundle a second React into a
    // lazy-loaded route chunk (e.g. app-RoutesPage.js), which trips the
    // "Invalid hook call" runtime error at first navigation.
    dedupe: ['react', 'react-dom', '@tanstack/react-query'],
  },
  server: {
    port: 5173,
    host: '0.0.0.0',
    allowedHosts: ['routedoperations.local.deliverdifferent.com'],
    proxy: {
      // Same-origin cookie auth: browse the dev server on the .local.deliverdifferent.com host name.
      '/api': { target: hostTarget, changeOrigin: false },
      '/Forbidden': { target: hostTarget, changeOrigin: false },
      '/health': { target: hostTarget, changeOrigin: false },
    },
  },
  build: {
    outDir: '../wwwroot/dist',
    emptyOutDir: true,
    // Phase 6 perf: prod source maps disabled - they added ~2.1 MB to the
    // shipped dist folder and every deploy uploaded them to S3/CloudFront
    // for no in-browser benefit. Dev mode still gets sourcemaps via the
    // Vite dev server; only the `vite build` output drops them.
    sourcemap: process.env.NODE_ENV === 'production' ? false : true,
    // Vite's default content-hashed output, as DespatchWeb does: every build names its files by content, so a
    // tab opened before a rebuild keeps loading its own chunks. index.html is the entry the host serves.
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes('node_modules')) return undefined;
          if (/[\\/]node_modules[\\/](react|react-dom|react-router|scheduler)[\\/]/.test(id)) return 'vendor-react';
          if (/[\\/]node_modules[\\/](@mantine|@floating-ui|react-remove-scroll|react-remove-scroll-bar|react-style-singleton|use-callback-ref|use-sidecar|react-textarea-autosize|react-number-format|clsx|tslib)[\\/]/.test(id)) return 'vendor-mantine';
          if (/[\\/]node_modules[\\/](@tanstack|axios)[\\/]/.test(id)) return 'vendor-query';
          return undefined;
        },
      },
    },
  },
}));
