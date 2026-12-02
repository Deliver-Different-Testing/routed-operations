using RoutedOperations.Core.Application.Dtos.BulkImport.Common;

namespace RoutedOperations.Core.Application.Dtos.BulkImport.Clients;

public class ClientsResponse(Guid messageId) : BaseResponse(messageId)
{
    public IEnumerable<ClientDto> Clients { get; set; }

    public bool IsInternal { get; set; }

    public bool IsUsTenant { get; set; }

}