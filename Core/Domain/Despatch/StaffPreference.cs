// EF entity for dbo.StaffPreference (dbmigrationsv2 20260914091500_AddStaffPreference): one JSON row per
// staff member per key, shared with DespatchWeb and DFRNT CRM. InternetUser is granted by
// 20261218140000_GrantStaffPreferenceToInternetUser.
#nullable disable
using System.ComponentModel.DataAnnotations;
using System.ComponentModel.DataAnnotations.Schema;

namespace RoutedOperations.Core.Domain.Despatch;

[Table("StaffPreference")]
public class StaffPreference
{
    [Key] public Guid Id { get; set; }
    public int StaffId { get; set; }
    [MaxLength(50)] public string PreferenceKey { get; set; }
    public string PreferenceJson { get; set; }
    public DateTime CreatedUtc { get; set; }
    public DateTime LastModifiedUtc { get; set; }
}
