using RoutedOperations.Core.Application.Services.Branding;

namespace RoutedOperations.Tests.Services;

public class TenantAppearanceServiceTests
{
    [Fact]
    public void Parse_accepts_a_plain_hex_colour()
    {
        var result = TenantAppearanceService.Parse("{\"primary\":\"#aabbcc\"}");
        Assert.Equal("#aabbcc", result?["primary"]);
    }

    [Fact]
    public void Parse_rejects_a_hex_colour_with_a_trailing_newline()
    {
        Assert.Null(TenantAppearanceService.Parse("{\"primary\":\"#aabbcc\n\"}"));
    }
}
