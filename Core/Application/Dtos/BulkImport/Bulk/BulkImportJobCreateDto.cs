namespace RoutedOperations.Core.Application.Dtos.BulkImport.Bulk;

// Nullable annotations: this DTO is bound directly from the wizard
// POST body. The project has <Nullable>enable</Nullable>, so any
// non-nullable `string` property is treated as [Required] by the
// ASP.NET Core model binder. The wizard legitimately omits most
// string fields on any given row (they get enriched later by the
// wizard's own geocode / rate steps or by the server), so every
// string field on the request DTO is marked nullable here to keep
// the "minimal valid job" payload accepted. Business-required
// fields (ToAddress, JobNumber, ToContact*) are enforced by the
// FluentValidation rules in BulkImportRequestValidator, not by
// model-binding "requiredness".
public class BulkImportJobCreateDto
{
    public string? JobNumber { get; set; }
    public string? BookDate { get; set; }
    // UC #881. On-demand rows book on their own Book Date / Book Time; the
    // request's BookDate only fills what the row left blank. Routed ignores both.
    public string? BookTime { get; set; }
    // Server-only: the row's booking time once resolved (RowBookDate). Null
    // means the row had neither value and books on the batch default.
    [Newtonsoft.Json.JsonIgnore]
    public DateTime? ResolvedBookDateTime { get; set; }
    public string? FromContact { get; set; }
    public string? FromCompany { get; set; }
    public string? FromAddress { get; set; }

    // NZ-specific fields
    public string? FromSuburb { get; set; } // NZ suburb
    public string? FromPostCode { get; set; } // NZ postcode

    // US-specific fields
    public string? FromUnit { get; set; } // US unit/suite number
    public string? FromCity { get; set; } // US city
    public string? FromState { get; set; } // US state
    public string? FromZipCode { get; set; } // US zip code

    public string? FromLatitude { get; set; }
    public string? FromLongitude { get; set; }
    public int? FromGeoType { get; set; }
    public string? ToCompany { get; set; }
    public string? ToAddress { get; set; }

    // NZ-specific fields
    public string? ToSuburb { get; set; } // NZ suburb
    public string? ToPostCode { get; set; } // NZ postcode

    // US-specific fields
    public string? ToUnit { get; set; } // US unit/suite number
    public string? ToCity { get; set; } // US city
    public string? ToState { get; set; } // US state
    public string? ToZipCode { get; set; } // US zip code

    public string? ToLatitude { get; set; }
    public string? ToLongitude { get; set; }
    public int? ToGeoType { get; set; }
    public string? ToContact { get; set; }
    public string? ToContactPhone { get; set; }
    public short? Quantity { get; set; }
    public decimal Length { get; set; }
    public decimal Width { get; set; }
    public decimal Height { get; set; }
    public decimal Weight { get; set; }
    // The stock size picked in Override Dimensions. It is the item line's name
    // on a P2P job, as a stock size is on the booking page. Null for typed sizes.
    public string? PackageName { get; set; }
    // AU (required) and US (optional, UC-1171): the vehicle's id or name from the file. Replaces the
    // NZ size estimate. On US the server returns the picked id here so the second pass keeps it.
    public string? Vehicle { get; set; }
    // Set by the server from Vehicle; never read from the request.
    public int? VehicleSizeId { get; set; }
    public string? ClientRefA { get; set; }
    public string? ClientRefB { get; set; }
    public string? OurRef { get; set; }
    public string? Notes { get; set; }
    public string? TrackingEmail { get; set; }
    public string? TrackingMobile { get; set; }
    public string? CourierCode { get; set; }
    public int? CourierId { get; set; }
    public decimal? Amount { get;set; }
    // AU on-demand only. Optional split of a fixed price: Amount = Base + Fuel. DriverPay overrides the rate's driver pay.
    public decimal? Base { get; set; }
    public decimal? Fuel { get; set; }
    public decimal? DriverPay { get; set; }
    public decimal? CourierPercentageOverride { get; set; }

    // NZ-specific on-demand job options
    public bool? OnHold { get; set; }
    public bool? NationwideDoc { get; set; }

    // Populated when a job fails during import so the UI can show the reason per row
    public string? ErrorMessage { get; set; }

    // Resolved stop type for the row: "pickup", "dropoff" or null when not provided.
    // The frontend has already routed the row's address into the correct From*/To*
    // slots based on this value, so the backend only needs to persist/log it.
    // Downstream rating/dispatch can read it directly instead of inferring from
    // which side the address ended up on.
    public string? StopType { get; set; }

    // Per-row speed and truck fields. All optional and NZ on-demand only. A
    // file that sends none of them behaves exactly as before; routed and US
    // imports ignore them. Speed is the file's raw value (id, TECO, Truck
    // Economy); the server resolves it into SpeedId.
    public int? SpeedId { get; set; }
    public string? Speed { get; set; }
    public string? PalletType { get; set; }
    // Weight above is per pallet on a truck row and per item on a P2P row. TotalWeight
    // is divided by the quantity when Weight is empty; when both are present Weight
    // is used, and the truck preview warns on the row. Routed imports ignore it.
    public decimal? TotalWeight { get; set; }
    public bool? TailLiftPickup { get; set; }
    public bool? TailLiftDropoff { get; set; }
    public bool? Residential { get; set; }
    public bool? DangerousGoods { get; set; }
    public int? DgClass { get; set; }
    public bool? DgDocument { get; set; }
    public string? TruckStart { get; set; }
    public double? TruckHours { get; set; }
    // Set by the server on a truck row it refused, and on any row the client
    // reference check refused. The wizard shows these on the summary with
    // ErrorMessage instead of offering them for km review.
    public bool? TruckRejected { get; set; }
}

// Applied to truck rows that leave the matching field empty.
public class BulkTruckDefaults
{
    public string? PalletType { get; set; }
    public bool? TailLiftPickup { get; set; }
    public bool? TailLiftDropoff { get; set; }
    public bool? Residential { get; set; }
    public bool? DangerousGoods { get; set; }
    public int? DgClass { get; set; }
    public bool? DgDocument { get; set; }
}