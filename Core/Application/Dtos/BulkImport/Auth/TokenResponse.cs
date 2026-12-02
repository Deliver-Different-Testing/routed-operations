using RoutedOperations.Core.Application.Dtos.BulkImport.Common;

namespace RoutedOperations.Core.Application.Dtos.BulkImport.Auth;

public class TokenResponse(Guid messageId) : BaseResponse(messageId)
{
    public TokenDto Results { get; set; }
}