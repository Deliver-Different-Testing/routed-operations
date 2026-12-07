using RoutedOperations.Core.Domain.Despatch;

namespace RoutedOperations.Core.Application.Services.Quote;

/// <summary>
/// Builds the /rates request for one uploaded job, mirroring what the booking
/// page sends. Country rules follow the API's own address validation: AU/NZ
/// need a suburb and postcode, US needs a state and zip. A job that cannot be
/// rated returns null and an error that is stored on the row.
/// </summary>
public static class QuoteRatesRequestBuilder
{
    public static QuoteRatesPayload? Build(
        TblQuoteJob job, string? countryCode, int? vehicleSizeId, DateTime rateAt, out string? error)
    {
        var country = (countryCode ?? "").Trim().ToUpperInvariant();
        var from = Address(job.FromAddress, job.FromSuburb, job.FromState, job.FromPostCode, null, country, "From", out error);
        if (from == null)
        {
            return null;
        }

        var to = Address(job.ToAddress, job.ToSuburb, job.ToState, job.ToPostCode, job.ToCompany, country, "To", out error);
        if (to == null)
        {
            return null;
        }

        error = null;
        return new QuoteRatesPayload
        {
            From = from,
            To = to,
            Packages =
            [
                new QuoteRatesPackage
                {
                    Units = Math.Max(1, job.Items ?? 1),
                    Kg = (double)(job.WeightKg ?? 1m)
                }
            ],
            VehicleSizeId = vehicleSizeId,
            DateTime = rateAt.ToString("yyyy-MM-dd'T'HH:mm:ss"),
            ClientReferenceA = job.Reference
        };
    }

    private static QuoteRatesAddress? Address(
        string? street, string? suburb, string? state, string? postcode, string? company,
        string country, string side, out string? error)
    {
        error = null;
        if (string.IsNullOrWhiteSpace(street)) { error = $"{side} address is missing"; return null; }
        if (string.IsNullOrWhiteSpace(postcode)) { error = $"{side} postcode is missing"; return null; }
        if (string.IsNullOrWhiteSpace(suburb)) { error = country == "US" ? $"{side} city is missing" : $"{side} suburb is missing"; return null; }
        if (country == "US" && string.IsNullOrWhiteSpace(state)) { error = $"{side} state is missing"; return null; }

        var code = postcode.Trim();
        return new QuoteRatesAddress
        {
            CompanyName = company,
            StreetAddress = street.Trim(),
            City = (suburb ?? "").Trim(),
            Suburb = string.IsNullOrWhiteSpace(suburb) ? null : suburb.Trim(),
            State = string.IsNullOrWhiteSpace(state) ? null : state.Trim(),
            // US uses ZipCode, AU/NZ use PostCode: same split as the API's validation.
            ZipCode = country == "US" ? code : null,
            PostCode = country == "US" ? null : code,
            CountryCode = country
        };
    }
}
