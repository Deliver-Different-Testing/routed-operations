namespace RoutedOperations.Core.Application.Services.Quote;

// Request shape of the DFRNT API POST /rates (same body the booking page sends).
public class QuoteRatesAddress
{
    public string? CompanyName { get; set; }
    public string StreetAddress { get; set; } = "";
    public string City { get; set; } = "";
    public string? State { get; set; }
    public string? Suburb { get; set; }
    public string? ZipCode { get; set; }
    public string? PostCode { get; set; }
    public string? CountryCode { get; set; }
}

public class QuoteRatesPackage
{
    public double Kg { get; set; }
    public double Cubic { get; set; }
    public int Units { get; set; }
}

public class QuoteRatesPayload
{
    public QuoteRatesAddress From { get; set; } = new();
    public QuoteRatesAddress To { get; set; } = new();
    public List<QuoteRatesPackage> Packages { get; set; } = [];
    public int? VehicleSizeId { get; set; }
    public string? DateTime { get; set; }
    public string? ClientReferenceA { get; set; }
}

/// <summary>One service the API offered for a job (subset of the API's rate).</summary>
public record QuoteRate(int SpeedId, decimal Amount);
