// Message Centre (Run the day): text, email or ring the receivers of a day's
// deliveries, now or at a time that suits, and see what came back.
//
//   Text / email -> dbo.RoMessageCentre_QueueMessage -> tenant Outbox
//                   (Status 2 Scheduled at the chosen time; smppservice's
//                   release worker sends it. A tenant that isn't Live gets a
//                   held Draft instead, so the pre-live gate still applies.)
//   Call         -> DFRNT Voice outbound API (books it, places it at the
//                   time, keeps the result and transcript).
//   Replies      -> dbo.RoMessageCentre_List / _Replies match inbound texts
//                   (tblSMPPIncoming) on the receiver's number.
//
// Jobs come from the Print Manager query (RVW_stpPrintJobsV2), so network
// partner and branch scope are the ones Print Manager already applies, and
// receiver numbers are always read server side, never taken from the browser.
using System.Data;
using Microsoft.AspNetCore.Http;
using Microsoft.Data.SqlClient;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using RoutedOperations.Core.Application.Dtos.MessageCentre;
using RoutedOperations.Core.Application.Dtos.RouteViewer;
using RoutedOperations.Core.Application.Services.Branches;
using RoutedOperations.Core.Application.Services.RouteViewer;
using RoutedOperations.Core.Domain;
using RoutedOperations.Core.Domain.Despatch;

namespace RoutedOperations.Core.Application.Services.MessageCentre;

public class MessageCentreService(
    IDbContextFactory<DynamicDespatchDbContext> contextFactory,
    RouteViewerJobService jobService,
    DfrntVoiceClient voice,
    IBranchScopeGuard branchGuard,
    IHttpContextAccessor httpContextAccessor,
    ILogger<MessageCentreService> logger) : BaseService(contextFactory)
{
    // A call's state is read back from DFRNT Voice at most this often per row.
    private static readonly TimeSpan CallRefresh = TimeSpan.FromSeconds(30);
    private const int MaxJobsPerSend = 500;

    private string? Claim(string type) =>
        httpContextAccessor.HttpContext?.User.Claims.FirstOrDefault(c => c.Type == type)?.Value;

    private string TenantId => Claim("CurrentTenantID") ?? "";

    private string UserName
    {
        get
        {
            var name = string.Join(" ", new[] { Claim("FirstName"), Claim("Surname") }
                .Where(s => !string.IsNullOrWhiteSpace(s)));
            return string.IsNullOrWhiteSpace(name)
                ? httpContextAccessor.HttpContext?.User.Identity?.Name ?? "unknown"
                : name;
        }
    }

    public async Task<MessageCentreCapabilitiesDto> GetCapabilitiesAsync() =>
        new() { CallsEnabled = await voice.IsEnabledAsync(TenantId) };

    public IReadOnlyList<MessageTemplateDto> GetTemplates() => MessageCentreRules.Templates;

    // -----------------------------------------------------------------
    // Reads
    // -----------------------------------------------------------------

    /// <summary>The day's jobs with each channel's latest state.</summary>
    public async Task<List<MessageCentreJobDto>> GetJobsAsync(MessageCentreJobsQuery query)
    {
        if (query.Date == null) throw new ArgumentException("Pick a date.");
        var jobs = await LoadJobsAsync(query);
        var rows = await ListAsync(query.Date.Value.Date, null);
        var byJob = rows.ToLookup(r => Key(r.BulkJobId ?? 0, r.JobId ?? 0));

        return jobs.Select(j =>
        {
            var mine = byJob[Key(j.BulkJobId, j.JobId)].ToList();
            return new MessageCentreJobDto
            {
                JobId = j.JobId,
                BulkJobId = j.BulkJobId,
                JobNumber = j.JobNumber,
                ClientId = j.ClientId,
                ClientCode = j.ClientCode,
                ReceiverName = j.DeliverToContact,
                Company = j.ToCompany,
                Address = j.ToAddress,
                Suburb = j.ToSuburb,
                Mobile = j.DeliverToPhone ?? j.ProofOfDeliveryMobile,
                Email = j.TrackingEmail ?? j.ProofOfDeliveryEmail,
                ReadyTime = j.ReadyTime,
                DeliveryDate = j.BookDate,
                Sms = Latest(mine, MessageCentreRules.Sms),
                EmailState = Latest(mine, MessageCentreRules.Email),
                Call = Latest(mine, MessageCentreRules.Call),
                Outcome = MessageCentreRules.JobOutcome(mine.Select(m => (m.Outcome, m.CreatedUtc))),
                ReplyCount = mine.Sum(m => m.ReplyCount),
                Pending = mine.Any(m => MessageCentreRules.IsPending(m.Status)),
            };
        }).ToList();
    }

    private static ChannelStateDto? Latest(List<NotificationRowDto> rows, string channel)
    {
        var r = rows.Where(x => x.Channel == channel).OrderByDescending(x => x.CreatedUtc).FirstOrDefault();
        return r == null ? null : new ChannelStateDto { Status = r.Status, At = r.SentAtUtc ?? r.ScheduledForUtc };
    }

    /// <summary>Every notification for a delivery day, newest first.</summary>
    public Task<List<NotificationRowDto>> GetNotificationsAsync(DateTime date) => ListAsync(date.Date, null);

    /// <summary>One notification with its replies, or its call result and transcript.</summary>
    public async Task<NotificationDetailDto?> GetNotificationAsync(long id)
    {
        var raw = (await QueryListAsync(null, id)).FirstOrDefault();
        if (raw == null) return null;
        return await DetailAsync(raw);
    }

    /// <summary>Everything sent to one job's receiver, oldest first (the job's timeline).</summary>
    public async Task<List<NotificationDetailDto>> GetJobNotificationsAsync(int jobId, int bulkJobId, DateTime date)
    {
        var raws = (await QueryListAsync(date.Date, null))
            .Where(r => (r.BulkJobId ?? 0) == bulkJobId && (r.JobId ?? 0) == jobId)
            .OrderBy(r => r.ScheduledForUtc)
            .ToList();
        var list = new List<NotificationDetailDto>();
        foreach (var r in raws) list.Add(await DetailAsync(r));
        return list;
    }

    private async Task<NotificationDetailDto> DetailAsync(RawNotification raw)
    {
        await RefreshCallsAsync(new[] { raw }, force: true);
        var detail = new NotificationDetailDto();
        Fill(detail, raw);
        detail.LastReplyAtUtc = LocalToUtc(raw.LastReplyLocal);
        detail.Subject = raw.Subject;
        detail.Body = raw.Body;

        if (raw.Channel == RoMessageCentreNotification.ChannelSms && raw.ReplyCount > 0)
        {
            detail.Replies = await RepliesAsync(raw.Id);
            if (string.IsNullOrEmpty(raw.Outcome) && detail.Replies.Count > 0)
            {
                var outcome = MessageCentreRules.OutcomeFromReply(detail.Replies[0].Body);
                await SaveOutcomeAsync(raw.Id, outcome, "Text reply");
                detail.Outcome = outcome;
            }
        }

        if (raw.Channel == RoMessageCentreNotification.ChannelCall && !string.IsNullOrEmpty(raw.VoiceCallId))
        {
            var call = await voice.GetAsync(TenantId, raw.VoiceCallId);
            detail.Call = new CallDetailDto
            {
                CallId = call?.CallId,
                DurationSeconds = call?.DurationSeconds ?? call?.Call?.DurationSeconds,
                Summary = call?.Call?.Summary,
                Result = call?.Result ?? raw.CallResult,
                Reason = call?.Reason ?? raw.CallReason,
                Instructions = call?.Instructions ?? raw.CallInstructions,
                Transcript = (call?.Call?.Transcript ?? new())
                    .Where(t => !string.IsNullOrWhiteSpace(t.Text))
                    .Select(t => new TranscriptTurnDto
                    {
                        Speaker = t.Who == "receiver" ? "Receiver" : "Agent",
                        Text = t.Text!,
                    }).ToList(),
            };
            detail.HasTranscript = detail.Call.Transcript.Count > 0;
        }
        return detail;
    }

    private async Task<List<NotificationRowDto>> ListAsync(DateTime? date, long? id)
    {
        var raws = await QueryListAsync(date, id);
        await RefreshCallsAsync(raws, force: false);
        await ReadReplyOutcomesAsync(raws);
        return raws.Select(r =>
        {
            var dto = Fill(new NotificationRowDto(), r);
            dto.LastReplyAtUtc = LocalToUtc(r.LastReplyLocal);
            return dto;
        }).ToList();
    }

    private static T Fill<T>(T dto, RawNotification r) where T : NotificationRowDto
    {
        dto.Id = r.Id;
        dto.BatchId = r.BatchId;
        dto.JobId = r.JobId;
        dto.BulkJobId = r.BulkJobId;
        dto.JobNumber = r.JobNumber;
        dto.ClientCode = r.ClientCode;
        dto.ReceiverName = r.ReceiverName;
        dto.Recipient = r.Recipient ?? "";
        dto.Channel = MessageCentreRules.ChannelName(r.Channel);
        dto.Status = MessageCentreRules.Status(r.Channel, r.OutboxStatus, r.CallStatus, r.CallResult,
            r.CancelledUtc, r.FailureReason);
        dto.Outcome = r.Outcome;
        dto.ScheduledForUtc = AsUtc(r.ScheduledForUtc);
        dto.SentAtUtc = AsUtc(r.SentAtUtc ?? (r.CallStatus == "completed" ? r.CallCheckedUtc : null));
        dto.FailureReason = r.FailureReason ?? r.OutboxFailureReason
            ?? (r.CallStatus == "failed" ? r.CallReason : null);
        dto.ReplyCount = r.ReplyCount;
        dto.LastReplyAtUtc = r.LastReplyLocal;   // converted to UTC in ListAsync / DetailAsync
        dto.HasTranscript = r.Channel == RoMessageCentreNotification.ChannelCall
            && r.CallStatus == "completed" && r.CallResult is not ("no_answer" or "busy" or "failed");
        dto.CreatedBy = r.CreatedBy;
        dto.CreatedUtc = AsUtc(r.CreatedUtc) ?? r.CreatedUtc;
        dto.CallResult = r.CallResult;
        dto.CallInstructions = r.CallInstructions;
        return dto;
    }

    private static DateTime? AsUtc(DateTime? t) => t.HasValue ? DateTime.SpecifyKind(t.Value, DateTimeKind.Utc) : null;

    /// <summary>Read back calls that are still open (or a detail view, always)
    /// from DFRNT Voice, and store what changed.</summary>
    private async Task RefreshCallsAsync(IReadOnlyCollection<RawNotification> raws, bool force)
    {
        var now = DateTime.UtcNow;
        var open = raws.Where(r => r.Channel == RoMessageCentreNotification.ChannelCall
                                   && !string.IsNullOrEmpty(r.VoiceCallId)
                                   && r.CancelledUtc == null
                                   && (force || r.CallStatus is null or "scheduled" or "dialling")
                                   && (force || r.CallCheckedUtc == null || now - r.CallCheckedUtc.Value > CallRefresh))
                       .ToList();
        if (open.Count == 0) return;

        var calls = (await voice.GetManyAsync(TenantId, open.Select(r => r.VoiceCallId!).ToList()))
            .ToDictionary(c => c.Id);
        if (calls.Count == 0) return;

        var ids = open.Select(r => r.Id).ToList();
        var entities = await Context.RoMessageCentreNotifications.Where(n => ids.Contains(n.Id)).ToListAsync();
        foreach (var r in open)
        {
            if (!calls.TryGetValue(r.VoiceCallId!, out var c)) continue;
            // Re-read just now: a call cancelled while Voice was being asked must stay cancelled.
            var e = entities.FirstOrDefault(x => x.Id == r.Id);
            if (e == null || e.CancelledUtc != null) continue;
            e.CallStatus = r.CallStatus = c.Status;
            e.CallResult = r.CallResult = c.Result;
            e.CallReason = r.CallReason = Trim(c.Reason, 300);
            e.CallInstructions = r.CallInstructions = Trim(c.Instructions, 300);
            e.CallCheckedUtc = r.CallCheckedUtc = now;
            var outcome = MessageCentreRules.OutcomeFromCall(c.Result);
            if (outcome != null && string.IsNullOrEmpty(e.Outcome))
            {
                e.Outcome = r.Outcome = outcome;
                e.OutcomeBy = "DFRNT Voice call";
                e.OutcomeUtc = now;
            }
        }
        await Context.SaveChangesAsync();
    }

    /// <summary>Texts with replies but no outcome yet: read the first reply as YES / NO / Replied.</summary>
    private async Task ReadReplyOutcomesAsync(List<RawNotification> raws)
    {
        // One proc call per text, so a page only reads the first few; the rest are read on later loads or when opened.
        foreach (var r in raws.Where(r => r.Channel == RoMessageCentreNotification.ChannelSms
                                          && r.ReplyCount > 0 && string.IsNullOrEmpty(r.Outcome)).Take(10))
        {
            var replies = await RepliesAsync(r.Id);
            if (replies.Count == 0) continue;
            r.Outcome = MessageCentreRules.OutcomeFromReply(replies[0].Body);
            await SaveOutcomeAsync(r.Id, r.Outcome, "Text reply");
        }
    }

    private async Task SaveOutcomeAsync(long id, string? outcome, string by)
    {
        var e = await Context.RoMessageCentreNotifications.FirstOrDefaultAsync(n => n.Id == id);
        if (e == null) return;
        e.Outcome = outcome;
        e.OutcomeBy = by;
        e.OutcomeUtc = DateTime.UtcNow;
        await Context.SaveChangesAsync();
    }

    private async Task<List<NotificationReplyDto>> RepliesAsync(long id)
    {
        var rows = await Context.Database
            .SqlQueryRaw<RawReply>("EXEC dbo.RoMessageCentre_Replies @NotificationId = @NotificationId",
                SpParam.Of("@NotificationId", id))
            .ToListAsync();
        return rows.Select(r => new NotificationReplyDto
        {
            Id = r.MessageId ?? 0,
            ReceivedUtc = LocalToUtc(r.ReceivedLocal) ?? DateTime.MinValue,
            From = r.Source,
            Body = r.Body ?? "",
        }).ToList();
    }

    /// <summary>Every read goes through here, so a branch-limited admin only ever gets the
    /// notifications for jobs their branch scope can see (the proc itself knows no scope).</summary>
    private async Task<List<RawNotification>> QueryListAsync(DateTime? date, long? id)
    {
        var raws = await Context.Database
            .SqlQueryRaw<RawNotification>(
                "EXEC dbo.RoMessageCentre_List @RunDate = @RunDate, @NotificationId = @NotificationId",
                new SqlParameter("@RunDate", SqlDbType.Date) { Value = (object?)date ?? DBNull.Value },
                new SqlParameter("@NotificationId", SqlDbType.BigInt) { Value = (object?)id ?? DBNull.Value })
            .ToListAsync();
        return await branchGuard.FilterJobRowsAsync(raws, r => r.JobId, r => r.ClientId, _ => null);
    }

    /// <summary>The notification, or "No such message." when it doesn't exist or isn't in the caller's scope.</summary>
    private async Task<RawNotification> RequireVisibleAsync(long id) =>
        (await QueryListAsync(null, id)).FirstOrDefault() ?? throw new ArgumentException("No such message.");

    // -----------------------------------------------------------------
    // Writes
    // -----------------------------------------------------------------

    public async Task<SendNotificationsResult> SendAsync(SendNotificationsRequest req)
    {
        if (req.Date == null) throw new ArgumentException("Pick a date.");
        var picks = req.Jobs ?? new List<SendJobRef>();
        var channels = (req.Channels ?? new List<string>()).Select(MessageCentreRules.ChannelCode).Where(c => c != null)
            .Select(c => c!.Value).Distinct().ToList();
        if (channels.Count == 0) throw new ArgumentException("Pick at least one channel.");
        if (picks.Count == 0) throw new ArgumentException("Pick at least one job.");
        if (picks.Count > MaxJobsPerSend) throw new ArgumentException($"Send to at most {MaxJobsPerSend} jobs at a time.");
        if (channels.Contains(RoMessageCentreNotification.ChannelSms) && string.IsNullOrWhiteSpace(req.SmsBody))
            throw new ArgumentException("Write the text message.");
        if (channels.Contains(RoMessageCentreNotification.ChannelEmail)
            && (string.IsNullOrWhiteSpace(req.EmailBody) || string.IsNullOrWhiteSpace(req.Subject)))
            throw new ArgumentException("Write the email subject and message.");
        MessageCentreRules.CheckLengths(req.SmsBody, req.EmailBody, req.Subject, req.CallScript, req.Window);

        var now = DateTime.UtcNow;
        DateTime when = now;
        if (!string.IsNullOrWhiteSpace(req.ScheduledForLocal))
        {
            // Throws (rather than guessing) when the session has no usable time zone.
            when = MessageCentreRules.LocalToUtc(req.ScheduledForLocal, Claim("TimeZone"))
                   ?? throw new ArgumentException("That send time isn't a date and time.");
            if (when < now.AddMinutes(-5)) throw new ArgumentException("That send time has already passed.");
            if (when > now.AddDays(14)) throw new ArgumentException("Messages can be scheduled up to 14 days ahead.");
            if (when < now) when = now;
        }

        var callsEnabled = channels.Contains(RoMessageCentreNotification.ChannelCall)
                           && await voice.IsEnabledAsync(TenantId);
        if (channels.Contains(RoMessageCentreNotification.ChannelCall) && !callsEnabled)
            throw new ArgumentException("DFRNT Voice calls aren't available for this tenant right now (not set up, or DFRNT Voice can't be reached). Try again in a moment.");

        // Re-read the day's jobs server side: scope and receiver details come from here, not the browser.
        var runDate = req.Date.Value.Date;
        var jobs = (await LoadJobsAsync(req)).ToDictionary(j => Key(j.BulkJobId, j.JobId));
        // Always read what is already queued: a channel that is still waiting to go is never queued twice.
        var existing = await ListAsync(runDate, null);
        var senders = await ClientNamesAsync(jobs.Values.Select(j => j.ClientId).OfType<int>().Distinct().ToList());
        var spokenDate = MessageCentreRules.SpokenDate(runDate);
        var country = Claim("CountryCode");
        // The browser's request id makes a retried request the same batch, so the unique index and the
        // call booking reference both recognise it instead of sending a second time.
        var batch = req.ClientRequestId is { } rid && rid != Guid.Empty ? rid : Guid.NewGuid();
        var user = UserName;
        var result = new SendNotificationsResult { BatchId = batch };

        foreach (var pick in picks)
        {
            if (!jobs.TryGetValue(Key(pick.BulkJobId, pick.JobId), out var job))
            {
                result.Skipped.Add(new SkippedJobDto { JobNumber = $"#{(pick.BulkJobId != 0 ? pick.BulkJobId : pick.JobId)}", Reason = "Not in this day's list (or not yours to message)." });
                continue;
            }
            var mine = existing.Where(e => (e.BulkJobId ?? 0) == job.BulkJobId && (e.JobId ?? 0) == job.JobId).ToList();
            if (req.SkipConfirmedOrPending
                && MessageCentreRules.JobOutcome(mine.Select(m => (m.Outcome, m.CreatedUtc))) == "Confirmed")
            {
                result.Skipped.Add(new SkippedJobDto { JobNumber = job.JobNumber, Reason = "Already confirmed." });
                continue;
            }

            senders.TryGetValue(job.ClientId ?? 0, out var sender);
            var fields = new MessageCentreRules.JobFields(job.DeliverToContact, job.JobNumber, sender,
                JoinAddress(job.ToAddress, job.ToSuburb), spokenDate, req.Window);
            var mobile = job.DeliverToPhone ?? job.ProofOfDeliveryMobile;
            var email = job.TrackingEmail ?? job.ProofOfDeliveryEmail;
            var made = 0;

            foreach (var channel in channels)
            {
                var channelName = MessageCentreRules.ChannelName(channel);
                if (mine.Any(m => m.Channel == channelName && MessageCentreRules.IsPending(m.Status)))
                {
                    result.Skipped.Add(new SkippedJobDto { JobNumber = job.JobNumber, Reason = $"A {channelName.ToLowerInvariant()} is already waiting to go." });
                    continue;
                }
                var recipient = channel == RoMessageCentreNotification.ChannelEmail ? email
                    : channel == RoMessageCentreNotification.ChannelCall ? MessageCentreRules.ToE164(mobile, country)
                    : mobile;
                if (string.IsNullOrWhiteSpace(recipient)
                    || (channel == RoMessageCentreNotification.ChannelEmail && !MessageCentreRules.LooksLikeEmail(recipient)))
                {
                    result.Skipped.Add(new SkippedJobDto
                    {
                        JobNumber = job.JobNumber,
                        Reason = channel switch
                        {
                            RoMessageCentreNotification.ChannelEmail => "No email address for the receiver.",
                            RoMessageCentreNotification.ChannelCall => "No phone number that can be dialled.",
                            _ => "No mobile number for the receiver.",
                        },
                    });
                    continue;
                }

                var row = new RoMessageCentreNotification
                {
                    BatchId = batch,
                    CreatedBy = user,
                    RunDate = runDate,
                    JobId = job.JobId == 0 ? null : job.JobId,
                    BulkJobId = job.BulkJobId == 0 ? null : job.BulkJobId,
                    JobNumber = Trim(job.JobNumber, 50),
                    ClientId = job.ClientId,
                    ClientCode = Trim(job.ClientCode, 50),
                    ReceiverName = Trim(job.DeliverToContact, 250),
                    Recipient = Trim(recipient.Trim(), 500)!,
                    Channel = channel,
                    Subject = channel == RoMessageCentreNotification.ChannelEmail ? Trim(MessageCentreRules.Render(req.Subject, fields), 500) : null,
                    Body = channel switch
                    {
                        RoMessageCentreNotification.ChannelSms => MessageCentreRules.Render(req.SmsBody, fields),
                        RoMessageCentreNotification.ChannelEmail => MessageCentreRules.Render(req.EmailBody, fields),
                        _ => Trim(req.CallScript, 500),
                    },
                    ScheduledForUtc = when,
                };
                Context.RoMessageCentreNotifications.Add(row);
                try
                {
                    await Context.SaveChangesAsync();
                }
                catch (DbUpdateException ex) when (ex.InnerException is SqlException sql && MessageCentreRules.IsDuplicateKeyNumber(sql.Number))
                {
                    // The batch's unique key: this receiver and delivery was already queued by this same request.
                    Context.Entry(row).State = EntityState.Detached;
                    result.Skipped.Add(new SkippedJobDto { JobNumber = job.JobNumber, Reason = $"A {channelName.ToLowerInvariant()} for this delivery was already queued by this send." });
                    continue;
                }

                if (channel == RoMessageCentreNotification.ChannelCall)
                {
                    try
                    {
                        // Stable per send and delivery (not per row), so a retried request gets the booking already made.
                        var booked = await voice.BookAsync(TenantId, new VoiceBookingRequest(
                            ExternalRef: $"mc-{batch:N}-{job.BulkJobId}-{job.JobId}",
                            CreatedBy: user,
                            ScheduledForUtc: when.ToString("o"),
                            To: new VoiceTo(recipient, job.DeliverToContact),
                            Job: new VoiceJob(job.JobNumber ?? "", sender, fields.Address ?? "", spokenDate, req.Window, null),
                            Notes: row.Body));
                        row.VoiceCallId = booked.Id;
                        row.CallStatus = booked.Status;
                        row.CallCheckedUtc = now;
                    }
                    catch (VoiceBookingException ex)
                    {
                        logger.LogWarning(ex, "Message Centre call booking failed for notification {Id}", row.Id);
                        row.FailureReason = Trim(ex.Message, 500);
                    }
                    await Context.SaveChangesAsync();
                }
                else
                {
                    var outboxId = new SqlParameter("@OutboxId", SqlDbType.BigInt) { Direction = ParameterDirection.Output };
                    var held = new SqlParameter("@Held", SqlDbType.Bit) { Direction = ParameterDirection.Output };
                    try
                    {
                        await Context.Database.ExecuteSqlRawAsync(
                            "EXEC dbo.RoMessageCentre_QueueMessage @NotificationId = @NotificationId, @OutboxId = @OutboxId OUTPUT, @Held = @Held OUTPUT",
                            SpParam.Of("@NotificationId", row.Id), outboxId, held);
                    }
                    catch (SqlException ex)
                    {
                        // Don't lose the rest of the batch: this row shows as Failed and is reported back.
                        logger.LogWarning(ex, "Message Centre could not queue notification {Id}", row.Id);
                        row.FailureReason = "Could not be queued. Try again.";
                        await Context.SaveChangesAsync();
                        result.Skipped.Add(new SkippedJobDto { JobNumber = job.JobNumber, Reason = $"The {channelName.ToLowerInvariant()} could not be queued. Try again." });
                        continue;
                    }
                    // The proc leaves @OutboxId NULL when the row was already queued (or isn't a text/email): nothing new was made.
                    if (outboxId.Value is null or DBNull)
                    {
                        result.Skipped.Add(new SkippedJobDto { JobNumber = job.JobNumber, Reason = $"A {channelName.ToLowerInvariant()} for this delivery was already queued." });
                        continue;
                    }
                    if (held.Value is true) result.Held++;
                }
                made++;
            }
            result.Created += made;
        }

        logger.LogInformation("Message Centre batch {Batch}: {Created} created, {Held} held, {Skipped} skipped, channels {Channels}",
            batch, result.Created, result.Held, result.Skipped.Count, string.Join(",", req.Channels));
        return result;
    }

    /// <summary>Cancel a scheduled text, email or call that hasn't gone yet.</summary>
    public async Task<bool> CancelAsync(long id)
    {
        await RequireVisibleAsync(id);
        var row = await Context.RoMessageCentreNotifications.FirstOrDefaultAsync(n => n.Id == id)
                  ?? throw new ArgumentException("No such message.");
        if (row.CancelledUtc != null) return true;
        if (row.Channel == RoMessageCentreNotification.ChannelCall)
        {
            var done = string.IsNullOrEmpty(row.VoiceCallId) || await voice.CancelAsync(TenantId, row.VoiceCallId, UserName);
            if (!done) return false;
            row.CancelledUtc = DateTime.UtcNow;
            row.CancelledBy = UserName;
            row.CallStatus = "cancelled";
            await Context.SaveChangesAsync();
            return true;
        }
        var cancelled = await Context.Database
            .SqlQueryRaw<CancelResult>("EXEC dbo.RoMessageCentre_CancelMessage @NotificationId = @NotificationId, @By = @By",
                SpParam.Of("@NotificationId", id), SpParam.Of("@By", UserName))
            .ToListAsync();
        return cancelled.FirstOrDefault()?.Cancelled == 1;
    }

    /// <summary>Dispatch records what the receiver said (after a call back,
    /// an email reply, or to correct a misread text). Null clears it.</summary>
    public async Task SetOutcomeAsync(long id, string? outcome)
    {
        if (outcome != null && !MessageCentreRules.Outcomes.Contains(outcome))
            throw new ArgumentException("Unknown outcome.");
        await RequireVisibleAsync(id);
        await SaveOutcomeAsync(id, outcome, UserName);
    }

    // -----------------------------------------------------------------
    // Helpers
    // -----------------------------------------------------------------

    private Task<List<BulkJobDto>> LoadJobsAsync(MessageCentreJobsQuery q) =>
        jobService.GetPrintJobListAsync(new BulkRunListRequest
        {
            RunDate = q.Date,
            ClientIds = q.ClientIds,
            RegionIds = q.RegionIds,
            IncludeOnDemand = q.IncludeOnDemand,
        });

    private async Task<Dictionary<int, string>> ClientNamesAsync(List<int> ids)
    {
        if (ids.Count == 0) return new();
        // Ids are ints from our own job rows, so the IN list is safe to inline.
        var rows = await Context.Database
            .SqlQueryRaw<ClientName>($"SELECT ucclID AS Id, ucclName AS Name FROM dbo.tucClient WHERE ucclID IN ({string.Join(",", ids)})")
            .ToListAsync();
        return rows.Where(r => !string.IsNullOrWhiteSpace(r.Name)).ToDictionary(r => r.Id, r => r.Name!.Trim());
    }

    /// <summary>The list and replies procs return tenant-local times; the SPA shows UTC in the tenant's zone.
    /// A session with no usable zone is refused rather than shown hours out.</summary>
    private DateTime? LocalToUtc(DateTime? local)
    {
        if (local == null) return null;
        return MessageCentreRules.WallToUtc(local.Value, Claim("TimeZone"))
               ?? throw new ArgumentException("Your session has no usable time zone. Sign in again.");
    }

    private static string Key(int bulkJobId, int jobId) => $"{bulkJobId}:{jobId}";

    private static string? JoinAddress(string? address, string? suburb) =>
        string.IsNullOrWhiteSpace(suburb) || (address ?? "").Contains(suburb, StringComparison.OrdinalIgnoreCase)
            ? address
            : $"{address}, {suburb}";

    private static string? Trim(string? s, int max) => s == null ? null : s.Length <= max ? s : s[..max];

    private class CancelResult
    {
        public int Cancelled { get; set; }
    }

    private class ClientName
    {
        public int Id { get; set; }
        public string? Name { get; set; }
    }

    private class RawReply
    {
        public int? MessageId { get; set; }
        public DateTime? ReceivedLocal { get; set; }
        public string? Source { get; set; }
        public string? Body { get; set; }
    }

    /// <summary>Exact column shape of dbo.RoMessageCentre_List.</summary>
    public class RawNotification
    {
        public long Id { get; set; }
        public Guid BatchId { get; set; }
        public DateTime CreatedUtc { get; set; }
        public string? CreatedBy { get; set; }
        public DateTime RunDate { get; set; }
        public int? JobId { get; set; }
        public int? BulkJobId { get; set; }
        public string? JobNumber { get; set; }
        public int? ClientId { get; set; }
        public string? ClientCode { get; set; }
        public string? ReceiverName { get; set; }
        public string? Recipient { get; set; }
        public byte Channel { get; set; }
        public string? Subject { get; set; }
        public string? Body { get; set; }
        public DateTime ScheduledForUtc { get; set; }
        public long? OutboxMessageId { get; set; }
        public string? VoiceCallId { get; set; }
        public string? CallStatus { get; set; }
        public string? CallResult { get; set; }
        public string? CallReason { get; set; }
        public string? CallInstructions { get; set; }
        public DateTime? CallCheckedUtc { get; set; }
        public string? Outcome { get; set; }
        public string? OutcomeBy { get; set; }
        public DateTime? OutcomeUtc { get; set; }
        public DateTime? CancelledUtc { get; set; }
        public string? CancelledBy { get; set; }
        public string? FailureReason { get; set; }
        public int? OutboxStatus { get; set; }
        public DateTime? SentAtUtc { get; set; }
        public string? OutboxFailureReason { get; set; }
        public int ReplyCount { get; set; }
        public DateTime? LastReplyLocal { get; set; }
    }
}
