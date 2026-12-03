// EF entity for dbo.RoBoxLayout (dbmigrationsv2 20261203100000_RoutedOpsBoxLayouts).
// One row per saved layout of one page for one person (ContactID claim).
#nullable disable
using System.ComponentModel.DataAnnotations;
using System.ComponentModel.DataAnnotations.Schema;

namespace RoutedOperations.Core.Domain.Despatch;

[Table("RoBoxLayout")]
public class RoBoxLayout
{
    [Key] public Guid Id { get; set; }
    public int ContactId { get; set; }
    [MaxLength(50)] public string Page { get; set; }
    [MaxLength(100)] public string Name { get; set; }
    public string LayoutJson { get; set; }
    public bool IsActive { get; set; }
    public DateTime CreatedUtc { get; set; }
    public DateTime LastModifiedUtc { get; set; }
}
