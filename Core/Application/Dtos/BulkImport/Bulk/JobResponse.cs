using RoutedOperations.Core.Application.Dtos.BulkImport.Common;

namespace RoutedOperations.Core.Application.Dtos.BulkImport.Bulk;

public class JobResponse(Guid messageId) : BaseResponse(messageId)
{
    public JobDto Job { get; set; }
}