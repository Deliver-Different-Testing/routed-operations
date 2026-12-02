using RoutedOperations.Core.Application.Dtos.BulkImport.Common;

namespace RoutedOperations.Core.Application.Dtos.BulkImport.Templates;

public class TemplateResponse(Guid messageId) : BaseResponse(messageId)
{
    public TemplateDto Template { get; set; }
}