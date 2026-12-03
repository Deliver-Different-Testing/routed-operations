// Message Centre wire shapes. Mirrors RoutedOperations.Client/src/services/messageCentreService.ts.
namespace RoutedOperations.Core.Application.Dtos.MessageCentre;

/// <summary>The day's job list filter, the same one Print Manager sends
/// (RVW_stpPrintJobsV2 needs the client + region sets or it returns nothing).</summary>
public class MessageCentreJobsQuery
{
    public DateTime? Date { get; set; }
    public string? ClientIds { get; set; }
    public string? RegionIds { get; set; }
    public bool? IncludeOnDemand { get; set; }
}

public class ChannelStateDto
{
    public string Status { get; set; } = "";
    public DateTime? At { get; set; }
}

public class MessageCentreJobDto
{
    public int JobId { get; set; }
    public int BulkJobId { get; set; }
    public string? JobNumber { get; set; }
    public int? ClientId { get; set; }
    public string? ClientCode { get; set; }
    public string? ReceiverName { get; set; }
    public string? Company { get; set; }
    public string? Address { get; set; }
    public string? Suburb { get; set; }
    public string? Mobile { get; set; }
    /// <summary>The mobile field holds a fixed line, so a text would be skipped.</summary>
    public bool Landline { get; set; }
    public string? Email { get; set; }
    public string? ReadyTime { get; set; }
    public string? DeliveryDate { get; set; }
    public ChannelStateDto? Sms { get; set; }
    public ChannelStateDto? EmailState { get; set; }
    public ChannelStateDto? Call { get; set; }
    public string? Outcome { get; set; }
    public int ReplyCount { get; set; }
    public bool Pending { get; set; }
}

public class NotificationRowDto
{
    public long Id { get; set; }
    public Guid BatchId { get; set; }
    public int? JobId { get; set; }
    public int? BulkJobId { get; set; }
    public string? JobNumber { get; set; }
    public string? ClientCode { get; set; }
    public string? ReceiverName { get; set; }
    public string Recipient { get; set; } = "";
    public string Channel { get; set; } = "";
    public string Status { get; set; } = "";
    public string? Outcome { get; set; }
    public DateTime? ScheduledForUtc { get; set; }
    public DateTime? SentAtUtc { get; set; }
    public string? FailureReason { get; set; }
    public int ReplyCount { get; set; }
    public DateTime? LastReplyAtUtc { get; set; }
    public bool HasTranscript { get; set; }
    public string? CreatedBy { get; set; }
    public DateTime CreatedUtc { get; set; }
    public string? CallResult { get; set; }
    public string? CallInstructions { get; set; }
}

public class NotificationReplyDto
{
    public long Id { get; set; }
    public DateTime ReceivedUtc { get; set; }
    public string Channel { get; set; } = "Sms";
    public string? From { get; set; }
    public string Body { get; set; } = "";
}

public class TranscriptTurnDto
{
    public string Speaker { get; set; } = "";
    public string Text { get; set; } = "";
}

public class CallDetailDto
{
    public string? CallId { get; set; }
    public int? DurationSeconds { get; set; }
    public string? Summary { get; set; }
    public string? Result { get; set; }
    public string? Reason { get; set; }
    public string? Instructions { get; set; }
    public List<TranscriptTurnDto> Transcript { get; set; } = new();
}

public class NotificationDetailDto : NotificationRowDto
{
    public string? Subject { get; set; }
    public string? Body { get; set; }
    public List<NotificationReplyDto> Replies { get; set; } = new();
    public CallDetailDto? Call { get; set; }
}

public class MessageTemplateDto
{
    public string Key { get; set; } = "";
    public string Name { get; set; } = "";
    public string Subject { get; set; } = "";
    public string Sms { get; set; } = "";
    public string Email { get; set; } = "";
    public string CallScript { get; set; } = "";
}

public class SendJobRef
{
    public int JobId { get; set; }
    public int BulkJobId { get; set; }
}

public class SendNotificationsRequest : MessageCentreJobsQuery
{
    public List<SendJobRef> Jobs { get; set; } = new();
    public List<string> Channels { get; set; } = new();
    public string? Subject { get; set; }
    public string? SmsBody { get; set; }
    public string? EmailBody { get; set; }
    /// <summary>Extra notes for the DFRNT Voice agent (e.g. "ask for a gate code").</summary>
    public string? CallScript { get; set; }
    /// <summary>What the receiver is told about timing, e.g. "between 9am and 1pm".</summary>
    public string? Window { get; set; }
    /// <summary>Tenant wall clock "yyyy-MM-ddTHH:mm". Null = send now.</summary>
    public string? ScheduledForLocal { get; set; }
    public bool SkipConfirmedOrPending { get; set; } = true;
    /// <summary>One id per submit click. Two requests with the same id are one send: the second can't queue or book again.</summary>
    public Guid? ClientRequestId { get; set; }
}

public class SkippedJobDto
{
    public string? JobNumber { get; set; }
    public string Reason { get; set; } = "";
}

public class SendNotificationsResult
{
    public int Created { get; set; }
    public int Held { get; set; }
    public List<SkippedJobDto> Skipped { get; set; } = new();
    public Guid? BatchId { get; set; }
}

public class SetOutcomeRequest
{
    public string? Outcome { get; set; }
}

public class MessageCentreCapabilitiesDto
{
    public bool CallsEnabled { get; set; }
}
