# Long customer codes fail outside bulk import: cut to 5 the same way everywhere

**For:** Kevin
**From:** Steve
**Date:** 16 December 2026
**Priority:** Normal. Start after the two bulk import cards of the same date, unless a customer hits it first.
**Baseline:** dbmigrationsv2 `master` at `50b0586` (Kevin's scan, 16 Dec 2026). Use the latest procedure bodies on master at build time.
**Source:** Kevin's M0 inventory for the client code length card (`M0_full_inventory.md`, `M0_part2.md`, `inventory_appendix.md`, posted in Slack 16 Dec).

## What is wrong

A customer code can be up to 50 characters (`tucClient.ucclCode`). The job table holds 5 (`tucJob.ucjbClientCode`, `varchar(5)`), and that stays at 5 (decided 16 Dec).

Most procedures hold the code in a 5-character variable, so a long code is cut to 5 and the job is created. 14 procedures hold it in a 10, 15, 20 or 50 character variable and then insert it into a 5-character column. For a code over 5 characters those fail with SQL error 2628.

Kevin reproduced one: `DD_stpJob_CreateReturnParent` with a 9-character code fails at the `tucJob` insert on both NZ and US. The same call with a 5-character code works.

Nobody has reported it because customers with long codes have almost no jobs yet (Cheetah 1 job, Urgent 0, Medical 0). That changes as Cheetah's 12 long-code customers start booking.

## The procedures

Fail today for a long code (from Kevin's scan, same on NZ and US):

| Procedure | Variable | Writes to | What the user is doing |
|---|---|---|---|
| `DD_stpJob_CreateReturnParent` | nvarchar(10) | `tucJob` | creating a return (reproduced) |
| `DD_stpJob_AddStop_InsertJob` | nvarchar(10) | `tucJob` | adding a stop |
| `DD_stpJob_NationWideFlight_InsertParts` | nvarchar(10) | `tucJob` | flight job parts |
| `NP_stpJob_NationWideFlight_InsertParts` | nvarchar(10) | `tucJob` | flight job parts |
| `UTL_stpJob_NationWide_PickupJobInsert` | 10 | `tucJob` | nationwide pickup leg |
| `UTL_stpJob_NationWide_HamiltonDeliveryJob_Insert` | 20 | `tucJob` | nationwide delivery leg |
| `WS_stpBulkScheduleJob_Insert` | nvarchar(15) | `tblBulkJob` | scheduled bulk job |
| `DD_stpBulkScheduleJob_Insert` | nvarchar(15) | `tblBulkJob` | scheduled bulk job |
| `WS_stpBulkScheduleJob_InsertChildJobs` | nvarchar(15) | `tucJob` and `tblBulkJob` | scheduled bulk child jobs |
| `DD_stpBulkScheduleJob_InsertChildJobs` | nvarchar(15) | `tucJob` and `tblBulkJob` | scheduled bulk child jobs |
| `uspPrebookOneOff` | from `ucbkClientCode` (50) | `tucJob` | prebook pushed to live |
| `uspPrebookRoutine` | from `ucbkClientCode` (50) | `tucJob` | prebook pushed to live |
| `UTL_stpJobBooking_InsertJob` | from `ucbkClientCode` (50) | `tucJob` | prebook pushed to live |
| `DES_qryMobileAd` | varchar(50) | `tucJob` | to confirm |

To confirm by hand (the scan could not tell where the value comes from): `UTL_stpJob_CreateReturnFromSingle`, `sp_InterCourierCharges`, `RVW_stpDirectRedeliverJob`, `RVW_stpMoveJobsBackToRunBuilder`, `RVW_stpReturnToBaseJob`.

The four `tblBulkJob` writers stop failing once the bulk import card widens `tblBulkJob.ClientCode` to 50. Their `tucJob` inserts still need the cut.

## The fix

One migration. Every write of a customer code into a 5-character column uses `LEFT(code, 5)`.

1. In each procedure above, wrap the value in `LEFT(..., 5)` at the `tucJob` insert (and the `tucJobArchive` insert, if any). Do not narrow the variables: some also feed `tblBulkJob` and `tucJobBooking`, which hold 50.
2. Check the five "to confirm" procedures and add them if they have the same pattern.
3. For the scheduled bulk procedures and the `tblBulkJob_Insert` trigger, widen the `nvarchar(15)` variables to 50, so a 16-character code (Medical has two) is not cut to 15 in `tblBulkJob` and the run name.
4. Full procedure bodies from master at build time, as usual. No table changes.

Out of scope: widening `tucJob.ucjbClientCode`. Kevin counted 58 write statements, 74 modules, about 35 triggers and the Scan indexes. That is its own project.

## Decisions for Steve

- **D1. Two customers that cut to the same 5 characters.** Medical has one such pair of active customers. Everything that finds the customer by ClientID is fine. Anything that matches a job to a customer by code (`Zeus_qryJobForIdAndDate`, scan lookups) cannot tell them apart. My recommendation: accept it for this card, list every place that matches by code in M0, and decide after that whether Medical renames one of the two codes.
- **D2. Should Settings warn on codes over 5 characters?** The code shows cut off on jobs. Settings is Jacob's area. Not part of this card unless Steve says so.

## How to test

On staging, NZ and US, with a test customer whose code is 9 characters, and again with a 5-character code:

- [ ] Create a return from a job. It is created on the right customer; the job shows the first 5 characters.
- [ ] Add a stop to a job.
- [ ] A scheduled bulk job and its child jobs are created.
- [ ] A prebooked job is pushed to live.
- [ ] A nationwide and a flight job are created (NZ).
- [ ] With a 16-character code, the scheduled bulk job stores the full code in `tblBulkJob`.
- [ ] Every case behaves exactly as before for the 5-character code.

## Milestones

| # | Milestone | Done when |
|---|---|---|
| M0 | List confirmed | The five "to confirm" procedures checked; final list of procedures agreed; places that match a job to a customer by code listed; D1 answered |
| M1 | Migration | One migration merged: `LEFT(code, 5)` at every `tucJob` insert in the listed procedures; the 15-character variables widened to 50 |
| M2 | Tested on staging | The test list above passes on NZ and US for a long code and a short code |
| M3 | Production | Released to all tenants; create return works for one Cheetah customer with a long code |
