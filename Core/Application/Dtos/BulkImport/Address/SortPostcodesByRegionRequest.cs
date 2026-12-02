using RoutedOperations.Core.Application.Dtos.BulkImport.Common;

namespace RoutedOperations.Core.Application.Dtos.BulkImport.Address;

public class SortPostcodesByRegionRequest : BaseRequest
{
    public IEnumerable<string> Postcodes { get; set; }
}