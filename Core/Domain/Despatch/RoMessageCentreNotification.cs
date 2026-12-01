// EF entity for dbo.RoMessageCentreNotification (dbmigrationsv2
// 20261202140100_RoutedOpsMessageCentreTables). One row per text, email or
// DFRNT Voice call to one receiver from the Message Centre page.
//
// Channel: 1 Email, 2 Sms, 3 Call (1 and 2 match OutboxMessage.Channel).
// Text and email are queued through dbo.RoMessageCentre_QueueMessage, which
// writes the OutboxMessage row and fills OutboxMessageId; their send state is
// read back through dbo.RoMessageCentre_List. Calls keep the DFRNT Voice
// booking id and the last state read from it (Call*).
#nullable disable
using System.ComponentModel.DataAnnotations;
using System.ComponentModel.DataAnnotations.Schema;

namespace RoutedOperations.Core.Domain.Despatch;

[Table("RoMessageCentreNotification")]
public class RoMessageCentreNotification
{
    public const byte ChannelEmail = 1;
    public const byte ChannelSms = 2;
    public const byte ChannelCall = 3;

    [Key]
    public long Id { get; set; }

    public Guid BatchId { get; set; }

    [Column(TypeName = "datetime2(0)")]
    [DatabaseGenerated(DatabaseGeneratedOption.Computed)]
    public DateTime CreatedUtc { get; set; }

    [MaxLength(250)] public string CreatedBy { get; set; }

    [Column(TypeName = "date")]
    public DateTime RunDate { get; set; }

    public int? JobId { get; set; }
    public int? BulkJobId { get; set; }
    [MaxLength(50)] public string JobNumber { get; set; }
    public int? ClientId { get; set; }
    [MaxLength(50)] public string ClientCode { get; set; }
    [MaxLength(250)] public string ReceiverName { get; set; }
    [MaxLength(500)] public string Recipient { get; set; }
    public byte Channel { get; set; }
    [MaxLength(500)] public string Subject { get; set; }
    public string Body { get; set; }

    [Column(TypeName = "datetime2(0)")]
    public DateTime ScheduledForUtc { get; set; }

    public long? OutboxMessageId { get; set; }

    [MaxLength(40)] public string VoiceCallId { get; set; }
    [MaxLength(20)] public string CallStatus { get; set; }
    [MaxLength(20)] public string CallResult { get; set; }
    [MaxLength(300)] public string CallReason { get; set; }
    [MaxLength(300)] public string CallInstructions { get; set; }
    [Column(TypeName = "datetime2(0)")] public DateTime? CallCheckedUtc { get; set; }

    [MaxLength(20)] public string Outcome { get; set; }
    [MaxLength(250)] public string OutcomeBy { get; set; }
    [Column(TypeName = "datetime2(0)")] public DateTime? OutcomeUtc { get; set; }

    [Column(TypeName = "datetime2(0)")] public DateTime? CancelledUtc { get; set; }
    [MaxLength(250)] public string CancelledBy { get; set; }

    [MaxLength(500)] public string FailureReason { get; set; }
}
