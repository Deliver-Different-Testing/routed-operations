# Bulk upload for Australian tenants: price on distance, no NZ suburbs

**For:** Jacob (moved from Kevin, 4 Dec; pairs with Jacob's quoting real-rates spec) · **From:** Steve · **Date:** 4 Dec 2026 · **Repo:** routed-operations (GitLab), branch off `develop`
**Why now:** Crisis (AU) needs to bulk upload a customer's 61 Sydney deliveries and price each one on flag fall plus a km rate. Today the uploader treats Crisis as a New Zealand tenant. It asks for NZ suburbs, looks addresses up in New Zealand, and prices through NZ suburb and zone pricing.

## The rule

An AU tenant's bulk upload never uses `tucSuburb` or NZ zone pricing. Each row is geocoded in Australia, the driving distance is measured from pick-up to delivery, and the row is priced the way the booking page prices it. NZ and US behaviour do not change.

## What is wrong today

Read on `gitlab/develop` 91aa140 (3 Dec), at time of writing. Every check splits tenants into "US" and "everything else", so AU gets the NZ path:

1. **Address lookup in the wrong country.** `Core/Application/Services/BulkImport/AddressService.cs` `GeocodeViaHereInto` sets `countryHint = isUs ? "USA" : "NZL"`, so Sydney addresses are searched for in New Zealand. The shared `Routing/HereGeocodeService.BuildCountryFilter` already maps `AU` to `AUS`; the bulk copy doesn't. The same `isUsTenant ? 'USA' : 'NZL'` appears in `RoutedOperations.Client/src/components/cockpit/FixGpsModal.tsx:47` and `src/pages/ScheduledRoutes.tsx:818`.
2. **NZ suburb nicknames.** The same method loads `GoogleSuburbAlias` from `tucSuburb` for every non-US tenant and rewrites the suburb before geocoding.
3. **NZ suburbs required.** `src/components/bulk-import/wizardState.ts` shows the `showFor: 'nz'` fields to every non-US tenant: **From Suburb** and **To Suburb** are `required: true` and are checked against `tucSuburb`. These are the NZ suburbs Steve sees in the uploader. The suburb match in `BulkImportJobFactory` (the #333 exact-name / alias lookup) and `BulkImportStaffImport` runs for AU too.
4. **NZ pricing.** `BulkImportRatingService.PriceAndSplitJobsAndReturnKmRatedJobs` sends only US tenants to `PriceUsJobsAsync`. AU falls through to the NZ path: `BulkZonePostcodes` zones, the `tucSuburb` list, `fncBulkZoneRate_WithLinehaul`, then `WS_stpJobType_KmRates`.

## Build

Reuse Kevin's US build from 30 Nov (9746269, "US routed rows rated like the booking page"). AU is the same flow with km in place of miles.

### 1. One country helper

Add `IsAuTenant()` / `isAuTenant` next to `IsUsTenant()`, from the `CountryCode` claim. Keep `Country` as the source (add `[Description("AU")] Au` if it isn't there). Do not change `IsNzTenant()` or `IsUsTenant()`.

### 2. Geocode in Australia

- `AddressService.GeocodeViaHereInto`: country hint from the tenant (`NZL` / `USA` / `AUS`), the same mapping as `HereGeocodeService.BuildCountryFilter`. Better: call that helper rather than repeating it.
- Skip the `tucSuburb` `GoogleSuburbAlias` lookup unless the tenant is NZ.
- Fix the two client copies (`FixGpsModal.tsx`, `ScheduledRoutes.tsx`) the same way.

### 3. Suburb and postcode are plain text for AU

- `wizardState.ts`: for AU, show **From Suburb**, **From Post Code**, **To Suburb**, **To Post Code** as optional free text (labels unchanged). No `tucSuburb` dropdown or match.
- Server: for AU, don't resolve a `tucSuburb` id. Store the suburb and postcode text on the job address lines as given (postcodes as text: `0800` stays `0800`). Use `Unknown` (the existing NZ "no suburb" row) where a suburb id column is NOT NULL, and say in the MR which columns needed it.
- Rows with no geocode go to Fix addresses as they do today. Fix addresses must search HERE in Australia and must not offer NZ suburbs.

### 4. Price on distance like the booking page

- In `PriceAndSplitJobsAndReturnKmRatedJobs`, send AU tenants down the `PriceUsJobsAsync` path (rename it to something neutral such as `PriceLikeBookingAsync`) instead of the NZ zone path.
- Distance: the HERE car route between the two points, in **km** for AU. `GetUsMilesAsync` returns miles; add the km version (or pass the unit) and confirm in M0 what unit `DD_stpGetExceleratorRates` expects for an AU tenant and that it returns the customer's flag fall + km rate for the chosen service.
- Origin is the schedule's region pick-up point when there is a schedule, otherwise the row's own pick-up point (as for US).
- No rate means the row goes back for review with the reason, as for US. Never price a row at 0.
- Run the `dfrnt-db-grants-check` skill: the US path needed `20261130160000_GrantInternetUser_UsBulkImportRating`; check the same login covers AU staging and production.

### 5. Not in scope

Loading AU suburbs into `tucSuburb`. Deleting NZ suburbs. AU zone pricing. Any change for NZ or US tenants.

## Shared with the quoting spec

Jacob's `JACOB-QUOTING-REAL-RATES-2026-12-04.md` (same repo, branch `docs/jacob-quoting-real-rates-2026-12-04`) needs the same thing: price a job like the booking page from two geocoded points. Build one AU-aware geocode + booking-rate service and use it from both the bulk upload and the Quoting page. Ask Kevin about the US path (`PriceUsJobsAsync`, `UsBulkRating`) before changing it.

## Test

- Unit: AU tenant -> country hint `AUS`; no `tucSuburb` read; AU rows go to the booking-page rating path; km not miles; NZ and US paths unchanged (existing tests still pass).
- Crisis staging: upload `crisis-sydney-bulk-upload.csv` (Steve has it: 61 deliveries from 295 Pacific Highway, North Sydney 2060, Quantity 1, Weight 1 kg, boxed wine bottle size) with auto job numbers and on hold. Expected: no suburb errors, every address geocodes in NSW, every row priced. Pick 3 rows and quote the same jobs on the booking page: km and price must match.
- Urgent staging: one NZ bulk upload priced as before.

## Milestones

| # | Milestone | Done when |
|---|---|---|
| M0 | Plan agreed | Jacob replies in Slack confirming the distance unit and that `DD_stpGetExceleratorRates` returns flag fall + km for an AU customer, and lists any NOT NULL suburb columns |
| M1 | Geocode in Australia | AU addresses search HERE with `AUS` (server, Fix addresses, Fix GPS, Scheduled Routes); no NZ suburb aliases for AU |
| M2 | No NZ suburbs for AU | Suburb and postcode are optional free text in the upload for AU; no `tucSuburb` match; postcodes kept as text |
| M3 | Distance pricing | AU rows priced through the booking-page rating path with km; unpriced rows go back for review with the reason |
| M4 | Proven on Crisis staging | Martin's 61 rows upload and price; 3 rows match the booking page; NZ upload unchanged; screenshots in the MR |
| M5 | Released | In production for Crisis; Steve told so he can run Martin's file |
