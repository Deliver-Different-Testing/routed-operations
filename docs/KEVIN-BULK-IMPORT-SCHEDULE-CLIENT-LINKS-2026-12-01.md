# Bulk import: only offer the schedules a client is linked to

**For:** Kevin · **From:** Steve · **Date:** 1 Dec 2026 · **Priority:** Cheetah CRITICAL (go-live week)
**Repo:** routed-operations · **Baseline:** gitlab/develop `76d94ed` (master `d187693` has the same code)
**Related:** `docs/us-bulk-import-rating-2026-11-30` (US rating + no staff ID). Ship both together if you can.

## The problem

Cheetah's EFW customer opened the Bulk Import wizard and was offered Hub Group's schedules ("Hub Group Mon Residential", "Hub Group Mon Builder", ...). In the Schedules screen those 10 schedules are linked to Hub Group only (`tblScheduleClient`). If a dispatcher picks one, EFW's jobs book as Hub Group's Appliance Stop service and price.

**Cause:** `Core/Application/Services/BulkImport/BookableSchedules.cs` (`LoadAsync`, lines ~44-46) still filters on the legacy day-row column:

```csharp
.Where(s => !s.ClientId.HasValue || s.ClientId == clientId)
```

Every schedule built in Schedules NEW leaves `tblBulkRunSchedule.ClientId` NULL and records its clients in `tblScheduleClient` instead. So `!s.ClientId.HasValue` is true for all of them, and **every client sees every new schedule**. The junction is never read.

Callers that inherit the bug (all three go through `LoadAsync`, so one fix covers them):
- `ClientService.cs:233`: `GetSettings` → wizard schedule picker.
- `ClientService.cs:302`: schedule match for book date / speed / depot (auto-pick).
- `AddressService.cs:622`: depot ranking (#1017).

## The rule to apply

Use the same resolution rule as `ScheduleService` (header comment, Kevin 2026-09-08):

> A client's schedules are the live headers it has a link row for. If it has none, its schedules are the live headers with IsDefault = 1.

In `BookableSchedules.LoadAsync(context, clientId)`:

1. `linkedIds` = `ScheduleClients.Where(sc => sc.ClientId == clientId).Select(sc => sc.ScheduleId)`.
2. Candidate headers:
   - if `linkedIds` is not empty → headers in `linkedIds`;
   - else → headers with `IsDefault == true`.
3. Day rows = `TblBulkRunSchedules` where `ScheduleId` is in the candidate headers, **plus** legacy rows with `ClientId == clientId` (pre-header per-client groups, so nothing old disappears).
4. Drop header-less day rows with `ClientId == NULL`. Today they are "bookable by everyone", which is the same leak. **M0: count them per tenant first**; if any tenant really depends on them, tell Steve before removing.
5. Keep everything after that unchanged: retired headers out, `COALESCE(override.IsActive, header.IsActive)`, client WeekDays mask.

Don't copy the rule a third time if you can avoid it. Add one helper (for example `ScheduleClientResolver.ScheduleIdsForClientAsync(ctx, clientId)`) and use it from both `ScheduleService` and `BookableSchedules`, or point `BookableSchedules` at `fnScheduleForClient` if it already applies the junction. Your call; say which in M1.

## What the user sees after the fix

| Cheetah client | Before | After |
|---|---|---|
| Hub Group (84) | Hub Group schedules 1-10 + CAPS Route 4 | Hub Group schedules 1-10 only |
| EFW (86) | Hub Group 1-10 + CAPS Route 4 | Default schedules only. Today there are none, so the picker shows the empty-state message |
| CAPS / Tempo | everything | CAPS Route 4 only |

**Empty state:** when a client has no linked and no default schedules, the wizard must say so plainly. For example: "No schedules are set up for EFW. Link one in Schedules, or book as one-off jobs." Don't fall back to showing every schedule. Steve is setting up a default KC schedule separately (Settings data, not code).

## Milestones

- **M0:** confirm the cause against Cheetah prod (EFW import offers schedules 1-10). Count header-less `ClientId NULL` day rows and header rows with `IsDefault = 1` per tenant (Cheetah, OTG, Urgent, Crisis). Post the counts.
- **M1:** `BookableSchedules.LoadAsync` uses `tblScheduleClient` with the default fallback, through a shared helper. Retired, inactive and WeekDays rules are unchanged.
- **M2:** wizard empty state when a client has no schedules (no fallback to all).
- **M3:** tests in `tests/RoutedOperations.Tests`:
  - linked client gets only its linked schedules;
  - unlinked client gets defaults only;
  - unlinked client with no defaults gets an empty list;
  - legacy `ClientId` row still returned for its own client and not for others;
  - override inactive / WeekDays still filter.
- **M4:** check on Cheetah after deploy. EFW's wizard shows no Hub Group schedules, and Hub Group's import still auto-picks "Hub Group Wed Residential" for a Wed book date.
- **M5:** merged develop→master and deployed to cheetah-production, with Steve's yes (same window as the US rating fix).

## Out of scope

- Creating Cheetah's default / EFW schedules (Steve, in Schedules).
- Booking page and API schedule pickers. If they have the same legacy filter, list them in M0 and we'll spec them separately.
