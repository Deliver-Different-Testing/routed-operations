namespace RoutedOperations.Core.Application.Dtos.BulkImport.Templates;

public class TemplateCreateDto
{
    public string Name { get; set; }
    public IEnumerable<TemplateMappingDto> Mappings { get; set; }
}