using System.ComponentModel.DataAnnotations;
using System.ComponentModel.DataAnnotations.Schema;

namespace RoutedOperations.Core.Domain.Despatch;

/// <summary>
/// Shadow job uploaded for quoting purposes. Never promoted to tucJob or
/// tblBulkJob - lives entirely in the quoting sandbox so pricing scenarios
/// can be modelled without polluting the live operational pool.
/// Scoped by QuoteSetCode so multiple concurrent quotes coexist cleanly.
///
/// Stage 2 - C.3.
/// </summary>
[Table("tblQuoteJob")]
public class TblQuoteJob
{
    [Key]
    public int QuoteJobId { get; set; }

    [Required]
    [MaxLength(100)]
    public string QuoteSetCode { get; set; } = string.Empty;

    /// <summary>Set only after a simulation assigns this job to a quote run.</summary>
    public int? QuoteRunId { get; set; }

    [MaxLength(200)]
    public string? Customer { get; set; }

    [MaxLength(500)]
    public string? FromAddress { get; set; }

    [MaxLength(500)]
    public string? ToAddress { get; set; }

    // Postcodes are text: AU 08xx (Darwin, NT) must keep its leading zero.
    [MaxLength(10)]
    public string? FromPostCode { get; set; }

    [MaxLength(10)]
    public string? ToPostCode { get; set; }

    [MaxLength(100)]
    public string? FromSuburb { get; set; }

    [MaxLength(100)]
    public string? ToSuburb { get; set; }

    [MaxLength(50)]
    public string? FromState { get; set; }

    [MaxLength(50)]
    public string? ToState { get; set; }

    [MaxLength(200)]
    public string? ToCompany { get; set; }

    [MaxLength(200)]
    public string? ToContact { get; set; }

    public int? Items { get; set; }

    [MaxLength(100)]
    public string? Reference { get; set; }
    public decimal? WeightKg { get; set; }
    public TimeOnly? WindowStart { get; set; }
    public TimeOnly? WindowEnd { get; set; }
    public bool IsPickup { get; set; }

    // Result of pricing through the DFRNT API /rates. QuotedUtc is set when the
    // job has been processed, whether it priced or failed (null = still pending).
    [Column(TypeName = "decimal(18,2)")]
    public decimal? QuotedAmount { get; set; }

    public int? QuotedSpeedId { get; set; }

    [MaxLength(400)]
    public string? QuoteError { get; set; }

    public DateTime? QuotedUtc { get; set; }

    /// <summary>When a pricing run queued this job (UTC). Queued and not yet quoted = running; a stale value means the run was interrupted.</summary>
    public DateTime? QueuedUtc { get; set; }

    public DateTime CreatedUtc { get; set; } = DateTime.UtcNow;

    [ForeignKey(nameof(QuoteRunId))]
    public virtual TblQuoteRun? QuoteRun { get; set; }
}
