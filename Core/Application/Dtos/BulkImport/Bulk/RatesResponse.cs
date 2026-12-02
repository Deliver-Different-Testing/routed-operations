using RoutedOperations.Core.Application.Dtos.BulkImport.Common;

namespace RoutedOperations.Core.Application.Dtos.BulkImport.Bulk;

public class RatesResponse(Guid messageId) : BaseResponse(messageId)
{
    public List<RateDto> Rates { get; set; }
    public Dictionary<string, string> Errors { get; set; } = new Dictionary<string, string>();
}