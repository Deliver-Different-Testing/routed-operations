using RoutedOperations.Core.Application.Dtos.BulkImport.Common;

namespace RoutedOperations.Core.Application.Dtos.BulkImport.Bulk;

public class BulkImportResponse(Guid messageId) : BaseResponse(messageId)
{
    public int ClientId { get; set; }
    public DateTime BookDate { get; set; }
    public int? ScheduleId { get; set; }
    public int SpeedId { get; set; }
    public PickupJobToCreateResponse PickupJob { get;set;}
    public IList<BulkImportJobCreateDto> Jobs { get; set; }

    // UC #1194: rows that DID book but where a step after the booking failed
    // (delivery note, mark completed). They count as imported, so they are
    // never in Jobs; one line per row, e.g. "Job X booked, but ...".
    public List<string> Warnings { get; set; } = new();
}