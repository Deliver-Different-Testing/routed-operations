namespace RoutedOperations.Core.Application.Dtos.BulkImport.Common;

public class BaseRequest
{
    public Guid MessageId { get; set; } = Guid.NewGuid();
}