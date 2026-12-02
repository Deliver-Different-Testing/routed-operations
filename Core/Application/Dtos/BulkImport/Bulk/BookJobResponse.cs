using RoutedOperations.Core.Application.Dtos.BulkImport.Common;

namespace RoutedOperations.Core.Application.Dtos.BulkImport.Bulk;

public class BookJobResponse(Guid messageId) : BaseResponse(messageId)
{
    public int JobID { get; set; }
    public string JobNumber { get; set; }
    public string TrackingUrl { get; set; }
    public List<ErrorDto> ErrorsList { get; set; }
}