using RoutedOperations.Core.Application.Dtos.BulkImport.Common;

namespace RoutedOperations.Core.Application.Dtos.BulkImport.Address;

public class SortZipCodesByLocationResponse(Guid messageId) : BaseResponse(messageId)
{
    public IEnumerable<LocationZipcodesDto> Locations { get; set; }
}