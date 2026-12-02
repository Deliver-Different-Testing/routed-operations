using RoutedOperations.Core.Application.Dtos.BulkImport.Common;

namespace RoutedOperations.Core.Application.Dtos.BulkImport.Auth;

public class TokenRefreshRequest : BaseRequest
{
    public string Token { get; set; }
    public string RefreshToken { get; set; }
}