using RoutedOperations.Core.Application.Dtos.BulkImport.Common;

namespace RoutedOperations.Core.Application.Dtos.BulkImport.Address;

public class SuburbsResponse(Guid messageId) : BaseResponse(messageId)
{
    public IEnumerable<SuburbDto> Suburbs { get; set; }

}