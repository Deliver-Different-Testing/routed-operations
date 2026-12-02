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
}