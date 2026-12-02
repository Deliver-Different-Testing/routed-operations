using RoutedOperations.Core.Application.Dtos.BulkImport.Common;

namespace RoutedOperations.Core.Application.Dtos.BulkImport.Templates;

public class TemplateCreateRequest : BaseRequest
{
    public TemplateCreateDto Template { get; set; }
}