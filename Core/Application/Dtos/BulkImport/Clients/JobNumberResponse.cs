using RoutedOperations.Core.Application.Dtos.BulkImport.Common;

namespace RoutedOperations.Core.Application.Dtos.BulkImport.Clients;

public class JobNumberResponse(Guid messageId) : BaseResponse(messageId)
{
    public IEnumerable<JobNumberDto> JobNumber { get; set; }

}