# CLAUDE.md - Routed Operations

## Product context

Routed Operations is the umbrella product replacing the legacy RunBuilder AngularJS + .NET MVC app.

- **Stage 1 - Route Builder** cockpit (merged into `master`): feature parity with the legacy cockpit.
- **Stage 2 - sibling modules** (branch `feature/stage2-sibling-modules`, awaiting review):
  - **Scheduled Routes** + **Polygon Builder** reuse the Configurator `Route` / `ZipPolygon` / `Dispatch_RouteRoster` / `RouteZipcodes` tables so a route created here shows up cleanly in DF Admin → Operations → Recurring Routes and drives the same downstream `uspPrebookSet` cron. Backed by `RecurringRouteService` + `/api/recurring-routes/*`.
  - **Quoting** uses isolated shadow tables (`tblQuoteJob` + `tblQuoteRun`); rows never promote to `tblBulkJob` or `tucJob`.
- **Dynamic mode** is still scoped but not started (see `ROUTEBUILDER-DYNAMIC-PLAN` handover for the plan).

Reference implementation for the stack + conventions: `C:\Gitlab\Configurator_Root\Configurator`. Legacy source for feature parity: `C:\Gitlab\RunBuilder_Root`.

**Session handover docs** (start here when resuming, latest first):

0. `C:\Gitlab\.claude\sp-reference\daily-and-weekly-log.md` - **read this first.** Rolling session log: "Pick up here" names the live thread, what is blocked and on whom, and the findings with no owner. A dated entry is added at the end of every working day; every Friday that week's entries are re-summarised into a weekly block for Kevin's Monday meeting.
1. `C:\Gitlab\.claude\sp-reference\client-override-deltas-2026-09-22.md` - Steve Bucket C (F1/F3/F7/F8/F13/F17/F18/F21) shipped 2026-09-22/23. `tblBulkRunScheduleOverride` delta table + `fnScheduleForClient` inline TVF + Header extensions + Group→Bundle rename + `uspPrebookSet` snapshot. Replaces clone-header `BaseScheduleId` model.
2. `C:\Gitlab\.claude\sp-reference\driver-scheduling-2026-09-07.md` - CourierManager scheduler port into Routed Operations. 14 endpoints under `api/driver-scheduling`, 5 EF entities, `IPhoneNormaliser` + `IHubUrlProvider` per-tenant abstractions, DB trigger analysis + Day-1 US enablement checklist.
3. `C:\Gitlab\.claude\sp-reference\routed-operations-handover-2026-07-16.md` - Day 3: feature-parity gap fill (map right-click, JobDetail editing, Fix GPS, multibox expansion, sort/filter, group bulk-move, send-selected, layout save/load). Also carries the explicitly-not-migrated list (prebook + filter-by-time - do not re-add).
4. `C:\Gitlab\.claude\sp-reference\routed-operations-handover-2026-07-14.md` - Day 1: scaffolding + auth + cockpit + HERE Maps + Delivery Window feature. Original 9 cross-tenant gotchas glossary still lives here.

## Backend stack

- .NET 10, ASP.NET Core minimal hosting.
- EF Core 10 for read-side queries and CRUD.
- Dapper for wrapping high-risk stored procedures (`RunCommitService`, `HdJobSyncService`) that are too dangerous to rewrite in this pass.
- Serilog console sink, structured logging.
- Multi-tenant via `DynamicDespatchDbContextFactory` reading `CurrentTenantID` from the Hub-issued shared cookie.
- Redis distributed cache for connection strings + sessions.
- Health checks: `/health/live` (liveness, no checks) + `/healthz` (SqlServer).

## Frontend stack

- React 18 + TypeScript 7 + Vite 8.
- Mantine 8 (style props + CSS modules) + DFRNT brand tokens via the Mantine theme (`styles/mantineTheme.ts`, `styles/base.css` for resets); no Tailwind, no literal hex outside map code (`npm run check:hex`).
- React Router 7.
- Fetch wrapper (`services/api.ts`) + Context API for global state.
- HERE Maps JS SDK loaded from CDN in the Razor host view.

## Rules for Claude

1. Do NOT rewrite `UTL_stpJob_InsertFromRunBuilder` / `UTL_stpJob_InsertFromTblBulkJob` in this project. Wrap them via Dapper. The lift lives in a later phase per `STEVE-ROUTEBUILDER-V2-PARITY-LIFT-PLAN-KEVIN-2026-06-20.md`.
2. DB schema changes go into `C:\Gitlab\DBMigrationV2\DatabaseScripts\Migrations\`, not this repo. No `ALTER`/`CREATE` runs from here.
3. Every new controller must inherit `BaseController` and log request + response with a MessageId Guid.
4. Every new service must inherit `BaseService` (lazy `DynamicDespatchDbContext`).
5. No em-dashes anywhere. Plain ASCII hyphens only.
6. Do NOT touch `changes.log` in this repo (per user's global preference).
7. **Testing.** Write tests that pay for themselves. Kevin's 2026-08-21 call revised the earlier "every controller / service / component / hook / pure utility / DTO ships with a test" policy after 1942 vitest tests + 1203 xUnit tests started producing more CI drag than regression coverage (see the 4-iteration debug cycle on the RouteRosterTab remove-override test on `fix/routeviewer-runs-kms-cast`).
   - **Prefer** Playwright E2E in `RoutedOperations.Client/tests/e2e/` for user-facing flows (opens page, does clicks, verifies outcome). One E2E replaces 5-8 fragile MSW+full-render vitest tests.
   - **Prefer** vitest for **pure-logic modules** (utils, mappers, formatters, selectors, hooks that do not fetch). These are fast, deterministic, and catch real bugs. E.g. `runFinancials.test.ts`, `mapDefaults.test.ts`, `timezone.test.ts`.
   - **Prefer** vitest for **small render tests on individual components** (buttons, chips, small pieces). Also fast, catches prop mismatches.
   - **Avoid** vitest for **integration-shaped tests**: full-page render + MSW mocks + multi-step user interaction + fetch + re-render + DOM assertion. These are the ones that fail on CI while passing locally because the slow shared runner cannot match the test's timing assumptions. Move them to Playwright.
   - **Avoid** controller / service / DTO tests that just verify the framework wired something up. TypeScript + compiler already enforces the shape; a "controller returns 200" test with no logic exercises no product code.
   - **Backend** tests live at `tests/RoutedOperations.Tests/<mirror>` (xUnit.v3 + NSubstitute + EF InMemory or SQLite). Run: `cd tests/RoutedOperations.Tests && dotnet run --configuration Release`.
   - **Frontend** tests live next to the code (`Foo.test.tsx` beside `Foo.tsx`) using Vitest + @testing-library/react + jsdom + MSW. Run: `cd RoutedOperations.Client && npm run test`.
   - **Local pre-push gate** (Husky, auto-installed on `npm install`) runs lint + type-check + `npm run test` + backend tests. Bypass with `--no-verify` is forbidden.
   - **CI** blocks merges on any red test (`test:frontend:lint`, `test:frontend:unit`, `test:backend:unit`). Coverage no longer blocks merges - `test:frontend:unit:coverage` runs on merge-to-master + on-demand on MRs.
   - **Coverage**: no hard threshold. Number is still measured + reported to the GitLab MR widget; write tests for value, not for the number. Aim for the pattern DespatchWeb settled on (fast focused unit tests + E2E for flows). See its `.gitlab-ci.yml` for the reference config.
   - See `tests/RoutedOperations.Tests/README.md` for the full setup walkthrough.

## DFRNT architecture guardrails: regressions need Steve's sign-off
Some legacy couplings have been deliberately retired. If a fix would bring one back,
STOP. Don't implement it. Tell the developer it is a regression, name the rule below,
and propose fixing the code that reads the legacy data instead.

Rules:
- Staff = tucClient.ClientTypeId 4 (Tenant) or 5 (DF Admin). DF Admin = 5 only.
  Never decide staff/admin from tucClientContact.StaffID, tucStaff, tblUser.UserGroupID,
  ucclInternal or ClientType 1.
- Permissions come from Access Control roles and role actions only.
- A staff person's tucStaff row is owned by Settings (IStaffRecordService) and linked to
  the contact by the M1 staff-contact link. Don't create, link or edit tucStaff rows
  anywhere else, and never create tblUser rows.
- tucClientContact.StaffID on a customer contact means account manager, not the caller.
- AdminManager / ClientManager are retiring. Settings is where things get set up.

Warning signs: "create a placeholder/shadow row so the FK passes", "default the legacy
column", "add the old record back so screen X works", "populate StaffID", "give them a
tblUser", "set Internal = 1", "treat UserGroupID 1 as admin".
If the quick fix touches legacy data to satisfy old code, it's the wrong layer.

Exception: a time-boxed data patch on one tenant, done by a developer with Steve's OK,
with a ticket for the real fix. Name the regression in the commit message and never
bundle it with unrelated work. (The 30 Nov 2026 M0a StaffID backfill on Cheetah/Crisis
was a sanctioned one-off under this exception.)

Source: staff identity spec (Steve, 30 Nov 2026), Appendix A / milestone M0c.

## DFRNT usability rules (apply to every new or changed page)

These are requirements, not suggestions. If a task conflicts with one, stop and ask before building. When you finish a page, list each rule below and state how the page meets it.

### Selectors
1. One to many by default. Any rule or setting that applies to a client, speed, vehicle, depot, site or day must accept many values and an "All" option. Never design one record per client, per speed or per day. Use a junction table, not a single nullable foreign key.
2. Scope by combination. Rules are scoped by client + speed + region (plus vehicle and day where relevant). Each empty dimension means "all". Support "all except" exclusions. Show the precedence order on the page (most specific wins).
3. One box to search and select. Use a single combobox: type, see matches underneath, pick. Never render a text input beside a separate select for the same choice. Do not reuse the two-control ClientPicker pattern.
4. Many options use a searchable multi-select dropdown with checkboxes, Select all and Clear, summarised as "A, B +3". Pills or chips are only for a fixed set of 7 or fewer options.

### Lists
5. Show linked names on the row: client, speed, vehicle, depot, schedule. Up to 3 names then "+N" with the full list on hover. Never a bare count, "Unnamed" or "default". Return the names from the list endpoint.
6. The whole row opens the record. Linked names are links to that exact item. Keep Edit, Copy and Delete as explicit actions too.
7. Search is a true wildcard. One box that matches every column shown plus linked client, speed and depot names. All typed words must match. Support * as a wildcard. Never search the name only.
8. Ship search and standard filters on first release: Active/Inactive (default Active), Client, Speed, Depot or region (From and To for lanes), Vehicle. Filters are multi-select, persist across reload, and drive counts and actions as well as rows.
9. Search, sort, counts, export and bulk actions run server-side over the whole result set, never only the loaded page. Every column sorts. Show "x to y of z".
10. Every record has Copy, and the copy keeps its links. Lists support multi-row selection for activate, deactivate, delete and assign.

### Forms, saving and wording
11. 0, blank and inherited are different. Use nullable columns. Never coalesce null to 0 on save or show 0 as "Default". Show inherited values greyed with their source.
12. Never surface a raw error (HTTP status, SQL or exception text). Return a plain message saying what went wrong and how to fix it. If Save is disabled, show the reason beside it. Do not block a save on a field the user did not change.
13. Unsaved changes: Esc, close X, backdrop click, side navigation and browser back all go through the same "Discard unsaved changes?" check.
14. Audit: write CreatedBy, Created, LastModifiedBy, LastModified on create and edit. Record copy and delete in history.
15. Dates and times: display in the tenant's local zone and label the zone where ambiguous. Never display placeholder dates such as 1899-12-30 or 1900-01-01. Use the product's standard date format.
16. Nothing is cut off. Wrap or tooltip long names. Dropdowns and dialogs must fit a 1366px wide laptop with Save reachable.
17. Labels are plain language and say what the control does. Icons do what they look like: a trash can deletes, a switch sets active/inactive. Status uses a word plus a colour.
18. One home per setting. When replacing a screen, match everything the old one did, and remove or make the old one read-only in the same release. List the old screen's fields and confirm each has a home.

### Page layout
19. The left-hand menu collapses with one click to a narrow icon strip and expands again. Show the item name as a tooltip when collapsed. Persist the state per user. Follow the Settings app's useSidebarCollapsed pattern.
20. Side panels and drawers are resizable. Put a drag handle on the inner edge; dragging widens the panel up to the full page width. Persist the width per panel and reset it on double-click. Never ship a fixed-width drawer.

### Groups and names
21. Groups. Support named groups of clients, and of speeds, services and depots where relevant. Any selector that accepts clients or speeds also accepts groups. Rates, schedules, available speeds and services, after hours rules and similar settings can target a group. Resolve membership at runtime, so adding a client to a group applies every setting on that group. Show a record's group memberships on its page.
22. Internal and display names. Client-visible records (rates, rules, speeds, services, schedules) store InternalName and DisplayName. Staff screens show InternalName. Anything a client sees (portal, booking, labels, tracking, invoices, emails) shows DisplayName, falling back to InternalName when blank. Search matches both.
