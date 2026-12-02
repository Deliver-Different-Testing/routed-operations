namespace RoutedOperations.Core.Application.Dtos.BulkImport.Clients;

public class ClientDto
{
    public int Id { get; set; }
    public string Code { get; set; }
    public string Name { get; set; }
    public bool IsUsTenant { get; set; }
}