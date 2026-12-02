namespace RoutedOperations.Core.Application.Dtos.BulkImport.Common;

public class BaseResponse(Guid messageId)
{
    public Guid MessageId { get; } = messageId;
    public bool Success { get; set; }
    public List<MessageDto> Messages { get; set; } = new();
}