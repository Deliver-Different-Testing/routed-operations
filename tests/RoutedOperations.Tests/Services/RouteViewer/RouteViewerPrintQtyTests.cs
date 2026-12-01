// Print Manager item count: RVW_stpPrintJobsV2 / RVW_stpPrintJobChildren return
// Items as int, BulkJobDto.Qty is short (the smallint ucjbQty / Qty columns). An
// unchecked cast wrapped 40000 to -25536; the mapping now clamps into range.
using RoutedOperations.Core.Application.Services.RouteViewer;

namespace RoutedOperations.Tests.Services.RouteViewer;

public class RouteViewerPrintQtyTests
{
    [Theory]
    [InlineData(7, (short)7)]
    [InlineData(0, (short)0)]
    [InlineData(32767, short.MaxValue)]
    [InlineData(32768, short.MaxValue)]
    [InlineData(40000, short.MaxValue)]
    [InlineData(int.MaxValue, short.MaxValue)]
    [InlineData(-32769, short.MinValue)]
    [InlineData(int.MinValue, short.MinValue)]
    public void ToShortQty_ClampsIntoShortRange(int items, short expected)
    {
        Assert.Equal(expected, RouteViewerJobService.ToShortQty(items));
    }

    [Fact]
    public void ToShortQty_NullStaysNull()
    {
        Assert.Null(RouteViewerJobService.ToShortQty(null));
    }
}
