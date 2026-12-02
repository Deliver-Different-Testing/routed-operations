using RoutedOperations.Core.Application.Dtos.BulkImport.Common;

namespace RoutedOperations.Core.Application.Dtos.BulkImport.Address;

public class ZipCodesResponse(Guid messageId) : BaseResponse(messageId)
{
    public IEnumerable<ZipCodeDto> ZipCodes { get; set; }
}