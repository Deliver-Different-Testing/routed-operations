using System.Security.Claims;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.IdentityModel.JsonWebTokens;
using Microsoft.IdentityModel.Tokens;

namespace RoutedOperations.Core.Application.Utilities;

/// <summary>Everything the DFRNT API reads out of a client token (the encrypted "SC" claim).</summary>
public record DfApiTokenClaims(
    string UserName, int ClientId, int ContactId, int TenantId,
    string Connection, string TimeZone, string TenantCode);

/// <summary>
/// Port of booking's <c>AuthenticationExtensions.CreateApiToken</c>: same claims
/// and same env vars (JWTSecretKey, ClaimsKey, Issuer, Audience), so the token
/// is accepted by the DFRNT API exactly as booking's is. Keep it in step with
/// booking until the minter moves into a shared package.
/// </summary>
public static class DfApiTokenMinter
{
    private const int MinimumKeyLengthBytes = 32;

    public static string Mint(DfApiTokenClaims c)
    {
        var secret = Environment.GetEnvironmentVariable("JWTSecretKey");
        if (string.IsNullOrEmpty(secret))
        {
            throw new InvalidOperationException("JWTSecretKey is not set. Cannot create tokens for the rating API.");
        }

        var keyBytes = Encoding.UTF8.GetBytes(secret);
        if (keyBytes.Length < MinimumKeyLengthBytes)
        {
            throw new InvalidOperationException($"JWTSecretKey must be at least {MinimumKeyLengthBytes} bytes.");
        }

        var sensitive = JsonSerializer.Serialize(new
        {
            ClientId = c.ClientId.ToString(),
            SubAccounts = "",
            ContactId = c.ContactId.ToString(),
            TenantId = c.TenantId.ToString(),
            c.Connection,
            c.TimeZone,
            c.TenantCode
        });

        return new JsonWebTokenHandler().CreateToken(new SecurityTokenDescriptor
        {
            Issuer = Environment.GetEnvironmentVariable("Issuer"),
            Audience = Environment.GetEnvironmentVariable("Audience"),
            Expires = DateTime.UtcNow.AddDays(7),
            Subject = new ClaimsIdentity(
            [
                new Claim(ClaimTypes.Name, c.UserName),
                new Claim("SC", EncryptClaims(sensitive, Environment.GetEnvironmentVariable("ClaimsKey")))
            ]),
            SigningCredentials = new SigningCredentials(new SymmetricSecurityKey(keyBytes), SecurityAlgorithms.HmacSha256)
        });
    }

    private static string EncryptClaims(string claims, string? key)
    {
        if (string.IsNullOrWhiteSpace(key))
        {
            throw new InvalidOperationException("ClaimsKey is not set. Cannot create tokens for the rating API.");
        }

        using var aes = Aes.Create();
        aes.Key = Convert.FromBase64String(key);
        aes.GenerateIV();

        using var ms = new MemoryStream();
        ms.Write(aes.IV, 0, aes.IV.Length);
        using (var cs = new CryptoStream(ms, aes.CreateEncryptor(), CryptoStreamMode.Write))
        using (var sw = new StreamWriter(cs))
        {
            sw.Write(claims);
        }
        return Convert.ToBase64String(ms.ToArray());
    }
}
