namespace RoutedOperations.Core.Application.Dtos.BulkImport.Address;

public class LocationZipcodesDto
{
    public int Id { get; set; }
    public string Name { get; set; }
    public IEnumerable<string> ZipCodes { get; set; }
}