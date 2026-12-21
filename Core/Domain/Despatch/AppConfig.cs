// Tenant feature flags and settings (dbo.AppConfig). Configurator owns the table and the admin screens
// (AppConfigController, FeatureFlagsController); Routed Operations only READS the few columns it needs.
// Read access for the app login comes from dbmigrationsv2 20261221160400_GrantInternetUser_AppConfigSelect.
#nullable disable
using System.ComponentModel.DataAnnotations;
using System.ComponentModel.DataAnnotations.Schema;

namespace RoutedOperations.Core.Domain.Despatch;

[Table("AppConfig")]
public class AppConfig
{
    [Key]
    public int Id { get; set; }

    public string ConfigKey { get; set; }

    public string ConfigValue { get; set; }

    public bool IsActive { get; set; }
}
