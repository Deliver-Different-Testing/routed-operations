using RoutedOperations.Core.Application.Dtos.BulkImport.Common;

namespace RoutedOperations.Core.Application.Dtos.BulkImport.Bulk;

// POST /api/bulk-import/duplicate-check (UC #1194). Writes nothing. Run by the
// wizard before it books, so the operator can skip rows that look like jobs the
// client already has on that day.
public class BulkDuplicateCheckRequest : BaseRequest
{
    public int ClientId { get; set; }

    // On: the job numbers are made up at booking, so they are not compared.
    public bool AutogenerateJobNumber { get; set; }

    public List<BulkDuplicateCheckRow>? Rows { get; set; }
}

public class BulkDuplicateCheckRow
{
    // The caller's own row key, sent back as is.
    public int RowIndex { get; set; }
    public string? JobNumber { get; set; }

    // The day the row books on, yyyy-MM-dd. A row with no readable date is not checked.
    public string? BookDate { get; set; }
    public string? ToCompany { get; set; }
    public string? ToAddress { get; set; }

    // NZ sends the suburb, US the city.
    public string? ToSuburb { get; set; }
    public string? ToCity { get; set; }
    public string? ToPostCode { get; set; }
    public string? ToZipCode { get; set; }
    public string? ClientRefA { get; set; }
    public string? ClientRefB { get; set; }
}

public class BulkDuplicateJob
{
    public string JobNumber { get; set; } = "";
    public int? StatusId { get; set; }
    public string? Status { get; set; }

    // tucJob.CreatedTime: when the existing job was booked.
    public DateTime? BookedTime { get; set; }
    public bool Archived { get; set; }
}

public class BulkDuplicateRow
{
    public int RowIndex { get; set; }
    public List<BulkDuplicateJob> Matches { get; set; } = new();
}

public class BulkDuplicateCheckResponse(Guid messageId) : BaseResponse(messageId)
{
    // Only the rows that matched something, in the order they were sent.
    public List<BulkDuplicateRow> Rows { get; set; } = new();
}
