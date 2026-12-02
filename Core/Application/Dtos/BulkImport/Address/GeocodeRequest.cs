using RoutedOperations.Core.Application.Dtos.BulkImport.Common;

namespace RoutedOperations.Core.Application.Dtos.BulkImport.Address;

public class GeocodeRequest : BaseRequest
{
    public IEnumerable<AddressDto> Addresses { get; set; }
}