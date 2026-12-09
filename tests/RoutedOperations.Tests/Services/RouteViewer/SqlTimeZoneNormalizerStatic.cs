namespace RoutedOperations.Tests.Services.RouteViewer;

/// <summary>
/// Collection marker that serialises every test class which writes the
/// process-wide static SqlTimeZoneNormalizer._isLinuxSqlHost by reflection.
///
/// xUnit runs test classes in parallel. SqlTimeZoneNormalizerTests flips the
/// static between true and false per test, while RouteViewerEventServiceCreateTests
/// pins it to false and asserts the Windows zone id. Without a shared collection
/// either class can read the value the other one just wrote, so the outcome
/// depends on scheduling. Any future class that sets this static should join
/// this collection.
/// </summary>
public static class SqlTimeZoneNormalizerStatic
{
    public const string CollectionName = "SqlTimeZoneNormalizer static host flag";
}
