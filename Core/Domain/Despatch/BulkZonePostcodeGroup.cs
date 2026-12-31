#nullable disable
namespace RoutedOperations.Core.Domain.Despatch;

/// <summary>Optional grouping over `BulkZonePostcode` rows within a depot
/// (NZ rating geography). Populated via ClientManager; RoutedOperations
/// reads it for the Polygon Builder "VIEW Zones" drawer.</summary>
public partial class BulkZonePostcodeGroup
{
    public int Id { get; set; }
    public string Name { get; set; }
    public int? ClientId { get; set; }
    public int? DepotId { get; set; }

    /// <summary>Who made the group and who last changed it or its members:
    /// ContactID (tucClientContact.ucctID) and UTC. NULL on rows from before
    /// 20261230120000 and on writes with no signed-in user.</summary>
    public int? CreatedBy { get; set; }
    public DateTime? CreatedDate { get; set; }
    public int? ModifiedBy { get; set; }
    public DateTime? ModifiedDate { get; set; }

    public virtual TblBulkRegion Depot { get; set; }
    public virtual ICollection<BulkZonePostcode> BulkZonePostcodes { get; set; } = new List<BulkZonePostcode>();
}
