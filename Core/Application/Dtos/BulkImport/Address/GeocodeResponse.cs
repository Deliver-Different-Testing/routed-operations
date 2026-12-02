using RoutedOperations.Core.Application.Dtos.BulkImport.Common;

namespace RoutedOperations.Core.Application.Dtos.BulkImport.Address;

public class GeocodeResponse(Guid messageId) : BaseResponse(messageId)
{
    public IEnumerable<GeocodeAddressDto> Addresses { get; set; }
}