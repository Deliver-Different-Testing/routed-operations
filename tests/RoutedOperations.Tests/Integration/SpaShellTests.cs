// The SPA is the Vite-built index.html (no Razor view): the host serves it for client routes and
// hands the signed-in user to the app through GET /api/session/bootstrap.
using System.Net;
using System.Text.Json;

namespace RoutedOperations.Tests.Integration;

[Collection("EnvVarMutating")]
public class SpaShellTests(SpaShellTests.SharedFactory factory)
    : IClassFixture<SpaShellTests.SharedFactory>
{
    [Fact]
    public async Task Bootstrap_Authenticated_ReturnsUserPayload()
    {
        using var client = factory.CreateClient();

        var res = await client.GetAsync("/api/session/bootstrap", TestContext.Current.CancellationToken);

        Assert.Equal(HttpStatusCode.OK, res.StatusCode);
        using var doc = JsonDocument.Parse(await res.Content.ReadAsStringAsync(TestContext.Current.CancellationToken));
        var root = doc.RootElement;
        Assert.Equal(42, root.GetProperty("currentTenantId").GetInt32()); // camelCase serialised claim
        Assert.Equal("Test User", root.GetProperty("fullName").GetString());
        // TestFactory sets GoogleMapsKey = "test-google"; the SPA loads the Maps SDK with it.
        Assert.Equal("test-google", root.GetProperty("googleMapsKey").GetString());
    }

    [Fact]
    public async Task Root_Authenticated_ServesBuiltIndexHtmlWithHashedAssets()
    {
        using var client = factory.CreateClient();

        var res = await client.GetAsync("/dashboard", TestContext.Current.CancellationToken);

        // A fresh clone that has not run `npm run build` has no index.html, so the fallback answers 404.
        if (FindIndexHtml() is null)
        {
            Assert.Equal(HttpStatusCode.NotFound, res.StatusCode);
            return;
        }

        Assert.Equal(HttpStatusCode.OK, res.StatusCode);
        Assert.Contains("no-store", res.Headers.CacheControl?.ToString());
        var body = await res.Content.ReadAsStringAsync(TestContext.Current.CancellationToken);
        Assert.Contains("routed-operations-root", body); // React mount point
        Assert.Matches("src=\"/dist/assets/[^\"]+-[A-Za-z0-9_-]{6,}\\.js\"", body);
        Assert.DoesNotContain("__APP_USER__", body); // the user comes from the API, not the page
    }

    [Fact]
    public async Task UnknownApiPath_Authenticated_Is404NotTheShell()
    {
        using var client = factory.CreateClient();

        var res = await client.GetAsync("/api/does-not-exist", TestContext.Current.CancellationToken);

        Assert.Equal(HttpStatusCode.NotFound, res.StatusCode);
    }

    private static string? FindIndexHtml()
    {
        for (var dir = new DirectoryInfo(AppContext.BaseDirectory); dir is not null; dir = dir.Parent)
        {
            var candidate = Path.Combine(dir.FullName, "wwwroot", "dist", "index.html");
            if (File.Exists(candidate))
            {
                return candidate;
            }
        }

        return null;
    }

    // A shared factory instance keeps host boot cost paid once.
    public sealed class SharedFactory : AuthenticatedTestFactory { }
}
