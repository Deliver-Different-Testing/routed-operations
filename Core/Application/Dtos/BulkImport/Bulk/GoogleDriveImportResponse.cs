using RoutedOperations.Core.Application.Dtos.BulkImport.Common;

namespace RoutedOperations.Core.Application.Dtos.BulkImport.Bulk;

public class GoogleDriveImportResponse(Guid messageId) : BaseResponse(messageId)
{
    public string Data { get; set; }
}