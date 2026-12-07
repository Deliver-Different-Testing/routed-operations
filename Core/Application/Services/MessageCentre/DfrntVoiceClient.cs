// DFRNT Voice outbound API client (dfrnt-voice src/dfrnt_voice/api.py,
// /api/outbound/tenants/{tenantId}/calls). Server to server: Bearer key from
// AppSettings.DfrntVoiceOutboundKey, tenant = the caller's CurrentTenantID
// (DFRNT Voice matches it to exactly one tenant's dfrnt_tenant_id, never a
// default).
//
// DFRNT Voice books the call, places it at the booked time through the
// tenant's LiveKit outbound trunk, and keeps the result and the transcript.
// Routed Operations only books, cancels and reads back.
using System.Net;
using System.Net.Http.Headers;
using System.Text.Json;
using System.Text.Json.Serialization;
using RoutedOperations.Infrastructure;
using Serilog;

namespace RoutedOperations.Core.Application.Services.MessageCentre;

public class DfrntVoiceClient(HttpClient http, AppSettings settings)
{
    private static readonly JsonSerializerOptions Json = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        PropertyNameCaseInsensitive = true,
        DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull
    };

    public bool Configured =>
        !string.IsNullOrEmpty(settings.DfrntVoiceBaseUrl) && !string.IsNullOrEmpty(settings.DfrntVoiceOutboundKey);

    private HttpRequestMessage Request(HttpMethod method, string tenantId, string path, object? body = null)
    {
        var url = $"{settings.DfrntVoiceBaseUrl}/api/outbound/tenants/{Uri.EscapeDataString(tenantId)}{path}";
        var req = new HttpRequestMessage(method, url);
        req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", settings.DfrntVoiceOutboundKey);
        if (body != null)
        {
            req.Content = JsonContent.Create(body, options: Json);
        }

        return req;
    }

    /// <summary>True when this tenant can place receiver calls (DFRNT Voice
    /// is set up and the tenant has an outbound trunk). Any failure = false.</summary>
    public async Task<bool> IsEnabledAsync(string? tenantId)
    {
        if (!Configured || string.IsNullOrEmpty(tenantId))
        {
            return false;
        }

        try
        {
            using var res = await http.SendAsync(Request(HttpMethod.Get, tenantId, "/status"));
            if (!res.IsSuccessStatusCode)
            {
                return false;
            }

            var body = await res.Content.ReadFromJsonAsync<VoiceStatus>(Json);
            return body?.Enabled == true;
        }
        catch (Exception ex) when (ex is HttpRequestException or TaskCanceledException or JsonException or NotSupportedException)
        {
            Log.Warning(ex, "DFRNT Voice status check failed for tenant {TenantId}", tenantId);
            return false;
        }
    }

    /// <summary>Book a call. Returns the booking, or throws
    /// VoiceBookingException with DFRNT Voice's reason.</summary>
    public async Task<VoiceCall> BookAsync(string tenantId, VoiceBookingRequest booking)
    {
        if (!Configured)
        {
            throw new VoiceBookingException("DFRNT Voice is not connected to Routed Operations.");
        }

        // Serialising the request happens before anything is sent, so a failure here means no call exists at
        // Voice and must not be reported as a call that may have been placed.
        try { JsonSerializer.Serialize(booking, Json); }
        catch (Exception ex) when (ex is NotSupportedException or JsonException)
        {
            throw new VoiceBookingException("The call could not be prepared.", ex);
        }
        try
        {
            using var res = await http.SendAsync(Request(HttpMethod.Post, tenantId, "/calls", booking));
            if (res.IsSuccessStatusCode)
            {
                var booked = await res.Content.ReadFromJsonAsync<VoiceCall>(Json);
                if (string.IsNullOrEmpty(booked?.Id))
                {
                    throw new VoiceBookingException(MessageCentreRules.AmbiguousCallReason, null, ambiguous: true);
                }

                return booked;
            }
            // A 5xx (gateway timeout, bad gateway) can come back after Voice already booked the call, so it is
            // as uncertain as a timeout: a plain failure would count as an attempt and the retry would dial twice.
            if ((int)res.StatusCode >= 500)
            {
                throw new VoiceBookingException(MessageCentreRules.AmbiguousCallReason, null, ambiguous: true);
            }

            var error = await ReadError(res);
            throw new VoiceBookingException(error ?? $"DFRNT Voice refused the call (HTTP {(int)res.StatusCode}).");
        }
        catch (Exception ex) when (ex is HttpRequestException or TaskCanceledException or JsonException or NotSupportedException)
        {
            // A timeout may still have booked the call, so the row stays visible and the message says so.
            throw new VoiceBookingException(MessageCentreRules.AmbiguousCallReason, ex, ambiguous: true);
        }
    }

    /// <summary>Several bookings at once (no transcripts). Missing / failed = empty.</summary>
    public async Task<List<VoiceCall>> GetManyAsync(string tenantId, IReadOnlyCollection<string> ids)
    {
        if (!Configured || ids.Count == 0)
        {
            return new();
        }

        try
        {
            using var res = await http.SendAsync(
                Request(HttpMethod.Get, tenantId, $"/calls?ids={Uri.EscapeDataString(string.Join(',', ids))}"));
            if (!res.IsSuccessStatusCode)
            {
                return new();
            }

            var body = await res.Content.ReadFromJsonAsync<VoiceCallList>(Json);
            return body?.Rows ?? new();
        }
        catch (Exception ex) when (ex is HttpRequestException or TaskCanceledException or JsonException or NotSupportedException)
        {
            Log.Warning(ex, "DFRNT Voice call list failed for tenant {TenantId}", tenantId);
            return new();
        }
    }

    /// <summary>One booking with its call summary and transcript, or null.</summary>
    public async Task<VoiceCall?> GetAsync(string tenantId, string id)
    {
        if (!Configured)
        {
            return null;
        }

        try
        {
            using var res = await http.SendAsync(Request(HttpMethod.Get, tenantId, $"/calls/{Uri.EscapeDataString(id)}"));
            return res.IsSuccessStatusCode ? await res.Content.ReadFromJsonAsync<VoiceCall>(Json) : null;
        }
        catch (Exception ex) when (ex is HttpRequestException or TaskCanceledException or JsonException or NotSupportedException)
        {
            Log.Warning(ex, "DFRNT Voice call read failed for {CallId}", id);
            return null;
        }
    }

    /// <summary>Cancel a booking that hasn't been dialled. False when it is
    /// already ringing or done.</summary>
    public async Task<bool> CancelAsync(string tenantId, string id, string by)
    {
        if (!Configured)
        {
            return false;
        }

        try
        {
            using var res = await http.SendAsync(
                Request(HttpMethod.Post, tenantId, $"/calls/{Uri.EscapeDataString(id)}/cancel", new { by }));
            return res.StatusCode == HttpStatusCode.OK;
        }
        catch (Exception ex) when (ex is HttpRequestException or TaskCanceledException or JsonException or NotSupportedException)
        {
            Log.Warning(ex, "DFRNT Voice cancel failed for {CallId}", id);
            throw new ArgumentException("DFRNT Voice could not be reached to cancel the call. Try again in a moment.");
        }
    }

    private static async Task<string?> ReadError(HttpResponseMessage res)
    {
        try
        {
            var body = await res.Content.ReadFromJsonAsync<VoiceError>(Json);
            return body?.Error;
        }
        catch (JsonException)
        {
            return null;
        }
    }

    private sealed record VoiceStatus(bool Enabled);
    private sealed record VoiceError(string? Error);
    private sealed record VoiceCallList(List<VoiceCall> Rows);
}

/// <summary>Ambiguous: the request may still have been booked (timeout, unreadable answer), so a retry must
/// re-use the same externalRef rather than start a new one.</summary>
public class VoiceBookingException(string message, Exception? inner = null, bool ambiguous = false) : Exception(message, inner)
{
    public bool Ambiguous { get; } = ambiguous;
}

public record VoiceBookingRequest(
    string ExternalRef,
    string? CreatedBy,
    string? ScheduledForUtc,
    VoiceTo To,
    VoiceJob Job,
    string? Notes,
    bool LeaveVoicemail = true);

public record VoiceTo(string Number, string? Name);

public record VoiceJob(string Number, string? Sender, string Address, string? Date, string? Window, string? Items);

public class VoiceCall
{
    public string Id { get; set; } = "";
    public string? Status { get; set; }
    public string? Result { get; set; }
    public string? Reason { get; set; }
    public string? Instructions { get; set; }
    public string? CallId { get; set; }
    public string? ScheduledForUtc { get; set; }
    public string? StartedAtUtc { get; set; }
    public int? DurationSeconds { get; set; }
    public VoiceCallDetail? Call { get; set; }
}

public class VoiceCallDetail
{
    public string? CallId { get; set; }
    public string? Summary { get; set; }
    public int? DurationSeconds { get; set; }
    public List<VoiceTranscriptLine> Transcript { get; set; } = new();
}

public class VoiceTranscriptLine
{
    public string? Who { get; set; }
    public string? Text { get; set; }
    public string? At { get; set; }
}
