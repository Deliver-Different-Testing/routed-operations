using RoutedOperations.Core.Application.Dtos.BulkImport.Common;

namespace RoutedOperations.Core.Application.Dtos.BulkImport.Address;

public class RegionsResponse(Guid messageId) : BaseResponse(messageId)
{
    public IEnumerable<RegionDto> Regions { get; set; }
}