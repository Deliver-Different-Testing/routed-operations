using RoutedOperations.Core.Application.Dtos.BulkImport.Common;

namespace RoutedOperations.Core.Application.Dtos.BulkImport.Clients;

public class ClientSettingsResponse(Guid messageId) : BaseResponse(messageId)
{
    public ClientSettingsDto Settings { get; set; }

}