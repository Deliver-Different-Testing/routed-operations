# Bulk import says "No rate" for heavy items the booking page prices

**For:** Kevin
**From:** Steve
**Date:** 16 December 2026
**Priority:** High. Cheetah is live, and every routed row over 400 lb fails today.
**Baseline:** routed-operations `develop` at `93df843` (15 Dec 2026). Use the latest `DD_stpGetExceleratorRates` on dbmigrationsv2 master at build time.

## What happened

On 16 December we loaded 128 test deliveries into Cheetah production through Routed Operations > Bulk Import (job type Routed). 19 rows came back "No rate for (service) to (ZIP)" and were left out.

For three of them the booking page prices the same customer, service and ZIP without trouble. The two screens are meant to give the same answer: `UsBulkRating.cs` says it rates each row "the way the booking page does", through the same procedure, `DD_stpGetExceleratorRates`.

## Why

The import sends a vehicle size the tenant does not have.

`BulkImportServiceV2.EstimateVehicleSize` (`BulkImportServiceV2.cs:1464`) picks a hard-coded id from the item's volume and weight:

| Item | Id sent |
|---|---|
| small, 5 or under | 1 |
| up to 400 | 2 |
| up to 1000 | 3 |
| over that | 4 |

`BulkImportJobFactory.cs:1338` stores that id on the row as `Size`. `UsBulkRating.BuildRequest` passes it to the procedure as `@VehicleSizeID` (`BulkImportRatingService.cs:744`). The same function is used again at `BulkImportRatingService.cs:481`.

Those four ids are one tenant's vehicle list. They are not the same vehicles on other tenants:

- Cheetah's vehicle sizes are 1 Van, 2 Truck, 28 Sprinter and 29 Car. There is no 3 and no 4.
- So any item over 400 lb is rated for a vehicle that does not exist, and the procedure returns nothing.
- Items between 5 and 400 lb are rated as id 2, which on Cheetah is a Truck. Items of 5 lb or under are rated as a Van. Neither is a choice anyone made.

The numbers are also unit-blind. 400 is compared with the row's weight whatever the tenant's unit, and the volume limits are compared with inches on a US tenant.

## Evidence

From the 128 rows sent on 16 December (dimensions were blank, so weight alone decided the id):

| Weight per item | Rows | Result |
|---|---|---|
| over 400 lb | 17 | all 17 "No rate" |
| 400 lb or under | 111 | 109 loaded, 2 "No rate" |

The 2 light rows that failed have a different, real cause: that customer has no rate for that service. Of the 17 heavy rows, 14 belong to a customer who also has no rate for the service, so they would fail either way. The other 3 are the clean cases: the booking page gives a price, the import gives none, and the only difference is the vehicle id.

Example pair: same customer, same service, same ZIP. The 364 lb row loaded. The 508 lb row from another customer to that ZIP did not, while the booking page priced it.

**Not yet proven on the live system.** I could not run the last check (the booking rates call with vehicle id 3 against id 1) because the browser session was on another tenant. M0 covers it. It is one call.

## Who is affected

Every US tenant using routed bulk import. AU is not affected: it takes the size from the row (`IsAuTenant()` branch).

On Cheetah today:
- over 400 lb per item: never loads;
- 5 to 400 lb: loads, but priced as a Truck. Whether that changes the price depends on whether the customer's rates differ by vehicle. To check in M0.

## The fix

1. **Stop using hard-coded ids.** Pick the vehicle size from the tenant's own vehicle size list.
2. **Match the booking page.** Whatever the booking page sends as `vehicleSizeId` for the same package is what the import sends. Read the booking ClientApp and WebAPI `GetExceleratorRatesAsync` for the rule (tenant default, or chosen by weight and size limits on the vehicle rows). To confirm; do not guess it.
3. **Let the file say.** If the import file has a vehicle column, use it, as AU already does.
4. **Say why.** When the procedure returns no row for the speed, the message should tell the user which vehicle size was used, so "No rate" can be told apart from "wrong vehicle".
5. **Use the same rule in both places** (`BulkImportJobFactory.cs:1338` and `BulkImportRatingService.cs:481`).

## Decisions for Steve

- **D1. Which vehicle when the file does not say?** My recommendation: the tenant's default vehicle size, the same as the booking page starts on. Simple, predictable, and it matches what a person booking by hand would get.
- **D2. Rows already loaded.** 109 test rows on Cheetah were priced as Truck or Van by this rule. They are test rows and will be deleted, so no re-rate is needed. Confirm.

## Related

- The import returns 200 with `success: true` and drops unrated rows, listing them only in `jobs[].errorMessage`. Noted in the client code spec of the same date. Step 4 above makes that list more useful.

## How to test

On staging, on a US tenant whose vehicle size ids are not 1 to 4:

- [ ] A 500 lb row for a customer and service with a rate loads, and its price equals the booking page price for the same package.
- [ ] A 100 lb row gives the same price as the booking page.
- [ ] A 3 lb row gives the same price as the booking page.
- [ ] A row for a service with no rate still says "No rate", and the message names the vehicle size used.
- [ ] An AU import is unchanged.

## Milestones

| # | Milestone | Done when |
|---|---|---|
| M0 | Cause confirmed live | Booking rates call for one Cheetah customer returns a price with a real vehicle id and nothing with id 3; whether Truck and Van price differently is known; D1 answered |
| M1 | Vehicle size comes from the tenant | No hard-coded ids; same rule in the factory and the rating service; file column used when present |
| M2 | Clear message | "No rate" names the vehicle size used |
| M3 | Tested on staging | The test list above passes |
| M4 | Production | Released; a row over 400 lb imports on Cheetah at the booking page price |
