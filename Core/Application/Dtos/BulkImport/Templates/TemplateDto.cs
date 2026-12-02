namespace RoutedOperations.Core.Application.Dtos.BulkImport.Templates;

public class TemplateDto
{
    public int Id { get; set; }
    public string Name { get; set; }
    public IEnumerable<TemplateMappingDto> Mappings { get; set; }
}