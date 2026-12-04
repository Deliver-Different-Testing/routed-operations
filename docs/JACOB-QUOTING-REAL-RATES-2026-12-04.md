# Quoting tool: price every job with the customer's real rates

**For:** Jacob · **From:** Steve · **Date:** 4 Dec 2026 · **Repo:** routed-operations (GitLab), branch off `develop`
**Why now:** Crisis wants to price a customer's 61 Sydney deliveries (Martin, 4 Dec meeting). The Quoting page uploads them but the price it gives is made up.

## What is wrong today

Read on `gitlab/develop` 91aa140 (3 Dec), at time of writing:

- `Core/Application/Services/Quote/QuoteService.cs` `SimulateAsync` never reads a rate. It counts the jobs, then applies hard-coded numbers:
  - Rate card "premium/standard/budget" = 18.50/12.50/9.75 per job, 1.60/1.20/0.95 per km, 28/22/17% margin.
  - Service level "same-day/express" = x1.25/x1.15.
  - Distance = 3.8 km per job, whatever the addresses.
  - The comment says it: "crude tiered baseline until real cards land".
- `RoutedOperations.Client/src/pages/Quoting.tsx` offers those fake `RATE_CARDS` and `SERVICE_LEVELS` and shows Cost / job, Cost / km, Margin %, Recommended quote.
- No customer is chosen, so no customer's rates could apply even if it tried.
- `TblQuoteJob.FromPostCode` / `ToPostCode` are `int`, and the CSV parser reads them with `Number()`. Australian 08xx postcodes (Darwin, NT) lose the leading zero. This is the same class of bug as the AU postcode padding fix.

## What it must do

Price each uploaded job exactly as the booking page would, for a customer and service the operator picks. One job's price on the Quoting page must equal a booking-page quote for the same customer, addresses, service, vehicle and items, to the cent.

**Use the same rating as booking.** The booking app prices through the DFRNT API: `POST {WebAPIUrl}/rates` with a `GetRatesObject` (From/To address, Packages, VehicleSizeId, DateTime...) and a bearer token minted for the client (`booking` repo: `Core/Application/Services/UrgentAPIService.GetRates`, `API/Controllers/UrgentAPIController.GetToken` -> `AuthenticationExtensions.CreateApiToken`). Do not call `WS_stpJobType_Rates` directly and do not write a new pricing engine. Fuel, surcharges, polygons, km rates and the customer's own rates all come for free from `/rates`.

## Build

### 1. Upload (CSV and table)

- Keep today's columns: Customer, FromAddress, ToAddress, FromPostCode, ToPostCode, WeightKg, WindowStart, WindowEnd, IsPickup.
- Add optional columns, mapped by header name like today: `FromSuburb`, `ToSuburb`, `FromState`, `ToState`, `ToCompany`, `ToContact`, `Items`, `Reference`. If FromSuburb/ToSuburb are missing, take the suburb from the address text the same way the bulk import does (reuse its address parsing; do not write a second parser).
- Postcodes become strings everywhere (DTO, entity, parser). Never pad, never strip.
- dbmigrationsv2 migration on `tblQuoteJob` (created in `20260721100000_RoutedOperationsQuoting.sql`): postcode columns to `nvarchar(10)`, add the new address columns, and result columns `QuotedAmount decimal(18,2) NULL`, `QuotedFuel decimal(18,2) NULL`, `QuotedTotal decimal(18,2) NULL`, `QuotedSpeedId int NULL`, `QuoteError nvarchar(400) NULL`, `QuotedUtc datetime2 NULL`. Names are proposals: confirm against the live schema. Run the dfrnt-db-grants-check skill: the Routed Ops login already reads and writes this table, but confirm.

### 2. Price ("Configure + simulate" panel)

- Replace the Rate card dropdown with **Customer**: the existing client typeahead (`GET /api/clients/search`). Replace Service level with **Service**: that customer's available services (from `GET /api/clients/{id}/settings`). Add **Vehicle size** and a **Date and time** to rate at (defaults to next working day 9am, tenant time).
- New endpoint `POST /api/quote/price` `{ quoteSetCode, clientId, speedId, vehicleSizeId, rateAt }`:
  - Same policy and switch as the controller today (`RouteBuilder.Quote`, `ro-quoting`), plus the booking rule: the caller must be allowed to book for that client (`CanBookForClientAsync` logic). Staff only in practice.
  - Mint the client token the way booking's `GetToken` does (same claims, same `JWTSecretKey` / `ClaimsKey` env vars) or move `CreateApiToken` into a shared package if that is cleaner. Your call; say which in the MR.
  - For each job: build `GetRatesObject` (From/To with street, suburb, state, postcode, tenant country code; Packages = Items units at WeightKg; VehicleSizeId; DateTime = rateAt), call `/rates`, take the rate for the chosen speed. Store amount, fuel, total and the speed on the row. If there is no rate, store the API's message in `QuoteError` and carry on.
  - At most 4 calls in flight. Cap a set at 1,000 jobs. Return the summary, not 1,000 rows.
- `GET /api/quote/sets/{code}/jobs` returns the priced rows for the table.

### 3. Results

- Stats: Jobs priced, Jobs with no price, Total ex GST, Fuel, Total, Average per job.
- Table: Customer, To (suburb, postcode), Service, Price, Fuel, Total, Error. Sort by Error first so failures are seen.
- **Export CSV** of the priced rows (`lib/csvExport.ts` exists).
- Remove Cost / km, Margin %, Recommended quote and the fake rate cards and service levels. Keep "Drivers required" and "Max stops / run" but label them "Estimate" since they still are.

### 4. Not in scope

Creating jobs from a quote (bulk import does that), editing prices on the page, quoting several customers in one set, route optimisation.

## Test

- Unit: CSV parser keeps `0800` as `0800`; optional columns map by header; a `/rates` failure on one row does not stop the set.
- Crisis staging: upload Martin's Sydney file (61 deliveries from the Crisis North Sydney office; Steve has `crisis-sydney-quote.csv`, Drive `Sydney.pdf` in the Crisis price comparison folder). Price it for one Crisis customer and a car service. Pick 3 rows and book the same jobs on the new booking page: the prices must match.
- Urgent staging: one NZ set, to prove NZ rating still works.

## Milestones

| # | Milestone | Done when |
|---|---|---|
| M0 | Plan agreed | Jacob replies in Slack with the token approach (mint in Routed Ops vs shared package) and any schema name changes |
| M1 | Postcodes as text | Migration + DTO + parser changes merged to develop; `0800` survives an upload |
| M2 | Pricing endpoint | `POST /api/quote/price` prices a set through `/rates`, stores per-job results and errors, access checks in place |
| M3 | Page | Customer / Service / Vehicle size / Date pickers, results table, Export CSV; fake rate cards gone |
| M4 | Proven on Crisis staging | Martin's 61 jobs priced; 3 rows match booking-page quotes to the cent; screenshot in the MR |
| M5 | Released | In production for Crisis and Urgent; Steve told so he can run Martin's file |
