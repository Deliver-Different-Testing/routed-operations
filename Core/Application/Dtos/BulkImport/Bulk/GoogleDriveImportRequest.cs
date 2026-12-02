using System.ComponentModel.DataAnnotations;
using RoutedOperations.Core.Application.Dtos.BulkImport.Common;

namespace RoutedOperations.Core.Application.Dtos.BulkImport.Bulk;

public class GoogleDriveImportRequest : BaseRequest
{
    [Required]
    public string FileId { get; set; }

    [Required]
    public string FileName { get; set; }

    [Required]
    public string AccessToken { get; set; }
}