using RoutedOperations.Core.Application.Dtos.BulkImport.Common;
using System.Data;

namespace RoutedOperations.Core.Application.Dtos.BulkImport.Bulk;

public class FileUploadResponse(Guid messageId) : BaseResponse(messageId)
{
    public DataTable Results { get; set; }
}