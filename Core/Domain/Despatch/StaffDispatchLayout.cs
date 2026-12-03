// EF entity for dbo.StaffDispatchLayout, the table DespatchWeb already keeps its saved panel layouts in
// (dbmigrationsv2 20261203110000_StaffDispatchLayoutContactOwner lets a contact own a row too).
// One row per saved layout of one page for one person. Routed Operations rows are owned by the
// signed-in contact (ContactID claim) and leave StaffId empty; DespatchWeb rows are the reverse.
#nullable disable
using System.ComponentModel.DataAnnotations;
using System.ComponentModel.DataAnnotations.Schema;

namespace RoutedOperations.Core.Domain.Despatch;

[Table("StaffDispatchLayout")]
public class StaffDispatchLayout
{
    [Key] public Guid Id { get; set; }
    public int? StaffId { get; set; }
    public int? ContactId { get; set; }
    [MaxLength(50)] public string Page { get; set; }
    [MaxLength(100)] public string Name { get; set; }
    public string LayoutJson { get; set; }
    public bool IsActive { get; set; }
    public DateTime CreatedUtc { get; set; }
    public DateTime LastModifiedUtc { get; set; }
}
