using RoutedOperations.Core.Application.Dtos.BulkImport.Common;

namespace RoutedOperations.Core.Application.Dtos.BulkImport.Bulk;

public class PickupJobResponse(Guid messageId) : BaseResponse(messageId)
{
    public List<int> JobId { get; set; } = new();
}

public class PickupJobRateResponse(Guid messageId) : BaseResponse(messageId)
{
    public decimal? Amount { get; set; }
}