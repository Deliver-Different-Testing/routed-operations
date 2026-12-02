using RoutedOperations.Core.Application.Dtos.BulkImport.Common;

namespace RoutedOperations.Core.Application.Dtos.BulkImport.Bulk;

public class BulkJobsResponse(Guid messageId) : BaseResponse(messageId)
{
    public IEnumerable<BulkJobListDto> Jobs { get; set; }
}