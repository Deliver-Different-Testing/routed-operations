# Plan: migrate every page to Mantine + tenant Branding

Branch `feat/dfrnt-brand-theming` landed the foundation (Mantine, DFRNT theme, `BrandedApp`,
`GET api/tenant/appearance`). No screen uses Mantine yet. This plan moves each page over,
one MR per slice into `develop`, with Tailwind and Mantine coexisting until the last slice.

Size today (non-test): 31 page files / 23.4k lines, 12 component folders / ~33k lines,
141 vitest `.test.tsx` files, Playwright specs in `tests/e2e/`.

## Rules for every slice

- Branch from `origin/develop`, MR targets `develop`, one slice per MR (keeps review and rollback small).
- Colours come from tokens only: `var(--mantine-color-*)`, `color="brand"`, `theme.other.shell|sideMenu|scrim`,
  `--dd-surface*`. No literal hex, no `brand-cyan` / `dfrnt-*` Tailwind colour classes in migrated files.
- Never re-read the Branding row in a component; use what the theme exposes.
- Controls `radius: sm`, cards/sheets `card` (16px), no pills except `Switch`, no gradients except hero.
- Modals become `DialogShell` (skill `assets/dialog/`), not bare `Modal`. Icons: Tabler for logistics,
  Lucide for chrome, 36px / stroke 1.25.
- Behaviour is frozen: this is a re-skin. Any logic change goes in a separate MR.
- Tests (per repo CLAUDE.md): keep existing vitest tests green; add one Playwright smoke per migrated
  page (opens, one primary action, light + dark + a branded tenant) rather than new integration vitest.
- Done gate per slice: `npm run type-check`, `npm run test`, `npm run build`, grep the diff for hex literals
  and Tailwind brand colours, eyeball light/dark and one tenant with a non-cyan primary.

## Phase 0 - Foundations (one MR, before any page) [DONE]

1. **Test harness.** The 141 component tests render without a `MantineProvider`. Add a `renderWithTheme`
   helper (ColorModeProvider + `MantineProvider theme={dfrntTheme}`) and the jsdom polyfills Mantine needs
   (`matchMedia`, `ResizeObserver`, `scrollIntoView`) in the vitest setup. Migrated tests switch to it.
2. **Tailwind bridge.** Set `--c-primary*` RGB channels on `<html>` from the tenant primary (as the
   configurator's `ThemedApp` does) and point `tailwind.config.js` `brand.cyan`, `dfrnt.cyan*` at them, so
   screens not yet migrated still follow the tenant primary. Fix `@tailwindcss/forms` clashing with Mantine inputs.
3. **Shared pieces.** Copy `assets/dialog/` to `components/dialog/`, `assets/sidebar/` to
   `components/layout/sidebar/`. Add the light/dark/system toggle (`useColorMode().setPreference`).
4. **Icon wrapper** (36px / 1.25) and notifications/modals providers if used (`@mantine/notifications`).
5. **Decide toast/confirm.** `ToastContext` and `ConfirmContext` are custom. Keep their API, re-implement on
   Mantine `notifications` / `modals` so call sites do not change.

## Phase 1 - Shell (affects every page) [DONE]

`components/Layout/` (AppLayout, Header, Sidebar, HomeRedirect, FeatureRoute; 602 lines).
Sidebar moves to the skill's `Sidebar` driven by the existing feature-switch/nav model; header takes
`theme.other.shell` / `scrim`. Do this first: once the shell is branded, the unmigrated pages already
sit in a correct frame. Keep `Sidebar.test` / `Header.test` green or port to the new structure.

## Phase 2 - Shared components [DONE]

`components/common/` (15 files, 1.4k), `components/tenant/` (5, 0.2k), `components/import/` (1).
Migrate before pages so pages reuse them: pickers, typeaheads, confirm dialogs, tables, status chips.
Each shared component gets a small vitest render test (pure-ish, fast).

## Phase 3 - Small pages (build confidence, low risk) [DONE]

| Page | Lines | Notes |
|---|---|---|
| Dashboard | 242 | hero card is the one place `heroBackground()` is allowed |
| Schedules (wrapper) | 83 | tab container only |
| RecurringRoutes (wrapper) | 105 | tab container |
| ClientOverrides | 291 | |
| Quoting | 438 | |
| AutoAssignLog | 589 | table heavy |
| RoutesPage | 5 | thin; real work is Phase 6 |

## Phase 4 - Import and archive [DONE]

| Page / folder | Lines | Notes |
|---|---|---|
| HistoricArchive + `components/historic-archive` | 664 + 419 | |
| BulkImport | 687 | |
| `components/bulk-import/` | 7.1k, 18 files | ~14 modals to `DialogShell`; `NewImportWizard` (wizard) to Mantine `Stepper`. Biggest test surface (many `NewImportWizard.*.test.tsx`), migrate modal by modal |
| DriverScheduling | 1,047 | calendars: Mantine dates or keep `react-day-picker` restyled |

## Phase 5 - Route Viewer [DONE]

`pages/route-viewer/` RunViewer 1,393, Linehaul 1,247, ScanManager 1,216, CustomerServices 856,
Mobile 724, PrintManager 574 (+52 placeholder), and `components/route-viewer/` (27 files, 6.0k).
Do shared `components/route-viewer` first, then pages smallest to largest, RunViewer last. Map overlays
(Google/HERE markers, `.rv-car-label`) stay on literal map colours; only the chrome around the map themes.

## Phase 6 - Route Builder cockpit [DONE]

`components/cockpit/` (24 files, 6.6k): RunBuilder, RunList, toolbars, context menus, ~12 modals. Highest
traffic page, so ship behind careful visual review. Resizable panels handle colour moves to
`--mantine-primary-color-filled`. Context menus use Mantine `Menu` (hairline border). Virtualised lists
(`@tanstack/react-virtual`) keep their own row markup, only restyled.

## Phase 7 - Schedules and scheduled routes [DONE]

SchedulesNew 1,532 + `components/schedules-new/` (10 files, 7.7k), `pages/schedules/*` tabs
(ZoneGroupsTab 954, PricingTab 647, LinehaulTab 441, SchedulesTab 438, ZonesTab 429, DepotsTab 265) +
`components/schedules/` (1.8k), `pages/recurring-routes/*` (LinehaulTab 656, RouteRosterTab 336,
MappedStopsDrilldown 333, LinehaulRosterTab 179), ScheduledRoutes 2,351. Tab by tab; one MR per tab or
per pair of tabs.

## Phase 8 - Polygon Builder (last, riskiest) [DONE]

PolygonBuilder 4,623 lines + `components/polygon/` (6, 0.9k) + `components/territory/` (4, 1.3k).
Map-drawing logic untouched. First split the page into panels/toolbars/dialogs in a refactor-only MR (no
styling change), then migrate each piece. Do not combine the split and the re-skin.

## Phase 9 - Cleanup [DONE]

Remove Tailwind brand colour entries and `@tailwindcss/forms` if nothing uses them, drop the bridge,
delete dead CSS in `index.css`, add a CI grep gate (no hex in `wwwroot/app/react` outside map code and the
theme files), and update `CLAUDE.md` frontend stack (Mantine, not Tailwind).

Phase 9 notes: hex gate added (`npm run check:hex`, `scripts/check-no-hex.mjs`, wired into `test:frontend:lint`).
Tailwind `brand`/`dfrnt` colours, `cyan-glow`, `TailwindBridge` and `@tailwindcss/forms` are removed. Raw inputs are
Mantine controls; kept raw (styled with tokens, no forms plugin dependency): courier listbox `<select size>`,
`<select multiple>` in Mobile filters, sr-only radios and the hidden CSV file input. `FileUploadZone` uses
`@mantine/dropzone`; `ToastContext` uses `@mantine/notifications`. Native date/time inputs remain (Mantine dates
is a product decision). `index.css` has no dead CSS.

## Order and sizing

Phases 0-2 are prerequisites (about 3 MRs). Phases 3-8 are independent after that and can run in parallel
by different people; suggested order is 3, 4, 6, 5, 7, 8 (value and traffic first, riskiest last).
Rough slice count: ~35-45 MRs. Biggest risks: test churn in `bulk-import` and `schedules-new`, Tailwind
preflight vs Mantine resets on unmigrated screens, and map-adjacent layout (panel heights).

## Open questions for you

1. Replace the custom `ToastContext` / `ConfirmContext` with Mantine notifications/modals (Phase 0.5), or keep them?
2. Dates: adopt `@mantine/dates` or keep `react-day-picker` and restyle it?
3. Is a dark-mode toggle wanted in this app now, or ship branding only and add dark later?
