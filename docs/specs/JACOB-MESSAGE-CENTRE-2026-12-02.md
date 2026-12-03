# Routed Operations Message Centre: text, email and DFRNT Voice calls to receivers

**Owner:** Jacob
**From:** George, 2 December 2026
**Status:** Built on branches, not reviewed. Nothing merged, no migration run, no real call placed.
**Repos touched:** routed-operations (page + API), dfrnt-voice (outbound receiver calls), dbmigrationsv2 (switch, table, procs)
**Branches (GitHub mirror, Deliver-Different-Testing):**
- routed-operations `feat/message-centre` (from GitLab develop `bf22383`)
- dfrnt-voice `feat/receiver-outbound-calls` (from GitLab develop `91f2ffc`)
- dbmigrationsv2 `feat/ro-message-centre` (from GitLab master `1e6ed35`)

## 1. Outcome

Under **Run the day** in Routed Operations there is a **Message Centre** page (`/route-viewer/messages`). Dispatch picks a delivery day, picks receivers (or everything in the current view), and sends them a text, an email and/or a phone call from DFRNT Voice, either now or at a time that suits (for example 6pm the evening before). Dispatch then sees, per receiver, whether each message was sent, any text replies, and for calls the result and the full transcript. Modelled on the DispatchTrack "Trigger Schedule Notifications" screen George shared.

## 2. What is built

### 2.1 Page (routed-operations)

- **Receivers tab:** the day's jobs (same query as Print Manager, `RVW_stpPrintJobsV2`, so NP and branch scope are unchanged). Columns: job, receiver, address, mobile/email, Text, Email and Call status, replies, overall status (Not contacted / Pending / Confirmed / Wants another time / Declined / No answer / Failed). Filter tabs: All, Not contacted, Pending, Replied, Confirmed, Needs attention. Search box.
- **Send dialog:** send to the selected jobs or every job in view. Channels are Text, Email and Call (DFRNT Voice); Call is greyed out when the tenant has no outbound calling. Template (Delivery today, Delivery tomorrow, Running late, Write my own), an optional delivery window ("between 9am and 1pm"), and a live preview for the first job. There's a character and text-count meter. Send now, or schedule with evening-before and morning-of presets. "Leave out jobs already confirmed or with a message waiting" is on by default.
- **Timeline panel:** click a job to see everything sent to that receiver, with replies under the text they answer. Calls show the result, what the receiver said, any delivery instructions, and the transcript. Dispatch can cancel anything not yet sent and set the outcome by hand.
- **Activity tab:** everything sent for the day, newest first.
- Menu entry, home page card, header crumb, Access Control switch `ro-message-centre`.

Files: `pages/route-viewer/MessageCentre.tsx`, `components/message-centre/*`, `lib/messageCentre.ts`, `services/messageCentreService.ts`, `API/Controllers/MessageCentreController.cs`, `Core/Application/Services/MessageCentre/*`, `Core/Domain/Despatch/RoMessageCentreNotification.cs`.

### 2.2 How each channel is sent

| Channel | Path | Scheduling |
|---|---|---|
| Text, Email | `RoMessageCentre_QueueMessage` writes a tenant **OutboxMessage** row (MessageType `ReceiverNotification`, SourceApp `RoutedOperations`) | Live tenant: Status 2 Scheduled at `ScheduledForUtc`; smppservice's release worker sends it. Tenant not Live: Status 1 Draft, Decision 1 Held, so the pre-live gate still applies |
| Call | Routed Operations books it on DFRNT Voice's new **outbound API** | DFRNT Voice's scheduler places it at the booked time |

Text replies: `RoMessageCentre_List` / `_Replies` match `tblSMPPIncoming` on the sender's number, normalised by `OutboundGate_NormaliseMobile`. The window runs from when the text was sent to the next Message Centre text to that number, at most 3 days; courier replies are excluded. A first reply of YES/Y/OK sets Confirmed, NO sets Wants another time, anything else Replied.

### 2.3 DFRNT Voice outbound receiver calls (dfrnt-voice)

IM had no way to ring a receiver and transcripts were never stored in the DB, so the call is placed by DFRNT Voice itself:

- `POST /api/outbound/tenants/{dfrntTenantId}/calls` (Bearer `DFRNT_VOICE_OUTBOUND_KEY`, server to server, outside the front door). The booking is saved at `<tenant>/outbound-calls/rc-....json`.
- A scheduler in the API pod (`DFRNT_VOICE_OUTBOUND_SCHEDULER=1`, the API Deployment has one replica) dispatches the worker at the booked time with `{"outbound": {"kind": "receiver_call", ...}}`.
- The worker (`run_receiver_call` in `agent.py`, prompt and rules in `receiver.py`) dials the tenant's `outbound_trunk_id` and says who is calling and when the delivery is coming. Tools: `confirm_delivery(instructions)`, `request_reschedule(preferred)`, `decline_delivery`, `request_callback`, `voicemail_reached` (leaves a short message with no address or goods) and `end_call`. It never changes the job. The result goes onto the booking, the transcript into the call log, and the summary to IM.
- `GET .../calls?ids=`, `GET .../calls/{id}` (with transcript), `POST .../calls/{id}/cancel`, `GET .../status`.
- A booking whose time passed by more than 30 minutes while the scheduler was down is failed, not rung late. A booking stuck in dialling for 15 minutes is failed.
- Deploy: `outbound_secret` added to `deploy/{staging,prod}/env.yaml`; `voice.yaml` passes it plus the scheduler flag to the API pod. A missing secret leaves the outbound API off; it doesn't crash the pod.

### 2.4 Migrations (dbmigrationsv2)

- `20261202140000_RoutedOpsMessageCentreSwitch`: `ro-message-centre` under `ro-route-viewer`. DF Admin visible; Tenant grantable but off; NP and Customer closed.
- `20261202140100_RoutedOpsMessageCentreTables`: `RoMessageCentreNotification` plus procs `RoMessageCentre_QueueMessage`, `_CancelMessage`, `_List` and `_Replies`; grants to InternetUser.

## 3. What is left

1. Build Routed Operations for real. George's Mac can't restore the GitLab NuGet packages, so the backend was only type-checked in a scratch project with stubs for AccessControl/AlertLabel.
2. Run both migrations on Urgent staging. Check `RoMessageCentre_List` against real `tblSMPPIncoming` rows; its `Created` is assumed tenant-local.
3. Confirm smppservice's release worker sends Status 2 Outbox rows for **Live** tenants, not only rows released from pre-live. The design depends on it.
4. DFRNT Voice config: create the `dfrnt-voice/staging/outbound` secret and set `outbound_trunk_id` for urgent (the LiveKit outbound trunk IM made for job offers; `IntMgrThreeCxAgentSettings.OutboundTrunkRef`).
5. Routed Operations env: `DfrntVoiceBaseUrl` (in-cluster, e.g. `http://dfrnt-voice-api.dfrnt-voice-88346396-staging.svc:8790`) and `DfrntVoiceOutboundKey`. Check that network policy lets the Routed Ops namespace reach the voice API service.
6. Place a real call to a test phone, end to end.

## 4. Tests and done-when

Already passing: dfrnt-voice 332 tests (26 new, `tests/test_receiver_calls.py`); Routed Ops `MessageCentreRulesTests` (35, xUnit); `lib/messageCentre.test.ts` (13); Playwright `tests/e2e/message-centre.spec.ts` (3, mocked API).

On Urgent staging:
1. Send a text now to a test mobile: it arrives, the job shows Sent, and a YES reply shows on the timeline and sets Confirmed within a minute.
2. Schedule a text and an email for 10 minutes ahead: they show Scheduled, then Sent at the time. Cancel a third one before it goes: it shows Cancelled and never arrives.
3. A tenant that isn't Live (staging = Demo): text shows "Held (pre-live)" and appears as a held draft in the Settings Outbox.
4. Call now to a test phone: answer it and say the time doesn't suit, Thursday please. The job shows Wants another time, the reason, and the transcript.
5. Call and let it ring out: No answer. Call to voicemail: a short message is left with no address, and the result is Voicemail.
6. Skip rule: re-sending to a confirmed job and a job with a scheduled message leaves both out and says why.
7. An NP session cannot open the page or call the API (403).
8. A receiver with no mobile or email: skipped for that channel with a reason.

## 5. Decisions

| # | Question | Answer | Status |
|---|----------|--------|--------|
| D1 | Who places receiver calls: DFRNT Voice outbound API (built) or an IM sweep like job offers? | DFRNT Voice, per George 2 Dec ("we make it able to do outbound calls") | Decided |
| D2 | Transcripts | Kept in DFRNT Voice's call log (S3), read through the outbound API. Not copied into the tenant DB | Proposed, Jacob confirm |
| D3 | Linking text replies | By number from send until the next text to the same number, max 3 days | Proposed |
| D4 | Email replies | Not captured in v1; dispatch sets the outcome by hand | Proposed |
| D5 | Delivery window | One typed value per send, for every selected job. Per-job windows need a field the Print Manager query doesn't return | Proposed, follow-up |
| D6 | Who sees it at first | DF Admin only, Tenant off until signed off | Proposed, Steve confirm |
| D7 | Scheduler runs on the voice API pod (1 replica) | Fine while it stays at 1; move to its own Deployment if the API scales | Proposed |

## 6. Milestones

| # | Milestone | Done when |
|---|-----------|-----------|
| M0 | Review and build (Thu 3 Dec) | All three branches read; Routed Ops builds and its xUnit + vitest suites pass on Jacob's machine; D2 to D7 answered or corrected in Slack |
| M1 | Staging set up (Fri 4 Dec) | Both migrations on Urgent staging; voice outbound secret + `outbound_trunk_id` set; Routed Ops env vars set; voice `GET .../status` says enabled from inside the Routed Ops pod; smppservice behaviour for Live Status 2 rows confirmed (section 3.3) |
| M2 | Texts and emails on staging (Tue 8 Dec) | Tests 1, 2, 3, 6, 7 and 8 pass |
| M3 | Calls on staging (Wed 9 Dec) | Tests 4 and 5 pass on a real phone; the transcript shows on the timeline |
| M4 | Merged and signed off (Fri 11 Dec) | MRs reviewed and merged to develop/master in all three repos (migrations first); George and Steve sign off on staging |
| M5 | Released (Tue 15 Dec) | Production: migrations on every tenant, voice deploy with prod secret, Routed Ops env set; switch on for DF Admin; release notes; first tenant opened in Access Control |
