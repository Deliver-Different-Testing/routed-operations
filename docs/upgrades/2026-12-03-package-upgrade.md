# Package upgrade, 2026-12-03

## Baseline
- Branch / starting commit: feat/dfrnt-brand-theming @ 3a6f869 (upgrades committed directly on this branch, per request)
- Runtime: net10.0 (both projects); local Node v26.12.1, CI image node:22-alpine
- Build: ok, 1512 warnings (Release). `tsc --noEmit` ok. `check:hex` ok.
- Frontend tests (vitest): 2498/2606 pass, 108 fail pre-existing. Cause: Node 25+/26 defines an experimental global `localStorage` that vitest 3 + jsdom do not override (lib/layouts, buildConfig, filterPresets, PolygonBuilder.*, RvUtilityActions, AuthContext, bulkImportService tests). CI (Node 22) is unaffected.
- Backend tests (xunit.v3): 2798 total, 0 failed, 24 skipped. TRX via `dotnet run -- -trx <file>`.
- Characterization tests added: none yet (see per-group notes).
- Note: `dotnet list package --outdated` needs `--source https://api.nuget.org/v3-flatcontainer/..` locally because the private GitLab feed returns 401.

## Plan by group
| Group | From | To | Plan |
|---|---|---|---|
| npm patch/minor (playwright, react-query, google-maps, autoprefixer, lucide, virtual, testing-library, postcss, in-range bumps) | - | latest in range | upgrade |
| NuGet patch/minor (EF Core 10.0.x, SqlClient 6.1.7, Redis cache 10.0.x, Newtonsoft 10.0.x, Mvc.Testing, BulkExtensions 10.0.2, AWSSDK, Dapper, ClosedXML, ExcelDataReader, coverlet, Test.Sdk, FluentValidation.AspNetCore 11.3.1) | - | latest net10-compatible | upgrade; should clear NU1902/NU1903 |
| vitest + coverage-v8 + jest-dom | 3.2.7 / 6.9.1 | 5.1.2 / 8.0.0 | upgrade (expected to fix the 108 Node 26 localStorage failures) |
| jsdom | 25.0.1 | 31.0.1 | upgrade, own commit (fallback 29.x) |
| msw | 2.15.0 | 3.0.8 | upgrade, scripted import rewrite (`msw` -> `msw/http`) |
| vite + plugin-react | 6.4 / 4.7 | 8.4.1 / 6.3.1 | upgrade together; diff dist output |
| typescript | 5.9.3 | 7.0.2 | upgrade; drop tsconfig `baseUrl` |
| react-router-dom | 6.30 | 7.18.7 | upgrade (works on React 18) |
| react-day-picker | 9.14 | 10.0.2 | bump (unused in source) |
| FluentValidation (+DI ext) | 11.11.0 | 12.2.0 | upgrade |
| GeoTimeZone | 5.3.0 | 7.0.0 | upgrade (border data changes) |
| xunit.v3 | 3.2.2 | 4.0.3 | upgrade |
| Serilog.AspNetCore | 10.0.0 | 11.0.0 | upgrade (net10 group exists) |
| React + Mantine | 18.3 / 8.3 | 19.3 / 9.8 | DEFERRED: Mantine 9 requires React 19; theme/visual regressions (defaultRadius, light variant, font weight) need a visual review on the brand-theming work |
| Tailwind | 3.4 | 4.3.5 | DEFERRED: 3.6k classNames, border/ring/shadow defaults, Mantine layer ordering; own branch |
| react-resizable-panels | 2.1.9 | 4.27.0 | DEFERRED: component/prop/ref renames + stored layout shape; needs cockpit layout manual test |
| StackExchange.Redis | 2.9.11 | 3.5.0 | HELD: RESP3 default needs a staging smoke test (no staging access) |
| QuestPDF | 2024.12.2 | 2026.9.2 | HELD: licence terms changed (v3.0); company eligibility is a legal decision |
| EF Core 11 family, Mvc.Testing 11, Extensions.Caching 11, BulkExtensions 11 | 10.0.x | 11.0.0 | HELD: net11 only |
| Microsoft.Data.SqlClient | 6.1.4 | 8.0.0 | HELD: untested pairing with EF 10 / BulkExtensions 10 (pins 6.x); take 6.1.7 |
| AspNetCore.HealthChecks.SqlServer | 9.0.0 | - | already latest |

## Major upgrades: research (summaries, sources in agent reports)
- **Vitest 5**: clearMocks default true, vi.mock must be top-level, json/junit reporters write files; localStorage fix vitest-dev/vitest#10293. jest-dom 8 requires vitest >=5 <6.
- **jsdom 31**: Node ^22.22.2 || ^24.15 || >=26; selector engine and CSSOM rewrites may shift edge cases.
- **msw 3**: `http`/`HttpResponse` move to `msw/http`; `onUnhandledRequest` -> `onUnhandledFrame`.
- **Vite 8 / plugin-react 6**: Rolldown replaces Rollup (`rollupOptions` still works, deprecated); CJS interop (polygon-clipping, polygon-splitter); output names `app.js`/`app.css` must stay.
- **TypeScript 7**: native compiler; `baseUrl` is a hard error; no JS API (nothing here uses it).
- **react-router 7**: v7 future-flag behaviours become default (splat relative paths, startTransition).
- **FluentValidation 12**: removed CascadeMode.StopOnFirstFailure/Transform/InjectValidator; none used. FluentValidation.AspNetCore is unsupported upstream (no successor; not swapped).
- **GeoTimeZone 7**: no API change; TZ border data updated.
- **xunit.v3 4**: extensibility/runner breaks; MTP v2 default.
- **Serilog.AspNetCore 11**: no breaking changes; ships a net10.0 group.

## Order of work
1. patch/minor (npm) 2. patch/minor (nuget) 3. vitest+jest-dom 4. jsdom 5. msw 6. vite+plugin-react 7. typescript 8. react-router 9. react-day-picker 10. FluentValidation 11. GeoTimeZone 12. xunit.v3 13. Serilog.AspNetCore

## Outcome            (filled in at step 8)

## Test comparison: baseline vs final

## Build warnings: 1512 -> ?

## Behaviour changes needing sign-off

## Commits
