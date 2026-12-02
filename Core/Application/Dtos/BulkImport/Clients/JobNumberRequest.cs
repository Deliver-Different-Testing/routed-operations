using RoutedOperations.Core.Application.Dtos.BulkImport.Common;

namespace RoutedOperations.Core.Application.Dtos.BulkImport.Clients;

public class JobNumberRequest : BaseRequest
{
    public int JobNumberId { get; set; }
}