using System.Net.Http.Headers;
using System.Text.Json;
using Serilog;

namespace RoutedOperations.Core.Application.Services.Quote;

public interface IQuoteRatesClient
{
    /// <summary>Calls the DFRNT API /rates. Returns the offered services, or an error message (never throws for an API failure).</summary>
    Task<(IReadOnlyList<QuoteRate> Rates, string? Error)> GetRatesAsync(
        string token, QuoteRatesPayload payload, CancellationToken ct);
}

/// <summary>Same call booking makes: POST {WebAPIUrl}/rates with a bearer token minted for the client.</summary>
public class QuoteRatesClient(HttpClient http) : IQuoteRatesClient
{
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);

    public async Task<(IReadOnlyList<QuoteRate> Rates, string? Error)> GetRatesAsync(
        string token, QuoteRatesPayload payload, CancellationToken ct)
    {
        var baseUrl = Environment.GetEnvironmentVariable("WebAPIUrl");
        if (string.IsNullOrWhiteSpace(baseUrl))
        {
            return ([], "Pricing isn't set up on this server. Contact support.");
        }

        try
        {
            using var req = new HttpRequestMessage(HttpMethod.Post, baseUrl.TrimEnd('/') + "/rates")
            {
                Content = JsonContent.Create(payload, options: Json)
            };
            req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);

            using var res = await http.SendAsync(req, ct);
            var body = await res.Content.ReadAsStringAsync(ct);
            return ParseResponse((int)res.StatusCode, res.IsSuccessStatusCode, body);
        }
        catch (OperationCanceledException) when (!ct.IsCancellationRequested)
        {
            return ([], "The rating service timed out. Retry this job.");
        }
        catch (HttpRequestException ex)
        {
            Log.Warning(ex, "Quote rating call could not reach the rating service");
            return ([], "Couldn't reach the rating service. Retry this job.");
        }
    }

    /// <summary>Pure parser, split out so the failure messages can be tested.</summary>
    public static (IReadOnlyList<QuoteRate> Rates, string? Error) ParseResponse(int status, bool ok, string body)
    {
        try
        {
            using var doc = JsonDocument.Parse(string.IsNullOrWhiteSpace(body) ? "{}" : body);
            var root = doc.RootElement;
            if (ok && root.ValueKind == JsonValueKind.Object
                && Prop(root, "rates", out var rates) && rates.ValueKind == JsonValueKind.Array)
            {
                var list = new List<QuoteRate>();
                foreach (var r in rates.EnumerateArray())
                {
                    if (Prop(r, "speedId", out var sid) && Prop(r, "amount", out var amt)
                        && sid.ValueKind == JsonValueKind.Number && amt.ValueKind == JsonValueKind.Number
                        && sid.TryGetInt32(out var speedId) && amt.TryGetDecimal(out var amount))
                    {
                        list.Add(new QuoteRate(speedId, amount));
                    }
                }
                return list.Count > 0 ? (list, null) : ([], "No rates found");
            }
            return ([], ErrorMessage(root, status));
        }
        catch (JsonException)
        {
            return ([], $"The rating service sent an unreadable reply ({status}). Retry this job.");
        }
    }

    private static string ErrorMessage(JsonElement root, int status)
    {
        if (root.ValueKind == JsonValueKind.Object)
        {
            if (Prop(root, "message", out var m) && m.ValueKind == JsonValueKind.String)
            {
                return Trim(m.GetString()!);
            }

            if (Prop(root, "errors", out var e) && e.ValueKind == JsonValueKind.Object)
            {
                var first = e.EnumerateObject().Select(p => p.Value.ToString()).FirstOrDefault(s => s.Length > 0);
                if (first != null)
                {
                    return Trim(first);
                }
            }
        }
        return status == 404 ? "No rates found" : $"The rating service returned an error ({status}). Retry this job.";
    }

    // The API's casing is not guaranteed (Newtonsoft vs System.Text.Json), so match names loosely.
    private static bool Prop(JsonElement el, string name, out JsonElement value)
    {
        if (el.ValueKind == JsonValueKind.Object)
        {
            foreach (var p in el.EnumerateObject())
                if (string.Equals(p.Name, name, StringComparison.OrdinalIgnoreCase)) { value = p.Value; return true; }
        }

        value = default;
        return false;
    }

    private static string Trim(string s) => s.Length <= 400 ? s : s[..400];
}
