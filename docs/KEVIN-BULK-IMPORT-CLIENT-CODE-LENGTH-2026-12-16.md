# Bulk import fails for customers whose code is longer than 5 characters

**For:** Kevin
**From:** Steve
**Date:** 16 December 2026
**Priority:** High. Cheetah is live and 12 more of its customers will hit this.
**Baseline:** routed-operations `develop` at `93df843` (15 Dec 2026). The bulk import code is the same on `master`. Use the latest procedure definitions on dbmigrationsv2 master at build time.

## What happened

On 16 December we loaded test deliveries into Cheetah production through Routed Operations > Bulk Import (job type Routed).

- Two customers failed every time: one with a 7-character code and one with a 9-character code.
- The whole batch rolled back. The message was "A value is too long for its database column. SQL error 2628" naming `tblBulkJob.ClientCode`.
- Customers with codes of 5 characters or fewer loaded.
- We shortened the two codes to 5 characters in Settings and both loaded straight away. That is a workaround, not a fix.

## Why

Settings lets a customer code be up to 50 characters. The bulk job table only holds 5.

| Where | Length | Source |
|---|---|---|
| `tucClient.ucclCode` | nvarchar(50) | configurator EF model (to confirm on a tenant DB) |
| `tblBulkJob.ClientCode` | nvarchar(5) | configurator and api EF models (to confirm on a tenant DB) |
| `tucJob.ucjbClientCode` | varchar(5) | api EF model (to confirm on a tenant DB) |
| `tucJobBooking.ucbkClientCode` | not known | to confirm |

The schema baseline is a `.bak`, so no migration declares these columns. Check `sys.columns` on a tenant database before writing the migration.

Code path:

- `Core/Application/Services/BulkImport/BulkImportJobFactory.cs:1295` sets `ClientCode = client.Code` on a new `TblBulkJob` and saves it. This is the failure.
- `BulkImportRequestValidator.cs` has no check on the customer's code, so the user only finds out from the SQL error.
- `Core/Domain/DespatchContext.cs` has no `HasMaxLength` on `TblBulkJob.ClientCode`.
- Settings (`TenantClientsService.cs`) only checks that the code is not blank.

The same 5-character limit sits further down the path. These do not error, they cut the code short without telling anyone:

- `UTL_stpJob_InsertFromTblBulkJob`: `@ClientCode nvarchar(5)`, read from `tblBulkJob.ClientCode`. It also builds the run name from the code and writes `ucbkClientCode`.
- `INT_stpJob_BulkInsert`: `@ClientCode nvarchar(5)`. The C# caller passes Size 10 (`DespatchContextProcedures.cs`, parameter `ClientCode`). Called from `BulkImportJobFactory.cs:544` and `BulkImportStaffImport.cs:411`.
- `DD_stpJob_InsertExcelerator`: `DECLARE @ClientCode nvarchar(5)` filled from `ucclCode`.
- `BulkTruckInserter.cs:127` reads `ucjbClientCode` as `varchar(5)`. Whether that cuts or errors is not known.

So today a customer with a long code gets one of two results depending on the path: the import fails, or the job is created with a cut-off code.

Nothing found joins on the code. Procedures look the customer up by ClientID, and the bulk jobs list filters by ClientId and only shows the code. Run names built from the code would change length, so check anything that matches on run name.

## Who is affected

Any tenant with a customer code over 5 characters. Settings has allowed this since customers moved there.

On Cheetah, 12 more customers have long codes and will fail the same way. A second source is Client Driver accounts, whose codes are `#D` plus the parent's code (`ClientDriver_AccountProcs`), so a 4-character parent already gives a 6-character code.

## The fix

1. **Widen the bulk job column.** Migration: `ALTER COLUMN tblBulkJob.ClientCode nvarchar(50)`, keeping its current NULL setting. Check the table's triggers and indexes for `nvarchar(5)` first.
2. **Widen the procedure parameters on the bulk path** to `nvarchar(50)`: `UTL_stpJob_InsertFromTblBulkJob`, `INT_stpJob_BulkInsert`, `DD_stpJob_InsertExcelerator`. Change the C# parameter Size from 10 to 50.
3. **Add `HasMaxLength(50)`** to `TblBulkJob.ClientCode` in routed-ops, and correct the configurator and api scaffolds.
4. **Check before saving.** In `BulkImportJobFactory`, before the insert, compare the code's length with the column and return a plain message that names the customer and the code. No SQL error number in front of a dispatcher.
5. **Job tables (decision D1).** `tucJob.ucjbClientCode` and `tucJobBooking.ucbkClientCode` still hold 5. Either widen them and every `@ucjbClientCode varchar(5)` parameter, or leave them cutting the code as they do today.

## Decisions for Steve

- **D1. Job tables.** My recommendation: do not widen `tucJob` in this ticket. It is a large table and the list of procedures is long. Ship steps 1 to 4 so the import works, then scope the job tables as their own piece of work.
- **D2. Should Settings cap the code?** If the job tables stay at 5, Settings should warn when a code is longer than 5, because the code will show cut off on jobs. Settings is Jacob's area. Not part of this ticket unless Steve says so.

## Related, not in this ticket

- **Rows with no rate are dropped quietly.** `POST /api/bulk-import/import` returns 200 with `success: true` when some rows have no rate. Those rows come back in `jobs[].errorMessage` ("No rate for ... to ...") and are left out. Check the wizard shows them clearly to the user. If it does not, that is a follow-up.
- **Import and booking page disagree on rates.** Three Cheetah deliveries got "No rate" in the import while the booking page priced the same customer, service and ZIP. Cause not found yet. This goes to Kerran separately.

## How to test

On staging, with a test customer whose code is 9 characters:

- [ ] Routed bulk import of 2 rows loads. The bulk jobs list shows the full code.
- [ ] Release the jobs to live. They are created, on the right customer, and the run name is sensible.
- [ ] NZ path (`INT_stpJob_BulkInsert`) import with the same customer loads.
- [ ] A customer with a 5-character code imports exactly as before.
- [ ] A code longer than the column (make one of 51+ if Settings allows, or lower the check in a test) gives the plain message, not a SQL error.

## Milestones

| # | Milestone | Done when |
|---|---|---|
| M0 | Confirm the lengths | `sys.columns` checked on a tenant DB for the four columns above; triggers and indexes on `tblBulkJob` checked; D1 answered |
| M1 | Column and procedures widened | Migration merged: `tblBulkJob.ClientCode` nvarchar(50) and the three procedure parameters |
| M2 | Routed Ops code | `HasMaxLength(50)`, C# parameter size, and the pre-save check with a plain message |
| M3 | Tested on staging | The test list above passes for a long code and a short code |
| M4 | Production | Released; one Cheetah customer with a long code imports without changing its code |
