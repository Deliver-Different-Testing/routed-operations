using RoutedOperations.Core.Application.Dtos.BulkImport.Common;

namespace RoutedOperations.Core.Application.Dtos.BulkImport.Templates;

public class TemplatesResponse(Guid messageId) : BaseResponse(messageId)
{
    public IEnumerable<TemplateDto> Templates { get; set; }
}