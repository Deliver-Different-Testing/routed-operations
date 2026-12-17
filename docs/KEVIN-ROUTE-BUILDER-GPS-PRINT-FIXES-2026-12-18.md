# Route Builder: Fix GPS map goes blank + old print link (Kevin, URGENT)

**Date:** 18 Dec 2026
**Owner:** Kevin
**Raised by:** Steve, from the Cheetah Route Builder session with Dallin (Cheetah dispatch), 18 Dec 2026 9am NZT
**Tenant affected:** Cheetah (home delivery go-live waits on this). Applies to all tenants.
**Baseline:** routed-operations `develop` at 5103c67 (GitLab, 17 Dec 2026 20:59 UTC)

Two bugs Dallin found while building runs in Route Builder. Both are small. Bug 1 blocks Cheetah's home delivery go-live: Dallin needs to fix pin positions on new-build addresses every day.

---

## Bug 1: Fix GPS map is blank the second time it opens

### What happens
1. In Route Builder, open a job and click **Fix GPS** (job detail header icon, or the right-click "Fix GPS" / address-row "Update GPS" shortcut).
2. The map shows. Move the pin and **Apply to Delivery**, or just close the modal without changing anything.
3. Open Fix GPS again, on the same job or a different one.
4. The map area is **blank**. No tiles and no pin. The search box still works, but nothing renders.
5. A browser refresh (F5) fixes it for **one** more open.

Dallin reproduced it several times, with and without saving.

### Likely cause (to confirm in M0)
`RoutedOperations.Client/src/components/cockpit/FixGpsModal.tsx`:

- The map is built in the effect at about lines 95-151, with deps `[open, ready]`. The effect returns early if `mapContainerRef.current` is null.
- `ready` is set to `true` on the first open (effect at lines 81-91) and **never reset**. The modal stays mounted in `CockpitPage.tsx:2004` with `open={gpsFixJob != null}`.
- **First open:** `open` flips to true, so the effect runs. `ready` then flips false to true, so the effect runs again. By the second run the Mantine modal body (portal + transition) has mounted, `mapContainerRef.current` is set, and the map is built.
- **Second open:** `open` flips to true, but `ready` is already true. The effect runs once, on the commit where `open` changed. The Mantine portal/transition has not mounted the body yet, so `mapContainerRef.current` is still null and the effect returns early. Nothing in the deps changes after that, so the effect never re-runs and the map is never built. The marker effect (`[candidate]`) also returns early because `mapRef.current` is null. That is why search results don't show either.
- A refresh resets `ready` to false, so the next open behaves like a first open. This matches what Dallin saw.

### Fix (suggested; Kevin's call on the approach)
Build the map when the container element actually exists, not when `open` changes. Either:
- **(a)** use a callback ref (`ref={setContainerEl}` with state) and add the element to the init effect's deps; or
- **(b)** reset `ready` to false on close and rebuild after the modal's `onTransitionEnd` / Mantine `transitionProps.onEntered`; or
- **(c)** pass `keepMounted` so the container survives between opens, and re-centre the existing map on each open instead of rebuilding.

Option (a) is the smallest change and doesn't depend on Mantine transition timing.

Whichever option is used:
- On every open, the map centres on the job's current pin for the chosen leg, not the tenant centre at zoom 3. Today, before a search, the map opens at `tenantMapCentre` zoom 3 with no pin. Dallin had to search before he could see where the pin was. Seed `candidate` from the job's current lat/lng for the leg when one exists.
- After **Apply to Delivery** (or Pickup), the Route Builder map pin moves to the new position without a page refresh. `loadJobsAndRuns()` already runs after save; confirm the pin redraws.

### Also check
- `components/route-viewer/RvGpsEditModal.tsx` (Route Viewer's GPS edit) uses a similar `mapRef.current` guard. Confirm it doesn't have the same problem when opened twice.
- `FixGpsModal.test.tsx`: add a test that opens, closes and re-opens the modal and checks that `google.maps.Map` is constructed against a non-null container on the second open.

---

## Bug 2: a print link opens the old print manager

### What happens
While looking at a live job (opened from the job number at the top of the job detail), Dallin clicked **Print**. It opened the **old print manager** page (legacy form, "Payable side consideration: None"), which is not usable for Cheetah. The new **Print Manager** in Routed Operations (`/route-viewer/print`) is the right place. That is where he printed the 4x6 label, which looked good.

### What we know from the code
The two print buttons inside Routed Ops are fine:
- Route Builder job detail Print → `CockpitPage.handlePrintJobLabel` → `printBulkJobLabelPdf` (new label PDF).
- Route Viewer job detail Print → `RunViewer.doPrintJobReport` → new label PDFs.

So the old print link is on a page **reached from** Routed Ops. Most likely it is the page opened by the job number / "Open Track-It link" (`RvJobDetail.tsx:236-244`, `job.trackingLink`), or a Dispatch job page linked from the job number. Steve's notes from the call: the page showed a map with the pickup in green and the delivery in red, then a print option that led to the legacy print form.

### Fix
1. **M0:** find the exact link. Open a Cheetah live route job in Route Viewer, click the job number, then Print, and note the URL. Check the CloudWatch logs or the browser history from Dallin's session if needed.
2. Point that print action at the new Print Manager with the job pre-selected: `/route-viewer/print` with the job's run date and job id in the query, or straight to the single-job label PDF, as Route Viewer does.
3. If the link lives in another app (Dispatch / Track-It), change the link there and note which repo in the MR.
4. No page reached from Routed Ops sends the user to the legacy print manager.

---

## Out of scope (logged from the same session, not in this spec)
- Reorder fields inside the Route Builder jobs panel (Maria: run, driver, status first).
- Pin colours by status / on dock, and pickup vs delivery pins.
- Date range (Mon-Fri) in Route Builder.
- ZIP boundary highlight when a ZIP group is clicked.
- Delivery windows from drive time plus service time per service type.
- Lasso select on the map.

Steve will decide which of these to spec next.

## Tests
1. Route Builder: Fix GPS open → close (no change) → open on another job. The map renders with that job's pin.
2. Fix GPS: open → move pin → Apply to Delivery → open again on the same job. The map renders with the new pin, and the Route Builder map pin has moved.
3. Five opens in a row with no refresh. The map renders every time.
4. Pickup leg (`defaultLeg='FromAddress'`) from the address-row shortcut: same checks.
5. Route Viewer GPS edit: open twice. The map renders both times.
6. The print path from M0 opens the new Print Manager or the label PDF, never the legacy form.
7. `npm run test` passes, including the new re-open test.

## Milestones

| # | Title | Done when |
|---|---|---|
| M0 | Confirm both causes | Kevin replies: the GPS cause confirmed (or corrected), and the exact URL/component of the old print link |
| M1 | Fix GPS re-open fix | The map renders on every open with no refresh; it opens on the job's current pin; re-open test added |
| M2 | Print link repointed | The print action from M0 goes to the new Print Manager / label PDF |
| M3 | Staging test | Tests 1-6 pass on Cheetah staging; Steve or Kenneth ticks |
| M4 | Production | Released to Cheetah prod; Dallin confirms Fix GPS works twice in a row without a refresh |
