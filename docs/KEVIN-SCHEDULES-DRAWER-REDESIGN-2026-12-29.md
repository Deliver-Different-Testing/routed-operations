# Schedules NEW: the drawer redesign (UI only)

**For:** Kevin (this was Jacob's, reassigned 29 Dec while he is on leave)
**Date:** 29 December 2026
**Mock (click-through, placeholder data):**
https://deliver-different-testing.github.io/schedules-drawer-mock/
**Baselines read for this spec:** routed-operations `gitlab/develop` 84aea7e (24 Dec),
`gitlab/master` 0001f7e (23 Dec), dbmigrationsv2 `gitlab/master` 4d3ad0d (24 Dec). Every file, line
number and claim below was read on those refs today, not carried over from the mock's own notes.
**Standard:** Marcus's DFRNT Usability Rules (Google Doc `1hiPEYyrO-bvQfLtbtqp6wuUnGhV2yWzED0JnhDAg1_I`,
7 Dec). The mock was audited against all 22 on 8 Dec and made compliant, so this spec is a build list,
not a compliance to-do list.

**Revision 2, 30 December 2026.** Rev 1 was purely the interface and told you to stop if the build
needed a column. You stopped on two of them at M0 and you were right to. Steve's answers: the audit
columns come **into** this spec (Part F, new, M10 and M11), and the Active flag on zone groups stays
**out** and gets its own card. D3 is settled, the label is **Schedule Bundles**. Rev 1 also had the leg
maximum, the Roster tab and the reach of the blur wrong; all three are corrected below from your
29 Dec read of `develop`.

**Everything here is the interface, with one exception.** It changes no price, no procedure and no
booking behaviour, and the only stored fields it adds are the audit columns in Part F, which record
who changed a row and when and are read by nothing else. Where this spec names a figure or a rule,
that is to say what the screen must keep doing, not to change it. Anything that would alter what a
client is charged or when a job goes live belongs to one of the two specs already on your board, not
to this one.

---

## What has changed under the mock since it was drawn

The mock was built 19 Nov to 9 Dec. You then shipped a large part of what it was arguing for, so some
of it is now a picture of the past. Read this before the mock.

**Shipped (your `63fe50b`, 10 Dec, plus `75991e1`, 11 Dec, from the 9 Dec spec, card 8/10 and In
review):**

- The tab strip is now exactly Marcus's: `Schedules | Schedule Bundles | Zone groups | Pricing |
  Linehaul` (`SchedulesNew.tsx:72`). Linehaul is a top-level tab, not a sub-view of Pricing.
- The Linehaul grid is honest: one **Default price** column per run (`LinehaulTab.tsx:252`), named
  speed columns only where a speed is priced, no "Any speed".
- The leg's Amount is read-only **only where a Linehaul tab row prices that leg**
  (`ChainBuilder.tsx:1004-1035`, `readOnly={fromTab}`), with `LinehaulTabLink` going through to
  `?tab=linehaul&run=&client=`. Where no tab row prices it, the leg's own Amount is still typed on the
  schedule, and by D5 of that spec it stays that way.
- Zone groups has two sub-views, `groups` and `zones` (`SchedulesNew.tsx:82`). The Depots sub-view and
  the per-client depot limit editor are deleted; the table held no rows on any tenant.
- The sub-view switcher bug is fixed on all three pages (the `hidden` attribute, not the class).

**Also shipped, from your other spec:** `e84ea63` (23 Dec) labels the day times as the delivery window
and accepts a collection time before it (UC #1149).

**The stack moved:** `96df5ef` (17 Dec) took the client to **React 19.3 and Mantine 9.9** (TypeScript
7, Vite 8). Build the drawer on Mantine 9's `Drawer`, not on anything the mock does with raw CSS.

**What that means for the mock, concretely:**

1. **Drop `#/rates`.** The mock puts rates on a Settings page, "Settings > Rates & Pricing > Schedule
   rates". That is superseded: rates live on the **Pricing** and **Linehaul** tabs inside Schedules
   NEW, and they are built. Do not move them.
2. **Ignore the mock's client-led rate cards.** On 8 Dec the mock was rebuilt so one card per client
   holds one price per run and speed (`58be006`). What shipped is run-led with a client picker, which
   is Marcus's design and came later. This spec does not reopen it. See **D2**.
3. **The zone group drawer in the mock still shows a Depot limits tab.** It is gone from the product.
   Build the drawer with four tabs, not five.
4. **Do not touch the day card.** The collection and delivery fields are mid-flight under
   `docs/KEVIN-OPERATING-DAYS-COLLECTION-DELIVERY-2026-12-22.md` (M2 to M9 still open). The drawer
   must carry the day card across unchanged and not fight that branch. Expect a merge in
   `ScheduleDetailModal.tsx` and take their version of the day card every time.

Nothing in dbmigrationsv2 since 9 Dec touches linehaul pricing, so the per-schedule prices are still
there, reading as each schedule's default exactly as D5 said they would.

---

## Part A. The panel becomes a drawer

Today every panel in Schedules NEW is a centred Mantine `Modal`:

| Component | Lines |
|---|---|
| `components/schedules-new/ScheduleDetailModal.tsx` | 3,536 |
| `components/schedules-new/NewScheduleModal.tsx` | 917 |
| `components/schedules-new/BundleModal.tsx` | 515 |
| `components/schedules-new/AttachClientsModal.tsx` | 213 |
| `components/schedules-new/CopyScheduleModal.tsx` | 149 |
| `components/territory/PostcodeGroupDetailModal.tsx` | `size="4xl"`, tabs already typed `DrawerTab` |

### A1. The drawer shell

One shared shell, used by every panel in this spec. There is already a drawer in the product to follow
(`components/polygon/ZonesDrawer.tsx`, `pages/PolygonBuilder.tsx`), so match it rather than inventing
a second pattern.

- Slides in from the **right**.
- **Two-thirds of the viewport is the default width, not the limit** (Steve, 8 Dec, settling rule 20
  against the original "two-thirds drawer" instruction).
- A **drag handle on the inner edge**. Width persists per panel across reloads. **Double-click the
  handle resets** to two-thirds. Clamp the width so the handle stays reachable (the mock keeps 12px).
- The list behind stays readable.

The mock's `src/rules.tsx` has this working as `useDrawerWidth` and `DrawerHandle`; the behaviour, not
the code, is what to copy.

### A2. No blur (a real bug today, fix it first)

`src/styles/mantineTheme.ts:324`:

```ts
Drawer: { defaultProps: { overlayProps: { backgroundOpacity: 0.35, blur: 3 } } },
```

That breaks the standing rule from 2 Dec: a drawer never blurs the list it slides over. Light tint
only, no `blur`. It is one line, it is theme-wide, and fixing it also fixes `ZonesDrawer` and the
Polygon Builder drawer, which inherit it today. Centre modals that remain (confirmations) may keep a
darker dim, still no blur.

Your 29 Dec read narrowed what it touches today: the setting is real, but the only thing currently
picking it up is the phone menu, because `ZonesDrawer` is hand-built and sets no blur of its own. It
still goes first, because every drawer this spec adds would inherit it.

**Done when:** no `blur` on any Drawer overlay anywhere in the client, and the list is legible behind
an open drawer.

### A3. One discard guard (rule 13)

Rule 13 is the one every new panel fails. **Esc, the X, a backdrop click, the side menu and the
browser Back button must all ask the same question**, "Discard unsaved changes?", and only when
something is actually dirty.

Two traps the mock hit and you will hit:

- A global Escape handler higher up the tree will close the drawer before it can ask. The mock had to
  remove `App`'s. Check `AppLayout.tsx` for the same thing.
- The side menu must sit **behind** the scrim, or it navigates away without asking.

**Done when:** all five routes out of a dirty drawer ask once, a clean drawer closes silently, and
there is a test per route.

---

## Part B. One list pattern (rules 5 to 10)

Four lists go through one component: **Schedules, Schedule Bundles, Zone groups, Recurring routes**.
The mock's `ListPage` is the shape.

Each of them ships with:

- a search box that takes a wildcard (`*`);
- filters for **Active / Client / Speed / Depot** as the list has them, with **Active the default
  view** (rule 8). **Zone groups are the exception**: they have no active or inactive setting, so that
  list gets the search plus Client and Depot and no Active filter at all. Whether a zone group should
  be deactivatable is a real question and it has its own card, raised 30 Dec; nothing in this spec
  waits on it;
- filters and search that **survive a reload** and are shareable, i.e. in the URL. The tab already
  round-trips `?tab=`, and spec A6 of 9 Dec added `run=` and `client=`; extend that rather than adding
  a second mechanism;
- an empty state and a loading skeleton (both already exist from `30bb134`, 4 Dec, reuse them);
- the Active toggle on the row, not buried in the panel.

**Done when:** all four lists are the same component, Active is the default view on each, and a
reload or a pasted link lands on the same filtered list.

---

## Part C. The schedule drawer

This is the 3,536-line one and the whole point of the exercise. Layout is Dane's, which Steve chose on
20 Nov ("keep the drawer, take Dane's layout").

Top to bottom:

1. **The route picture first.** This already exists and is better than the mock's: `92bfe40` (18 Dec)
   added it to the schedule editor with flight versus road from the linehaul run Mode, and `50e49a8`
   keeps the per-user switch in `StaffPreference`. Keep it, put it at the top.
2. **An editable header:** name, display fields, booking mode. Not a read-only title with an Edit
   button somewhere else.
3. **Compact operating days.** Carry the day card over **exactly as the operating-days branch leaves
   it** (see the warning above).
4. **Tabs:** Route schedule / Clients / Coverage / More settings.
5. Recurring routes **nested inside their leg**, not as a separate section.
6. A leg **opens in place** with an editor for that leg type. **Up to 9 legs**, vertical, no sideways
   scroll. Rev 1 said 7, which was wrong: on Medical production `Reno to Aliso Viejo` has 9 legs and
   `Sacramento to Aliso Viejo` has 8, counting collection, depot and delivery. Build and test to 9.
7. **Audit** (created, created by, modified, modified by) on every panel, rule 14. The fields to show
   it with do not exist yet; Part F adds them.

Three things on the legs that are behaviour, so keep them exactly as they are:

- The linehaul Amount box: read-only with the tab link where a Linehaul tab row prices the leg,
  typable where none does, and the "price varies by speed or client" empty state
  (`ChainBuilder.tsx:1013-1016`). Do not simplify this into one state.
- Speed per leg. **Tote scanning**, corrected by your 29 Dec read: the switch exists only on
  final-mile recurring routes, so show it on the **delivery leg**, still saving to the route. There is
  nothing to move for the collection leg, so do not add one there. This is a UI move only.
- **The roster.** The schedule does still carry a `Roster` tab today. It only shows information and
  links, so remove the tab and show the recurring route, with its roster link, inside the leg. The
  roster itself stays on the recurring route.

**Done when:** a 9-leg schedule opens in a drawer, every field saves what it saved before, and
`ScheduleDetailModal`'s tests pass unchanged except where this spec names a change.

---

## Part D. The other panels

- **New schedule** (`NewScheduleModal`, 917 lines) and **Copy schedule** become drawers with the same
  shell and guard. `f39e2a6` (21 Dec) fixed the edit modal switching Book immediately on legacy
  schedules; do not regress it.
- **Bundle** becomes a drawer. The name on screen is **Schedule groups** per Dane and Steve, 20 Nov;
  the tab keeps its live label until Marcus says otherwise. See **D3**.
- **Attach clients** becomes a drawer, and its picker follows rules 3, 4 and 21: multi-select, a
  group picker for client groups, "all except" where it reads better than 40 ticks.
- **Zone group** (`PostcodeGroupDetailModal`) becomes a drawer with **four** tabs: Zones, Schedules
  using this group, Map, Polygons. It is already typed `DrawerTab` internally, so this is mostly the
  shell. The Pricing tab was removed from it on 20 Nov (all pricing in the pricing section) and Depot
  limits is deleted; do not bring either back.

---

## Part F. Modified and modified by (the only stored change)

Rule 14 wants every panel to say who made a row and who last changed it. Nothing in Schedules NEW
stores that today, which is what you found at M0: schedules and bundles carry a date that only moves
for two of their settings, zone groups store neither a creator nor a changer, and on all 1,531 live
schedules on Urgent production the stored name is a system name rather than a person. Showing those
fields as they stand would be worse than showing nothing, because a date that moves for two settings
out of twenty reads as a full history.

Steve's answer on 30 Dec is to add the columns here rather than defer them, so the drawers ship with a
real history instead of a placeholder. This is the one part of this spec that touches the database.

**F1. The columns.** In dbmigrationsv2, add `ModifiedBy` (user id, nullable) and `ModifiedDate`
(nullable) to the schedule, schedule bundle and zone group tables, and `CreatedBy` / `CreatedDate`
to any of the three that has no equivalent today. Nullable, no default, so existing rows stay honestly
empty.

**F2. Grants.** Run the grants check for every app that writes those tables before calling the
migration done. A new column on an existing table does not need a fresh GRANT, but the check is cheap
and the rule stands.

**F3. Stamping.** Every save path that writes one of those rows sets `ModifiedBy` to the signed-in
user and `ModifiedDate` to now: the drawers in this spec, and any other writer, including the schedule
save, the bundle save, the zone group save, and the copy and attach-clients paths where they write the
row itself rather than a child. A save that cannot identify the user leaves both columns alone rather
than writing a system name, which is the fault being fixed.

**F4. What the screen shows.** The list row and the drawer header show "Changed by X" with the date
when `ModifiedBy` is set, and **nothing at all** when it is not. Do not fall back to the created date,
do not fall back to a system name, do not write "Unknown". An empty history on a migrated row is the
truth. Recurring routes already carry all four fields, so they show all four from the start.

**F5. No backfill.** Nothing is invented for the 1,382 of 1,531 schedules whose only date is their
migration date. Those rows start empty and fill the first time a person saves them.

**Done when:** the migration is applied on staging, a save by a signed-in user stamps both columns, a
row that has never been saved since shows no history rather than a system name, and the recurring
route panel shows all four fields.

---

## Part E. What this spec does not change

- **Any price, or where a price lives.** The Pricing and Linehaul tabs stay where they shipped.
- **The day card, collection window and go-live time** - that is the 22 Dec operating-days spec.
- **Zone groups off depots (M8 of the 9 Dec spec)** and the `PostcodeGroupId` backfill.
- **Whether a zone group can be made inactive.** It cannot today, nobody has asked for it, and it has
  its own card as of 30 Dec. Part B leaves Active off that one list and does not wait for it.
- The pricing model questions from the 27 Nov linehaul spec.
- Server-side paging (rule 9) is a build decision and is listed there, not here.

---

## Milestones

| # | Milestone | Done when |
|---|---|---|
| M0 | Scope agreed | This spec read against `develop` as it then stands, D1 to D3 answered, and the merge order with the operating-days branch agreed with whoever is on it |
| M1 | Drawer shell | Right-hand Mantine 9 Drawer, two-thirds default, drag handle, width persisted per panel, double-click resets, clamped so the handle stays reachable |
| M2 | No blur | `mantineTheme.ts:324` has no `blur`, light tint only; checked on the schedule drawer, ZonesDrawer and Polygon Builder |
| M3 | Discard guard | Esc, X, backdrop, side menu and browser Back all ask once on a dirty panel and never on a clean one, with a test per route |
| M4 | Schedule drawer | `ScheduleDetailModal` renders in the drawer with Dane's layout (route picture, editable header, compact days, four tabs, legs in place); every existing test passes, which means the 15 of 106 browser tests that already fail on `develop` (found 29 Dec, twice over) are repaired first |
| M5 | The other panels | New schedule, Copy, Attach clients, Bundle and Zone group are drawers on the same shell and guard; zone group has four tabs |
| M6 | One list | Schedules, Bundles, Zone groups and Recurring routes go through one list component with search, filters, Active default and empty/loading states |
| M7 | Filters survive | Search and filters are in the URL, survive a reload, and a pasted link reproduces the list |
| M8 | Rules pass | The 22 usability rules are walked page by page and the result written down; the rules block is pasted into `routed-operations` CLAUDE.md, which has never been done |
| M9 | Sign-off | Marcus and Steve open a 9-leg schedule, resize the drawer, close it dirty and clean, and agree it is the same product with a better shape |
| M10 | Audit columns | `ModifiedBy` / `ModifiedDate`, and `CreatedBy` / `CreatedDate` where missing, exist on schedules, bundles and zone groups on staging, nullable, grants checked, nothing backfilled |
| M11 | History on screen | Every save path stamps the signed-in user; list row and drawer header show the changer and date where set and nothing where not; recurring routes show all four fields |

---

## Decisions

**D1 (answered 29 Dec: in place). Convert `ScheduleDetailModal` in place, or split it first?**
Kevin agreed with the recommendation: move the panel into the drawer as it is and split the file
later. The merge order follows from it, below.
It is 3,536 lines and the operating-days branch is editing it now. Recommendation: swap the shell in
place first (M4) and leave the split until that branch has landed, so there is one merge, not a
rewrite against a moving file. If you would rather split first, say so at M0 and the order changes.

**D2 (Marcus, not in this build). Is the Linehaul grid run-led or client-led?**
The mock was rebuilt client-led on 8 Dec after Steve's "the price belongs to the client, not the
schedule", with one rate card per client and a Standard card fallback. What shipped on 10 Dec is
run-led with a client picker, which is Marcus's design and came after. **This spec builds neither** -
it is UI only and the grid stays as it shipped. Flagged so nobody reads the mock as the instruction.

**D3 (answered 30 Dec: Schedule Bundles). "Schedule Bundles" or "Schedule groups"?**
Dane and Steve agreed "Schedule groups" on 20 Nov and the live tab said "Schedule Bundles". Steve has
settled it on 30 Dec: it stays **Schedule Bundles**, everywhere, in the tab and in this spec. No
rename to do.

**Merge order (agreed 29 Dec, Kevin holds both branches).** The drawer shell, the blur fix and the
discard guard go first, because they touch none of the operating-days files. The day card merges next,
then the schedule drawer, then the other panels and the shared list on top of it.

---

## Not in this spec

- The pricing model, in any form (see Part E and D2).
- The collection window and go-live time (22 Dec spec).
- Anything that changes a stored value **other than the audit columns in Part F**. If this build needs
  any other column, it has gone out of scope - stop and say so, exactly as you did at M0.
- The Active flag on zone groups (own card, 30 Dec).
